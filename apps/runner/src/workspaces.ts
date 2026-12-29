import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { RunnerExecuteJob, RunnerJob } from "@helix/contracts";
import { z } from "zod";
import { commitChanges } from "./commit.ts";
import { JobFailure } from "./control.ts";
import type { Env } from "./env.ts";
import { Queues, removeFolder } from "./files.ts";
import { checkBranch, checkSha, Git, type GitAuth, GitError, isPassing, isTokenRefused, TOKEN_REFUSED } from "./git.ts";
import type { Logger } from "./log.ts";

type RepositoryRef = RunnerJob["repository"];

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long the working copy of a paused run waits to be resumed. */
const KEEP_WORKTREE_DAYS = 7;
const KEEP_STATE_DAYS = 60;

/** Kept for as long as a run may continue, so a later job finds its working copy the way it was left. */
const recordSchema = z.object({
  /** The commit the agent started from. */
  startSha: z.string(),
  /** Files the setup command left behind, by fingerprint. Null until setup has run. */
  leftovers: z.record(z.string(), z.string()).nullable(),
  /** Where unfinished changes are saved if nobody resumes the run in time. Null for a run that may not change any. */
  save: z.object({ repository: z.string(), branch: z.string(), message: z.string() }).nullable(),
  /** The run is over and nobody will continue it. Its folder is only still here because something was using it. */
  finished: z.boolean().default(false),
});
type ExecutionRecord = z.infer<typeof recordSchema>;

export interface Workspace {
  /** The agent's copy. Nothing in it can be relied on, so what people review is read from the repository instead. */
  git: Git;
  path: string;
  /** What the change is compared with. */
  baseSha: string;
  /** Where the agent starts. Later than the base when it builds on an earlier run. */
  startSha: string;
  /** Files that differ although the agent never touched them. Null when setup still has to run. */
  leftovers: Map<string, string> | null;
  /** What is here of the work a resumed session remembers: all of it, only what was committed, or nothing. */
  carriesOver: "everything" | "commits" | "nothing";
}

const isInside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};

/** Whether a path ends at nothing inside a folder that may be used. Links are followed, so they give nothing away. */
async function isMissingBelow(path: string, permits: (path: string) => boolean): Promise<boolean> {
  const missing = (error: NodeJS.ErrnoException) => error.code === "ENOENT";
  for (let at = resolve(path); dirname(at) !== at; at = dirname(at)) {
    // A link that leads nowhere is there, and where it leads is not this question.
    if (!(await lstat(at).then(() => false, missing))) return false;
    const parent = await realpath(dirname(at)).catch(() => null);
    if (parent !== null) return permits(parent);
  }
  return false;
}

/** Ids come from the server and become file names. */
const checkId = (id: string): string => {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error("The server sent an id that cannot be a file name");
  return id;
};

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

const isLockError = (error: unknown): boolean =>
  error instanceof GitError &&
  /\.lock'?: File exists|could not lock|Permission denied|Device or resource busy/i.test(error.stderr);

/** Another git process, often the person's own, can hold a lock for a moment. */
async function whileLocked<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= 5 || !isLockError(error)) throw error;
      await new Promise((done) => setTimeout(done, 100 * 2 ** attempt));
    }
  }
}

export interface WorkspacesOptions {
  workDir: string;
  allowPaths: readonly string[];
  env: Env;
  log: Logger;
}

/** Settings of a person's repository that decide what files look like when they are checked out. */
const FILE_SETTINGS =
  "^(core\\.(autocrlf|eol|safecrlf)|filter\\..*|remote\\..*\\.(url|promisor|partialclonefilter)|extensions\\.partialclone)$";

/**
 * Where jobs work. GitHub repositories get one bare clone each, which only HELIX uses. Agents and checks work in
 * copies with a repository of their own that borrow its objects, so nothing they do to git's settings, hooks or refs
 * reaches the clone, a person's repository or another run.
 */
