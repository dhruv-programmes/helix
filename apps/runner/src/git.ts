import { devNull } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { type Env, gitBaseEnv } from "./env.ts";
import { findProgram, type Program, run } from "./process.ts";
import { CappedText } from "./text.ts";

export const AGENT_IDENTITY = { name: "HELIX Agent", email: "agent@helix.invalid" };
/** GIT_CONFIG_COUNT, which keeps settings and tokens out of argv and out of .git/config, arrived in 2.31. */
export const MIN_GIT = [2, 31] as const;

type Setting = readonly [key: string, value: string];

const configEnv = (settings: readonly Setting[]): Env => ({
  GIT_CONFIG_COUNT: String(settings.length),
  ...Object.fromEntries(
    settings.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ),
});

const COMMON_SETTINGS: readonly Setting[] = [
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
  // An empty value forgets the helpers configured before it, so a keychain is neither read nor asked.
  ["credential.helper", ""],
  ["core.longpaths", "true"],
];

const IDENTITY_ENV: Env = {
  GIT_AUTHOR_NAME: AGENT_IDENTITY.name,
  GIT_AUTHOR_EMAIL: AGENT_IDENTITY.email,
  GIT_COMMITTER_NAME: AGENT_IDENTITY.name,
  GIT_COMMITTER_EMAIL: AGENT_IDENTITY.email,
};
const NEVER_ASK: Env = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never" };

/**
 * For git started by the agent itself. HELIX pushes, the agent never does, so push addresses are rewritten to a
 * protocol that does not exist. An agent that resets its environment gets around this, so it is a guard, not a wall.
 */
export const agentGitEnv = (): Env => ({
  ...IDENTITY_ENV,
  ...NEVER_ASK,
  GIT_EDITOR: "true",
  ...configEnv([
    ...COMMON_SETTINGS,
    ...["https://", "http://", "ssh://", "git@"].map(
      (prefix): Setting => ["url.helix-does-not-push://.pushInsteadOf", prefix],
    ),
  ]),
});

export interface GitAuth {
  url: string;
  token: string;
}

function authSettings({ url, token }: GitAuth): Setting[] {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return [[`http.${new URL(url).origin}/.extraHeader`, `Authorization: Basic ${basic}`]];
}

export class GitError extends Error {
  constructor(
    readonly stderr: string,
    readonly code: number | null,
  ) {
    const line = stderr.split("\n").find((text) => /^(fatal|error|remote: error):/i.test(text.trim()));
    super(line?.trim() || stderr.trim().split("\n").at(-1) || `git stopped with exit code ${code}`);
    this.name = "GitError";
  }
}

export interface GitOptions {
  env: Env;
  auth?: GitAuth | null;
  signal?: AbortSignal;
}

export interface GitOutput {
  code: number;
  stdout: string;
  stderr: string;
}

/** The remote answered, and the answer is no. */
const REFUSED =
  /(?:returned error:|HTTP) 40[134]\b|Authentication failed|could not read Username|repository .* not found|\[(?:remote )?rejected\]/i;
/** The remote was busy, or the connection to it broke. */
const PASSING =
  /(?:returned error:|HTTP) (?:5\d\d|429)\b|could not resolve host|failed to connect|couldn't connect|connection (?:was |timed |reset|refused|closed|aborted)|(?:recv|send) failure|operation timed out|empty reply|early EOF|unexpected disconnect|hung up unexpectedly|SSL_ERROR_SYSCALL|transfer closed/i;
/** The first pauses are short because most hiccups are, and because somebody may be waiting. */
const REMOTE_PAUSES_MS = [1_000, 4_000];

/** Whether the same command may work in a moment. */
export const isPassing = (stderr: string): boolean => !REFUSED.test(stderr) && PASSING.test(stderr);

/** The token was sent, and the remote asked for one again. */
export const isTokenRefused = (stderr: string): boolean =>
  /(?:returned error:|HTTP) 401\b|Authentication failed|could not read Username/i.test(stderr);

export const TOKEN_REFUSED =
  "GitHub did not accept HELIX's token. It may have expired or been revoked. Reconnect GitHub under Integrations.";

/** Looked up once per environment instead of before every command. */
const programs = new WeakMap<Env, Promise<Program | null>>();

function findGit(env: Env): Promise<Program | null> {
  const known = programs.get(env) ?? findProgram("git", env);
  programs.set(env, known);
  return known;
}

