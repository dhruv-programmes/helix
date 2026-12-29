import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  type RunnerExecuteJob,
  type RunnerJob,
} from "@helix/contracts";
import type { Env } from "../../src/env.ts";
import { runRunner, type Timing } from "../../src/runner.ts";
import { FakeApi } from "./fake-api.ts";

const WINDOWS = process.platform === "win32";
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function gitFolder(): string {
  const finder = WINDOWS ? ["where.exe", "git"] : ["/usr/bin/which", "git"];
  return dirname(execFileSync(finder[0]!, finder.slice(1), { encoding: "utf8" }).split(/\r?\n/)[0]!);
}

const GIT_FOLDER = gitFolder();

type Repository = RunnerJob["repository"];
type JobOf<K extends RunnerJob["kind"]> = Extract<RunnerJob, { kind: K }>;

/** Folders, git settings and a runner of its own for one test. Nothing of the person running the tests is used. */
export class World {
  /** The space is deliberate: every path in every test has one. */
  readonly root = realpathSync.native(mkdtempSync(join(tmpdir(), "helix runner-")));
  readonly bin = join(this.root, "bin");
  readonly work = join(this.root, "work dir");
  readonly projects = join(this.root, "my projects");
  readonly env: Env;
  readonly log: string[] = [];
  readonly api = new FakeApi();
  private stopping = new AbortController();
  private running: Promise<void> | null = null;
  private count = 0;