export class Workspaces {
  private readonly queues = new Queues();
  /** What HELIX wrote into the settings of its clones, by folder. */
  private readonly cloneSettings = new Map<string, string>();
  private readonly folders: { work: string; repos: string; state: string; private: string };

  constructor(private readonly options: WorkspacesOptions) {
    const { workDir } = options;
    this.folders = {
      work: join(workDir, "work"),
      repos: join(workDir, "repos"),
      state: join(workDir, "state"),
      private: join(workDir, "private"),
    };
  }

  async create(): Promise<void> {
    for (const folder of Object.values(this.folders)) await mkdir(folder, { recursive: true, mode: 0o700 });
  }

  /** The repository a job is about, up to date and ready to be copied. */
  async open(repository: RepositoryRef, gitToken: string | null, signal: AbortSignal): Promise<Git> {
    try {
      return repository.provider === "local"
        ? await this.openLocal(repository, signal)
        : await this.openRemote(repository, gitToken, signal);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      const failed = `${repository.name} could not be fetched.`;
      if (gitToken && isTokenRefused(error.stderr)) throw new JobFailure("setup_failed", `${failed} ${TOKEN_REFUSED}`);
      const hint = /could not read Username|Authentication failed|403|not found/i.test(error.stderr)
        ? " Check that HELIX's GitHub connection has access to this repository."
        : isPassing(error.stderr)
          ? " HELIX tried several times. Start the run again in a few minutes."
          : "";
      throw new JobFailure("setup_failed", `${failed} ${error.message.replace(/[.:]?$/, ".")}${hint}`);
    }
  }