/** HELIX's own git: no hooks, no signing, no prompts, no user identity, and tokens only in the environment. */
export class Git {
  constructor(
    readonly cwd: string,
    private readonly options: GitOptions,
  ) {}

  /**
   * Git in another folder, without the token. A repository an agent has worked in can name programs of its choice as
   * filters, and git starts those with everything in its environment.
   */
  in(cwd: string): Git {
    const { env, signal } = this.options;
    return new Git(cwd, { env, ...(signal ? { signal } : {}) });
  }

  /** The same repository without the token and without the caller's stop signal, for cleaning up afterwards. */
  detached(): Git {
    return new Git(this.cwd, { env: this.options.env });
  }

  /** Runs git and returns whatever happened. `onStdout` streams instead of collecting. */
  async exec(args: string[], io: { input?: string; onStdout?: (chunk: Buffer) => void } = {}): Promise<GitOutput> {
    const git = await findGit(this.options.env);
    if (!git) throw new GitError("git is not installed on this machine, or not on its PATH.", null);
    const stdout: Buffer[] = [];
    const stderr = new CappedText(8_000, 24_000);
    const result = await run(git, args, {
      cwd: this.cwd,
      env: {
        ...gitBaseEnv(this.options.env),
        ...IDENTITY_ENV,
        ...NEVER_ASK,
        LC_ALL: "C",
        // A replacement would show people another commit than the one that is pushed.
        GIT_NO_REPLACE_OBJECTS: "1",
        ...configEnv([
          ...COMMON_SETTINGS,
          ["core.hooksPath", devNull],
          ["core.fsmonitor", "false"],
          // Looking for changes inside a submodule would obey the settings an agent can write there, programs included.
          ["diff.ignoreSubmodules", "dirty"],
          ["core.quotePath", "false"],
          ["advice.detachedHead", "false"],
          ["gc.auto", "0"],
          ["maintenance.auto", "false"],
          ...(this.options.auth ? authSettings(this.options.auth) : []),
        ]),
      },
      ...(io.input === undefined ? {} : { stdin: io.input }),
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      onStdout: io.onStdout ?? ((chunk) => stdout.push(chunk)),
      onStderr: (chunk) => stderr.push(chunk.toString("utf8")),
    });
    this.options.signal?.throwIfAborted();
    if (result.code === null) throw new GitError(`git ${args[0]} was stopped by ${result.signal}`, null);
    return { code: result.code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: stderr.toString() };
  }

  /**
   * A fetch or a push. When the server is busy or the connection breaks, it is tried again shortly. Both can be
   * repeated: what already arrived is simply up to date.
   */
  async remote(args: string[]): Promise<GitOutput> {
    for (const pause of REMOTE_PAUSES_MS) {
      const output = await this.exec(args);
      if (output.code === 0 || !isPassing(output.stderr)) return output;
      const { signal } = this.options;
      await sleep(pause, undefined, signal ? { signal } : {}).catch(() => {});
      // Says why the job was stopped, which the timer cannot.
      signal?.throwIfAborted();
    }
    return this.exec(args);
  }

  /** Output of a command that has to succeed. */
  async raw(args: string[], io: { input?: string; onStdout?: (chunk: Buffer) => void } = {}): Promise<string> {
    const { code, stdout, stderr } = await this.exec(args, io);
    if (code !== 0) throw new GitError(stderr, code);
    return stdout;
  }

  async text(...args: string[]): Promise<string> {
    return (await this.raw(args)).trim();
  }

  async succeeds(...args: string[]): Promise<boolean> {
    return (await this.exec(args)).code === 0;
  }

  /** The commit a name points to, or null. */
  async commit(name: string): Promise<string | null> {
    const { code, stdout } = await this.exec([
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${name}^{commit}`,
    ]);
    return code === 0 ? stdout.trim() : null;
  }
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** Names come from the server and end up in argv, so anything git could read as an option or a second ref is refused. */
export function checkBranch(name: string): string {
  const bad = /^[-/.]|\.\.|@\{|[\s~^:?*[\\\p{Cc}]|\/\/|\/$|\.lock$|\.$/u;
  if (name === "" || bad.test(name)) throw new Error(`"${name}" is not a valid branch name`);
  return name;
}
export function checkSha(sha: string): string {
  if (!SHA.test(sha)) throw new Error(`"${sha}" is not a commit id`);
  return sha;
}