  constructor() {
    for (const folder of [this.bin, this.projects]) mkdirSync(folder, { recursive: true });
    const gitConfig = join(this.root, "gitconfig");
    writeFileSync(gitConfig, "");
    const system = process.env.SystemRoot ?? "C:\\Windows";
    this.env = {
      PATH: [
        this.bin,
        GIT_FOLDER,
        dirname(process.execPath),
        ...(WINDOWS ? [join(system, "System32")] : ["/usr/bin", "/bin"]),
      ].join(delimiter),
      ...(WINDOWS
        ? { SystemRoot: system, ComSpec: join(system, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD" }
        : {}),
      HOME: this.root,
      USERPROFILE: this.root,
      TEMP: this.root,
      TMP: this.root,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      HELIX_RUNNER_TOKEN: this.api.token,
      HELIX_URL: "http://helix.test",
      UNRELATED_SECRET: "do-not-pass-this-on",
    };
  }

  git(cwd: string, ...args: string[]): string {
    const identity = {
      GIT_AUTHOR_NAME: "Ada",
      GIT_AUTHOR_EMAIL: "ada@example.com",
      GIT_COMMITTER_NAME: "Ada",
      GIT_COMMITTER_EMAIL: "ada@example.com",
    };
    return execFileSync("git", args, {
      cwd,
      env: { ...this.env, ...identity } as NodeJS.ProcessEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  /** Puts a program on this world's PATH, installed the way package managers do it. */
  install(name: string, script: string): void {
    const file = join(this.bin, `${name}-main.mjs`);
    writeFileSync(file, script);
    if (WINDOWS)
      writeFileSync(
        join(this.bin, `${name}.cmd`),
        `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nendLocal & "node"  "%dp0%\\${name}-main.mjs" %*\r\n`,
      );
    else writeFileSync(join(this.bin, name), `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`, { mode: 0o755 });
  }

  /** Stands in for git: notes every command line, and runs `before` ahead of the first command of that name. */
  watchGit(before: { command: string; cwd: string; args: string[] } | null = null): () => string[][] {
    const notes = join(this.root, "git-commands.jsonl");
    writeFileSync(notes, "");
    const real = join(GIT_FOLDER, WINDOWS ? "git.exe" : "git");
    this.install(
      "git",
      `import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const [real, notes, before, args] = [${JSON.stringify(real)}, ${JSON.stringify(notes)}, ${JSON.stringify(before)}, process.argv.slice(2)];
appendFileSync(notes, JSON.stringify(args) + "\\n");
if (before && args[0] === before.command && !existsSync(notes + ".done")) {
  writeFileSync(notes + ".done", "");
  spawnSync(real, before.args, { cwd: before.cwd });
}
const { status } = spawnSync(real, args, { stdio: "inherit" });
process.exit(status ?? 1);
`,
    );
    return () =>
      readFileSync(notes, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
  }

  write(folder: string, files: Record<string, string | Buffer>): void {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
  }

  commit(folder: string, files: Record<string, string | Buffer>, message = "Change"): string {
    this.write(folder, files);
    this.git(folder, "add", "--all");
    this.git(folder, "commit", "--quiet", "-m", message);
    return this.git(folder, "rev-parse", "HEAD");
  }

  /** A small project whose test fails until `src/sum.mjs` adds instead of subtracting. */
  project(name = "shop"): string {
    const folder = join(this.projects, name);
    mkdirSync(folder);
    this.git(folder, "init", "--quiet", "--initial-branch=main");
    this.commit(folder, {
      "src/sum.mjs": "export const sum = (a, b) => a - b;\n",
      "check.mjs":
        'import { sum } from "./src/sum.mjs";\nconsole.log("sum(2, 2) is", sum(2, 2));\nprocess.exit(sum(2, 2) === 4 ? 0 : 3);\n',
      "README.md": "# Shop\n",
    });
    return folder;
  }

  local(folder: string, config: Partial<Repository["config"]> = {}): Repository {
    return {
      id: "rep_1",
      provider: "local",
      name: "shop",
      location: folder,
      defaultBranch: "main",
      config: { ...DEFAULT_REPOSITORY_CONFIG, testCommand: "node check.mjs", ...config },
    };
  }

  github(location: string, config: Partial<Repository["config"]> = {}): Repository {
    return { ...this.local(location, config), provider: "github", name: "acme/shop" };
  }

  execute(
    repository: Repository,
    scenario: string,
    change: Partial<Omit<RunnerExecuteJob, "kind">> = {},
  ): RunnerExecuteJob {
    const n = ++this.count;
    return {
      kind: "execute",
      jobId: `job_${n}`,
      leaseToken: `lease-token-${n}`,
      executionId: `exe_${n}`,
      executionNumber: n,
      issueIdentifier: "SHOP-1",
      issueTitle: "Totals are wrong",
      repository,
      baseBranch: "main",
      headBranch: `helix/shop-1-totals-${n}`,
      resume: null,
      agent: {
        kind: "command",
        model: null,
        command: ["node", join(FIXTURES, "agent.mjs"), scenario, "{prompt_file}", "{workdir}"],
      },
      prompt: "Fix the totals.",
      files: [],
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      credentials: { gitToken: null, mcpToken: null },
      ...change,
    };
  }

  job<K extends "verify" | "push" | "merge">(
    kind: K,
    fields: Omit<JobOf<K>, "kind" | "jobId" | "leaseToken" | "executionId" | "credentials"> & { gitToken?: string },
  ): JobOf<K> {
    const n = ++this.count;
    const { gitToken = null, ...rest } = fields;
    return {
      kind,
      jobId: `job_${n}`,
      leaseToken: `lease-token-${n}`,
      executionId: `exe_${kind}_${n}`,
      credentials: { gitToken },
      ...rest,
    } as unknown as JobOf<K>;
  }

  /** Runs a runner until it is stopped or gives up. */
  run(timing: Partial<Timing> = {}): Promise<void> {
    const { url, token } = this.api;
    this.stopping = new AbortController();
    return runRunner(
      {
        config: {
          url,
          token,
          name: "test",
          concurrency: 2,
          workDir: this.work,
          allowPaths: [this.projects],
          agents: null,
        },
        env: this.env,
        timing: { claimSeconds: 20, heartbeatMs: 40, eventsMs: 10, retryMs: 5, ...timing },
        write: (line) => this.log.push(line),
      },
      this.stopping.signal,
    );
  }

  async start(timing: Partial<Timing> = {}): Promise<this> {
    if (!this.api.url) await this.api.start();
    this.running = this.run(timing);
    // Reported by stop(), which every test reaches.
    this.running.catch(() => {});
    return this;
  }

  /** For a runner that ends by itself: how it ended. */
  async ended(): Promise<void> {
    const running = this.running;
    this.running = null;
    await running;
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    await this.running;
    this.running = null;
  }

  async close(): Promise<void> {
    try {
      await this.stop();
    } finally {
      if (this.api.url) await this.api.stop();
      await rm(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
}