  private async openRemote(repository: RepositoryRef, token: string | null, signal: AbortSignal): Promise<Git> {
    const url = checkUrl(repository.location);
    const auth: GitAuth | null = token ? { url, token } : null;
    const slug = repository.name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40);
    const path = join(this.folders.repos, `${slug}-${createHash("sha256").update(url).digest("hex").slice(0, 10)}.git`);
    const git = new Git(path, { env: this.options.env, auth, signal });
    await this.queues.run(path, () =>
      whileLocked(async () => {
        await this.cleanClone(path, url);
        // Can be repeated, so a clone that was interrupted repairs itself.
        await git.raw(["init", "--bare", "--quiet", "--template="]);
        this.cloneSettings.set(path, await readFile(join(path, "config"), "utf8"));
        const { code, stderr } = await git.remote(["fetch", "--quiet", "--prune", "--force", "origin"]);
        if (code !== 0) throw new GitError(stderr, code);
      }),
    );
    return git;
  }

  /**
   * An agent can find HELIX's clone, because its copy borrows from there. Whatever was written into the clone's
   * settings is dropped before git reads them: they can name programs, and git would start those with the token.
   */
  private async cleanClone(path: string, url: string): Promise<void> {
    await mkdir(path, { recursive: true });
    for (const name of ["shallow", "info/attributes", "info/grafts", "objects/info/alternates"])
      await rm(join(path, name), { force: true });
    const file = join(path, "config");
    const known = this.cloneSettings.get(path);
    if (known !== undefined && known === (await readFile(file, "utf8").catch(() => null))) return;
    const lines = [
      "[core]",
      "\trepositoryformatversion = 0",
      "\tbare = true",
      '[remote "origin"]',
      `\turl = "${url.replace(/["\\]/g, "\\$&")}"`,
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      "",
    ];
    // Replaced in one step, because another job may be reading it.
    await writeFile(`${file}.new`, lines.join("\n"));
    await rename(`${file}.new`, file);
  }

  private async openLocal(repository: RepositoryRef, signal: AbortSignal): Promise<Git> {
    const { location } = repository;
    const refuse = (why: string) => new JobFailure("setup_failed", why);
    if (!isAbsolute(location)) throw refuse(`"${location}" is not an absolute path on the runner's machine.`);
    // The answer does not say whether the folder exists, because the server has no business knowing.
    const denied = new JobFailure(
      "setup_failed",
      `This runner does not allow ${location}. To allow it, start the runner with --allow-path "${location}" on its own machine.`,
      true,
    );
    const allowed = await Promise.all(this.options.allowPaths.map((path) => realpath(resolve(path)).catch(() => null)));
    const permits = (path: string) => allowed.some((parent) => parent !== null && isInside(parent, path));
    const path = await realpath(location).catch(() => null);
    if (path === null && (await isMissingBelow(location, permits)))
      throw new JobFailure("setup_failed", `There is no folder at ${location} on this runner's machine.`, true);
    if (path === null || !permits(path)) throw denied;
    const git = new Git(path, { env: this.options.env, signal });
    // git looks upwards for a repository, so the one it finds can lie outside the allowed folder.
    const found = await git.exec(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (found.code !== 0)
      throw refuse(`${location} is not a git repository. ${new GitError(found.stderr, found.code).message}`);
    if (!permits(await realpath(found.stdout.trim()))) throw denied;
    return git;
  }

  /** The commit a branch points to: the person's own branch in a local repository, the fetched one otherwise. */
  async branchTip(git: Git, repository: RepositoryRef, branch: string): Promise<string> {
    checkBranch(branch);
    const names = repository.provider === "local" ? ["heads", "remotes/origin"] : ["remotes/origin"];
    for (const name of names) {
      const sha = await git.commit(`refs/${name}/${branch}`);
      if (sha) return sha;
    }
    throw new JobFailure("setup_failed", `${repository.name} has no branch called ${branch}.`);
  }

  /** Makes sure a commit from an earlier job is here, fetching it when it was pushed. */
  async requireCommit(git: Git, repository: RepositoryRef, sha: string): Promise<void> {
    checkSha(sha);
    if (await git.commit(sha)) return;
    if (repository.provider === "github") await git.remote(["fetch", "--quiet", "origin", sha]);
    if (!(await git.commit(sha)))
      throw new JobFailure(
        "setup_failed",
        `This runner does not have commit ${sha.slice(0, 10)}. It exists only on the runner that made it until the branch is pushed.`,
      );
  }

  readonly workPath = (name: string): string => join(this.folders.work, checkId(name));

  /** The working copy an agent edits: the head branch, starting at the base branch or where a paused run stopped. */
  async forExecution(git: Git, job: RunnerExecuteJob): Promise<Workspace> {
    const path = this.workPath(job.executionId);
    const branch = checkBranch(job.headBranch);
    const record = await this.readRecord(job.executionId);
    const copy = git.in(path);

    if (
      job.resume &&
      record &&
      !record.finished &&
      // Not noted yet means that no agent worked here, and the copy may have been left half made.
      record.leftovers &&
      (await exists(path)) &&
      (await copy.commit("HEAD").catch(() => null))
    ) {
      // The agent was killed, so a git command it was running may have left its lock behind.
      await rm(join(path, ".git", "index.lock"), { force: true });
      const leftovers = new Map(Object.entries(record.leftovers));
      const { startSha } = record;
      // Without a base there were no commits to start on, so the run began at its base.
      const baseSha = checkSha(job.resume.baseSha ?? startSha);
      return { git: copy, path, baseSha, startSha, leftovers, carriesOver: "everything" };
    }

    const known = async (sha: string | null | undefined) => (sha ? git.commit(checkSha(sha)) : null);
    const baseSha = (await known(job.resume?.baseSha)) ?? (await this.branchTip(git, job.repository, job.baseBranch));
    // The branch is ahead when the working copy of a paused run was cleared away and its changes were saved there.
    const saved = job.resume && record ? await git.commit(`refs/heads/${branch}`) : null;
    const startSha = saved ?? (await known(job.resume?.headSha)) ?? baseSha;
    // In HELIX's clone every branch is HELIX's. In a person's repository only the one this run made is.
    const tip = record || job.repository.provider === "github" ? null : await git.commit(`refs/heads/${branch}`);
    if (tip && !(await git.succeeds("merge-base", "--is-ancestor", tip, startSha)))
      throw new JobFailure(
        "setup_failed",
        `The branch ${branch} already exists in ${job.repository.name} with commits of its own. Rename or delete it, then try again.`,
      );
    await this.saveRecord(git, job, startSha, null);
    // Taken now, so nobody uses the name for something else while the agent works.
    await this.setBranch(git, branch, startSha);
    await this.copy(git, path, startSha, branch);
    const carriesOver = startSha === baseSha ? "nothing" : "commits";
    const reportedBase = await this.baseOf(git, job, baseSha, startSha);
    return { git: copy, path, baseSha: reportedBase, startSha, leftovers: null, carriesOver };
  }

  /**
   * What a run that goes on from `startSha` is compared with. Somebody may have brought that branch up to date with the
   * base branch in the meantime, and what came in that way is not a change of the run. Never earlier than `known`.
   */
  private async baseOf(git: Git, job: RunnerExecuteJob, known: string, startSha: string): Promise<string> {
    if (startSha === known) return known;
    const tip = await this.branchTip(git, job.repository, job.baseBranch).catch((error: unknown) => {
      // A base branch that was deleted since does not matter to a run that has its commits.
      if (error instanceof JobFailure) return null;
      throw error;
    });
    if (!tip) return known;
    const { code, stdout } = await git.exec(["merge-base", startSha, tip]);
    const shared = stdout.trim();
    const isLater = code === 0 && (await git.succeeds("merge-base", "--is-ancestor", known, shared));
    return isLater ? shared : known;
  }

  /**
   * Brings a commit made in a copy into the repository, and points the branch at it. Git works out the name of every
   * object again on the way, so what arrives is what the commit id stands for, whatever was done to the copy.
   */
  async collect(git: Git, copy: Git, sha: string, branch: string | null = null): Promise<void> {
    await this.queues.run(git.cwd, () =>
      whileLocked(() =>
        git
          .in(git.cwd)
          .raw(["-c", "protocol.version=2", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", copy.cwd, sha]),
      ),
    );
    if (branch) await this.setBranch(git, branch, sha);
  }

  private setBranch(git: Git, branch: string, sha: string): Promise<unknown> {
    const ref = `refs/heads/${checkBranch(branch)}`;
    return this.queues.run(git.cwd, () => whileLocked(() => git.raw(["update-ref", ref, checkSha(sha)])));
  }

  /** A clean checkout of one commit, away from any branch. */
  async forCommit(git: Git, name: string, sha: string): Promise<Git> {
    const path = this.workPath(name);
    await this.copy(git, path, checkSha(sha), null);
    return git.in(path);
  }

  /** A checkout with a repository of its own. It borrows the objects, so this takes no longer than a worktree. */
  private async copy(git: Git, path: string, sha: string, branch: string | null): Promise<void> {
    await this.discard(path);
    await mkdir(path, { recursive: true });
    const [format = "sha1", objects = ""] = (
      await git.text("rev-parse", "--path-format=absolute", "--show-object-format", "--git-path", "objects")
    ).split(/\r?\n/);
    const from = dirname(objects);
    // Filters are programs. The ones in a person's repository are theirs, and HELIX's own clone has none.
    const isLocal = !isInside(this.folders.repos, git.cwd);
    const to = join(path, ".git");
    const fresh = git.in(path);
    await fresh.raw(["init", "--quiet", "--template=", `--object-format=${format}`]);
    await mkdir(join(to, "info"), { recursive: true });
    await mkdir(join(to, "objects", "info"), { recursive: true });
    await writeFile(join(to, "objects", "info", "alternates"), `${objects}\n`);
    // Where history was cut off, and what a person ignores or treats specially in this repository only.
    const files = isLocal ? ["shallow", "info/exclude", "info/attributes"] : [];
    for (const name of files)
      await copyFile(join(from, name), join(to, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    const wanted = isLocal ? FILE_SETTINGS : "^remote\\.origin\\.url$";
    const settings = await git.exec(["config", "--local", "-z", "--get-regexp", wanted]);
    for (const setting of settings.stdout.split("\0").filter(Boolean)) {
      const [key = "", ...value] = setting.split("\n");
      if (key === "extensions.partialclone") await fresh.raw(["config", "core.repositoryformatversion", "1"]);
      await fresh.raw(["config", "--add", key, withoutPassword(value.join("\n"))]);
    }
    const refs = await git.raw([
      "for-each-ref",
      "--format=create %(refname) %(objectname)",
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ]);
    await fresh.raw(["update-ref", "--stdin"], { input: refs });
    await fresh.raw(["checkout", "--quiet", "--force", ...(branch ? ["--no-track", "-B", branch] : ["--detach"]), sha]);
  }

  /** Removes a working copy. What cannot be deleted now is tried again on the next start. */
  async discard(path: string): Promise<void> {
    await this.isRemoved(path);
  }

  private async isRemoved(path: string): Promise<boolean> {
    const isGone = await removeFolder(path);
    if (!isGone) this.options.log.warn(`Some files in ${path} are in use. They are removed on the next start.`);
    return isGone;
  }

  /** Removes the working copy of a run that is over. Without the mark it would be kept like that of a paused one. */
  async retire(executionId: string): Promise<void> {
    if (await this.isRemoved(this.workPath(executionId))) return;
    const record = await this.readRecord(executionId);
    if (record) await this.writeRecord(executionId, { ...record, finished: true });
  }

  /**
   * For a run whose work nobody will ask for again. The branch stays when it points at a commit that is not in `heard`:
   * then HELIX does not know of it, and nobody could find it again.
   */
  async discardExecution(
    git: Git,
    job: RunnerExecuteJob,
    heard: "any" | readonly (string | null | undefined)[],
  ): Promise<void> {
    await this.retire(job.executionId);
    const ref = `refs/heads/${checkBranch(job.headBranch)}`;
    await this.queues.run(git.cwd, async () => {
      const tip = await git.commit(ref);
      if (!tip) return;
      if (heard === "any" || heard.includes(tip)) await git.exec(["update-ref", "-d", ref, tip]);
      else this.options.log.warn(`${job.headBranch} stays, because HELIX does not know its commit ${tip}`);
    });
  }

  /** A folder for prompts and tokens, readable only by the person running this. */
  async withPrivateFolder<T>(jobId: string, task: (path: string) => Promise<T>): Promise<T> {
    const path = join(this.folders.private, checkId(jobId));
    await mkdir(path, { recursive: true, mode: 0o700 });
    try {
      return await task(path);
    } finally {
      await removeFolder(path);
    }
  }

  private readonly recordPath = (executionId: string) => join(this.folders.state, `${checkId(executionId)}.json`);

  private async readRecord(executionId: string): Promise<ExecutionRecord | null> {
    try {
      return recordSchema.parse(JSON.parse(await readFile(this.recordPath(executionId), "utf8")));
    } catch {
      // Missing or half-written. The run then starts from its commits, which is always safe.
      return null;
    }
  }

  async saveRecord(
    git: Git,
    job: RunnerExecuteJob,
    startSha: string,
    leftovers: Map<string, string> | null,
  ): Promise<void> {
    const message = `${job.issueIdentifier}: Unfinished work, saved by HELIX`;
    const record: ExecutionRecord = {
      startSha,
      leftovers: leftovers && Object.fromEntries(leftovers),
      save: job.permissions.editFiles ? { repository: git.cwd, branch: job.headBranch, message } : null,
      finished: false,
    };
    await this.writeRecord(job.executionId, record);
  }

  private async writeRecord(executionId: string, record: ExecutionRecord): Promise<void> {
    await writeFile(this.recordPath(executionId), JSON.stringify(record), { mode: 0o600 });
  }

  /** Agents keep their sessions on the machine that ran them, so a session can only continue where it began. */
  private readonly sessionPath = (sessionRef: string) =>
    join(this.folders.state, `${createHash("sha256").update(sessionRef).digest("hex").slice(0, 32)}.session`);

  async rememberSession(sessionRef: string): Promise<void> {
    await writeFile(this.sessionPath(sessionRef), "", { mode: 0o600 });
  }

  knowsSession(sessionRef: string): Promise<boolean> {
    return exists(this.sessionPath(sessionRef));
  }

  /** Puts what a paused run had changed on its branch. False when that did not work, so its copy has to stay. */
  private async saveUnfinished(executionId: string): Promise<boolean> {
    const record = await this.readRecord(executionId);
    if (!record?.save || !record.leftovers) return true;
    const { repository, branch, message } = record.save;
    try {
      const git = new Git(repository, { env: this.options.env });
      const copy = git.in(this.workPath(executionId));
      const { headSha, failure } = await commitChanges(copy, new Map(Object.entries(record.leftovers)), message);
      if (failure) throw new Error(failure);
      if (headSha === record.startSha) return true;
      await this.collect(git, copy, headSha, branch);
      this.options.log.info(`Saved the unfinished work of ${executionId} as ${headSha.slice(0, 10)} on ${branch}`);
      return true;
    } catch (error) {
      this.options.log.warn(
        `The unfinished work of ${executionId} could not be saved, so its folder stays until the next start: ${String(error)}`,
      );
      return false;
    }
  }

  /** Clears what crashed or long-paused runs left behind. Called once, before the first job. */
  async prune(now = Date.now()): Promise<void> {
    await removeFolder(this.folders.private);
    await this.create();
    for (const name of await readdir(this.folders.state)) {
      // The record of a copy that is still there is needed to save what is in it.
      if (name.endsWith(".json") && (await exists(join(this.folders.work, name.slice(0, -".json".length))))) continue;
      const age = now - (await stat(join(this.folders.state, name))).mtimeMs;
      if (age > KEEP_STATE_DAYS * DAY_MS) await rm(join(this.folders.state, name), { force: true });
    }
    for (const name of await readdir(this.folders.work)) {
      const record = await stat(join(this.folders.state, `${name}.json`)).catch(() => null);
      const isFinished = record !== null && (await this.readRecord(name))?.finished === true;
      if (record && !isFinished && now - record.mtimeMs < KEEP_WORKTREE_DAYS * DAY_MS) continue;
      if (record && !isFinished && !(await this.saveUnfinished(name))) continue;
      if (await this.isRemoved(join(this.folders.work, name)))
        this.options.log.info(`Removed the old working copy ${name}`);
    }
  }
}

/** People keep tokens in remote addresses. An agent has no use for them. */
function withoutPassword(value: string): string {
  if (!URL.canParse(value)) return value;
  const url = new URL(value);
  if (!url.password && !/^https?:$/.test(url.protocol)) return value;
  if (!url.password && !url.username) return value;
  url.username = "";
  url.password = "";
  return url.href;
}

/** Only HTTPS remotes, because that is the only place the token may go. Plain HTTP is for a server on this machine. */
function checkUrl(location: string): string {
  const refuse = (why: string) => new JobFailure("setup_failed", `The clone address of this repository ${why}.`);
  if (!URL.canParse(location)) throw refuse("is not a URL");
  const url = new URL(location);
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))
    throw refuse("has to start with https://");
  if (url.username || url.password)
    throw refuse("contains a user name or password. Remove it, HELIX signs in by itself");
  return url.href;
}
