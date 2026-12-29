import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { type Env, readEnv } from "./env.ts";
import { type Held, startHeld } from "./windows-jobs.ts";

const WINDOWS = process.platform === "win32";
const KILL_GRACE_MS = 5000;
/** How long output may keep flowing after the process itself is gone, when something it started holds the pipe open. */
const DRAIN_MS = 2000;

export interface Program {
  file: string;
  /** Arguments that come before the caller's, e.g. the script an interpreter should run. */
  args: string[];
  /** A batch file that could not be resolved to a real program. It has to go through cmd.exe. */
  batch?: boolean;
}

const exists = async (path: string): Promise<boolean> => {
  try {
    if (!(await stat(path)).isFile()) return false;
    if (!WINDOWS) await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Finds a program the way a shell would, without starting one. Null when it is not installed. */
export async function findProgram(name: string, env: Env, cwd = process.cwd()): Promise<Program | null> {
  const extensions = !WINDOWS
    ? [""]
    : /^\.(exe|com|cmd|bat)$/i.test(extname(name))
      ? [""]
      : [".exe", ".com", ".cmd", ".bat"];
  const direct = isAbsolute(name) || /[\\/]/.test(name);
  const folders = direct ? [cwd] : (readEnv(env, "PATH") ?? "").split(delimiter).filter((folder) => folder !== "");
  for (const folder of folders)
    for (const extension of extensions) {
      const path = resolve(folder, name + extension);
      if (await exists(path)) return /\.(cmd|bat)$/i.test(path) ? unwrapBatch(path, env) : { file: path, args: [] };
    }
  return null;
}

/**
 * Package managers install a small .cmd file that starts the real program. Node refuses to start batch files
 * without a shell, for good reason, so HELIX reads the file and starts what it points to.
 */
async function unwrapBatch(path: string, env: Env): Promise<Program> {
  const target = /"%(?:~dp0|dp0%)\\?([^"%]+\.(?:js|cjs|mjs|exe))"\s+%\*/i.exec(await readFile(path, "utf8"))?.[1];
  if (target) {
    const file = join(dirname(path), target);
    if (await exists(file)) {
      if (/\.exe$/i.test(file)) return { file, args: [] };
      const beside = join(dirname(path), "node.exe");
      const node = (await exists(beside)) ? beside : ((await findProgram("node.exe", env))?.file ?? process.execPath);
      return { file: node, args: [file] };
    }
  }
  return { file: path, args: [], batch: true };
}

/** cmd.exe expands %name% even inside quotes, and a quote ends the argument. Refuse instead of guessing. */
function quoteForCmd(argument: string): string {
  if (/["%!\r\n\0]/.test(argument))
    throw new Error(`This argument cannot be passed to a batch file safely: ${JSON.stringify(argument)}`);
  return `"${argument.replace(/(\\+)$/, "$1$1")}"`;
}

export interface RunOptions {
  cwd: string;
  env: Env;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
  /**
   * For programs that are not HELIX's own: whatever they start ends with them, also when it runs in the background.
   * Always so on POSIX, where it costs nothing.
   */
  endsFamily?: boolean;
}

export interface RunResult {
  /** Exactly what the operating system reported. Null when the process was killed. */
  code: number | null;
  signal: string | null;
  /** Why HELIX stopped it, if it did. */
  stopped: "timeout" | "aborted" | null;
  durationMs: number;
}

const live = new Set<ChildProcess>();

/** Last resort when the runner itself is about to die, so that no agent outlives it. */
export function killAllNow(): void {
  for (const child of live) {
    if (child.pid === undefined) continue;
    if (WINDOWS) spawnSync(taskkill(), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else signalGroup(child.pid, "SIGKILL");
  }
}

const taskkill = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // ESRCH: already gone. EPERM: macOS answers this for processes that exited but were not collected yet.
    if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (WINDOWS) {
    const killer = spawn(taskkill(), ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    killer.on("error", () => child.kill());
    return;
  }
  signalGroup(pid, "SIGTERM");
  const force = setTimeout(() => signalGroup(pid, "SIGKILL"), KILL_GRACE_MS);
  child.once("exit", () => clearTimeout(force));
}

function start(program: Program, args: string[], options: RunOptions): ChildProcess {
  const common = {
    cwd: options.cwd,
    env: options.env as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    // Its own process group on POSIX, and its own hidden console on Windows, so that Ctrl+C reaches only the runner.
    detached: !WINDOWS,
    windowsHide: true,
  };
  if (!program.batch) return spawn(program.file, [...program.args, ...args], common);
  const line = [program.file, ...program.args, ...args].map(quoteForCmd).join(" ");
  const cmd = readEnv(options.env, "COMSPEC") ?? "cmd.exe";
  return spawn(cmd, ["/d", "/s", "/c", `"${line}"`], { ...common, windowsVerbatimArguments: true });
}

/** Runs a program without a shell and waits for it. Rejects only when it could not be started. */
export function run(program: Program, args: string[], options: RunOptions): Promise<RunResult> {
  return supervise(() => start(program, args, options), options);
}

/** Runs one line of shell, for commands an admin wrote in the repository's settings. */
export function runShell(line: string, options: RunOptions): Promise<RunResult> {
  return supervise(
    () =>
      spawn(line, {
        cwd: options.cwd,
        env: options.env as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        detached: !WINDOWS,
        windowsHide: true,
        shell: true,
      }),
    { ...options, endsFamily: true },
  );
}

const NEVER_STARTED: RunResult = { code: null, signal: null, stopped: "aborted", durationMs: 0 };

async function supervise(create: () => ChildProcess, options: RunOptions): Promise<RunResult> {
  if (options.signal?.aborted) return NEVER_STARTED;
  if (!WINDOWS || !options.endsFamily) return watch(create(), options, null);
  // Getting ready takes a moment the first time, and the run may be stopped during it.
  const started = await startHeld(() => (options.signal?.aborted ? null : create()));
  if (!started) return NEVER_STARTED;
  return watch(started.child, options, started.held);
}

function watch(child: ChildProcess, options: RunOptions, held: Held | null): Promise<RunResult> {
  return new Promise((done, reject) => {
    const began = performance.now();
    live.add(child);
    let stopped: RunResult["stopped"] = null;
    const stop = (reason: "timeout" | "aborted") => {
      if (stopped || child.exitCode !== null || child.signalCode !== null) return;
      stopped = reason;
      killTree(child);
      void held?.end();
    };
    const abort = () => stop("aborted");
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => stop("timeout"), options.timeoutMs);
    let drain: NodeJS.Timeout | undefined;
    const settle = () => {
      live.delete(child);
      clearTimeout(timer);
      clearTimeout(drain);
      options.signal?.removeEventListener("abort", abort);
    };

    child.on("error", (error) => {
      if (child.pid !== undefined) return;
      settle();
      void held?.end();
      reject(error);
    });
    child.stdout?.on("data", (chunk: Buffer) => options.onStdout?.(chunk));
    child.stderr?.on("data", (chunk: Buffer) => options.onStderr?.(chunk));
    // A process that exits without reading its input closes the pipe. Its exit code tells the story.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.stdin ?? "");
    child.on("exit", () => {
      if (!WINDOWS && child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
      void held?.end();
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, DRAIN_MS);
    });
    child.on("close", async (code, signal) => {
      settle();
      // What it left running may hold files that are read, checked or deleted next.
      await held?.end();
      // A killed Windows process reports an exit code that HELIX itself caused, so it is not a result.
      done({ code: stopped ? null : code, signal, stopped, durationMs: Math.round(performance.now() - began) });
    });
  });
}
