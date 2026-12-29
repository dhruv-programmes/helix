import type { MergeProblem, RunnerMergeJob } from "@helix/contracts";
import { JobFailure } from "../control.ts";
import { checkBranch, checkSha, type Git } from "../git.ts";
import { type JobContext, type Outcome, succeeded } from "./context.ts";

const ATTEMPTS = 3;

/** A merge that a person can still make possible, with what is in the way. */
export class MergeRefused extends JobFailure {
  constructor(
    message: string,
    readonly problem: MergeProblem,
  ) {
    super("internal", message);
  }
}

/**
 * Merges in a throwaway working copy and then moves the base branch, but only if it is still where the merge
 * began. The person's own checkout is never touched, so a branch they have open is refused instead of moved.
 */
export async function merge(job: RunnerMergeJob, context: JobContext): Promise<Outcome> {
  const { workspaces, events, control } = context;
  const { repository, headSha } = job;
  if (repository.provider !== "local")
    throw new JobFailure(
      "internal",
      `${repository.name} is on GitHub, where pull requests are merged by GitHub itself.`,
    );
  const base = checkBranch(job.baseBranch);
  const ref = `refs/heads/${base}`;
  const git = await workspaces.open(repository, null, control.signal);
  await workspaces.requireCommit(git, repository, checkSha(headSha));
  const name = `${job.jobId}-merge`;
  context.afterwards(() => workspaces.discard(workspaces.workPath(name)));

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const before = await git.commit(ref);
    if (!before) throw new JobFailure("internal", `${repository.name} has no branch called ${base}.`);
    // First, because this is how HELIX learns that a person merged it themselves, in a folder that has it checked out.
    if (await git.succeeds("merge-base", "--is-ancestor", headSha, before))
      return done(before, `${base} already contains this change`);
    await refuseIfCheckedOut(git, job);
    const copy = await workspaces.forCommit(git, name, before);
    const mergeSha = await combine(copy, job);
    await workspaces.collect(git, copy, mergeSha);
    await refuseIfCheckedOut(git, job);
    // Fails when somebody committed to the branch in the meantime. The merge then starts again from their commit.
    const moved = await git.exec(["update-ref", "-m", `HELIX: ${job.method} ${job.headBranch}`, ref, mergeSha, before]);
    if (moved.code === 0) return done(mergeSha, `Merged ${job.headBranch} into ${base}`);
  }
  throw new JobFailure("internal", `${base} kept changing while HELIX was merging. Try again when it is quiet.`);

  function done(sha: string, title: string): Outcome {
    events.emit({ kind: "state", level: "success", title, data: { mergeSha: sha, baseBranch: base } });
    return succeeded(sha);
  }
}

async function refuseIfCheckedOut(git: Git, job: RunnerMergeJob): Promise<void> {
  const records = (await git.raw(["worktree", "list", "--porcelain"]))
    .split(/\r?\n\r?\n/)
    .map((record) => record.split(/\r?\n/));
  const open = records.find((lines) => lines.includes(`branch refs/heads/${job.baseBranch}`));
  const path = open?.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
  if (path)
    // The command comes first: a message can be cut off where it is shown, and this is the part people need.
    throw new MergeRefused(
      `Run "git merge ${job.headBranch}" yourself, then merge again so that HELIX records it. ${job.baseBranch} is checked out in ${path}, and moving it would change files under whoever works there. You can also switch that folder to another branch and merge again.`,
      { kind: "checked_out", path },
    );
}

/** The merge commit, or the single commit of a squash. */
async function combine(git: Git, job: RunnerMergeJob): Promise<string> {
  const args = job.method === "squash" ? ["--squash"] : ["--no-ff", "--no-commit"];
  const merged = await git.exec(["merge", "--quiet", ...args, job.headSha]);
  if (merged.code !== 0) {
    const conflicts = (await git.raw(["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
    if (conflicts.length > 0)
      throw new MergeRefused(
        `${job.headBranch} conflicts with ${job.baseBranch} in ${conflicts.slice(0, 20).join(", ")}${conflicts.length > 20 ? ` and ${conflicts.length - 20} more files` : ""}. Nothing was merged.`,
        { kind: "conflict" },
      );
    throw new JobFailure(
      "internal",
      `The merge did not work, and nothing was changed. ${merged.stderr.trim() || merged.stdout.trim()}`,
    );
  }
  // A squash of changes the branch already has leaves nothing to commit, but the request is still fulfilled.
  await git.raw(["commit", "--quiet", "--allow-empty", "--file=-"], { input: job.message });
  return git.text("rev-parse", "HEAD");
}
