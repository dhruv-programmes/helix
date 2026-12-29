import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

/*
 * Windows has no process groups. A program whose parent has ended, which is what `server &` in a shell leaves behind,
 * can no longer be traced to the agent that started it. A Windows job object can: whatever a member starts is a member
 * too, and ending the job ends exactly those. Node cannot make one, so a small PowerShell process does, one for the
 * whole runner. When the runner dies, that process ends as well, Windows closes its jobs, and no agent stays behind.
 */

const START_MS = 20_000;
const ANSWER_MS = 5_000;
/** It takes about 90 MB, so it does not stay around for a runner that has nothing to do. */
const IDLE_MS = 60_000;

/**
 * Reads "hold <name> <pid> <started after> <started before>" and "end <name>", and answers each with "ok <name>" or
 * "no <name>". A pid can be given out again, so a process counts only with the right parent and start time. What it
 * started before it was held is added as well, as far as its parents still show it.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HelixJobs {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long A, B; public uint Flags; public UIntPtr C, D; public uint E; public UIntPtr F; public uint G, H; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic Basic; public ulong A, B, C, D, E, F; public UIntPtr G, H, I, J; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Entry { public uint Size, Usage, Pid; public UIntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended info, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long started, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr snapshot, ref Entry entry);
  static readonly Dictionary<string, IntPtr> Jobs = new Dictionary<string, IntPtr>();
  static List<Entry> All() {
    List<Entry> all = new List<Entry>();
    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
    Entry entry = new Entry(); entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = First(snapshot, ref entry); more; more = Next(snapshot, ref entry)) all.Add(entry);
    CloseHandle(snapshot);
    return all;
  }
  // The start time of the process, or 0 when it is gone or began outside the given time.
  static long Add(IntPtr job, uint pid, long after, long before) {
    IntPtr process = OpenProcess(0x1101, false, pid);
    if (process == IntPtr.Zero) return 0;
    long started, ended, kernel, user;
    bool ok = GetProcessTimes(process, out started, out ended, out kernel, out user) && started >= after && started <= before && AssignProcessToJobObject(job, process);
    CloseHandle(process);
    return ok ? started : 0;
  }
  static bool Hold(string name, uint pid, uint parent, long after, long before) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    Extended info = new Extended(); info.Basic.Flags = 0x2000;
    bool isOurs = All().Exists(delegate(Entry e) { return e.Pid == pid && e.Parent == parent; });
    long began = isOurs && SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(Extended))) ? Add(job, pid, after, before) : 0;
    if (began == 0) { CloseHandle(job); return false; }
    Jobs[name] = job;
    Dictionary<uint, long> members = new Dictionary<uint, long>(); members[pid] = began;
    List<Entry> all = All();
    for (bool found = true; found; ) {
      found = false;
      foreach (Entry e in all) {
        if (members.ContainsKey(e.Pid) || !members.ContainsKey(e.Parent) || members[e.Parent] == 0) continue;
        members[e.Pid] = Add(job, e.Pid, members[e.Parent], long.MaxValue);
        found = true;
      }
    }
    return true;
  }
  static bool End(string name) {
    IntPtr job;
    if (!Jobs.TryGetValue(name, out job)) return false;
    Jobs.Remove(name);
    bool ok = TerminateJobObject(job, 1);
    CloseHandle(job);
    return ok;
  }
  public static void Serve(uint runner) {
    Console.Out.WriteLine("ok ready");
    for (string line = Console.In.ReadLine(); line != null; line = Console.In.ReadLine()) {
      string[] word = line.Split(' ');
      bool ok = word[0] == "hold" ? Hold(word[1], uint.Parse(word[2]), runner, long.Parse(word[3]), long.Parse(word[4])) : End(word[1]);
      Console.Out.WriteLine((ok ? "ok " : "no ") + word[1]);
    }
  }
}
'@
[HelixJobs]::Serve([uint32]$env:HELIX_RUNNER_PID)
`;

/** Milliseconds since 1970 as Windows counts them: in tenths of a microsecond since 1601. */
const fileTime = (ms: number): string => String((BigInt(Math.round(ms)) + 11_644_473_600_000n) * 10_000n);
/** A clock that is corrected in between moves this little. */
const CLOCK_SLACK_MS = 1000;

class Keeper {
  private readonly waiting = new Map<string, (ok: boolean) => void>();
  readonly process: ChildProcess;
  readonly ready: Promise<boolean>;
  isGone = false;
  said = "";

  constructor() {
    const { SystemRoot = "C:\\Windows", TEMP, TMP, USERPROFILE, LOCALAPPDATA } = process.env;
    // Only what PowerShell needs to start. The runner's token is not its business.
    const env = {
      SystemRoot,
      windir: SystemRoot,
      TEMP,
      TMP,
      USERPROFILE,
      LOCALAPPDATA,
      HELIX_RUNNER_PID: String(process.pid),
    };
    this.process = spawn(
      join(SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { env: env as unknown as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    const { stdin, stdout, stderr } = this.process;
    this.process.on("error", (error) => this.lose(error.message));
    this.process.on("exit", () => this.lose("It ended"));
    stdin?.on("error", () => {});
    stderr?.on("data", (chunk: Buffer) => {
      if (this.said.length < 2000) this.said += chunk;
    });
    if (stdout)
      createInterface({ input: stdout }).on("line", (line) => {
        const [answer, name = ""] = line.trim().split(" ");
        this.waiting.get(name)?.(answer === "ok");
      });
    this.ready = this.answer("ready", START_MS);
    // Nobody waits for this process, so it must not keep the runner from ending.
    this.process.unref();
    for (const stream of [stdin, stdout, stderr]) (stream as unknown as { unref?: () => void } | null)?.unref?.();
  }

  private lose(why: string): void {
    this.isGone = true;
    this.said ||= why;
    for (const answer of [...this.waiting.values()]) answer(false);
  }

  private answer(name: string, ms: number): Promise<boolean> {
    if (this.isGone) return Promise.resolve(false);
    return new Promise((done) => {
      const settle = (ok: boolean) => {
        clearTimeout(timer);
        this.waiting.delete(name);
        done(ok);
      };
      const timer = setTimeout(() => settle(false), ms);
      this.waiting.set(name, settle);
    });
  }

  ask(line: string, name: string): Promise<boolean> {
    const answered = this.answer(name, ANSWER_MS);
    if (!this.isGone) this.process.stdin?.write(`${line}\n`);
    return answered;
  }

  close(): void {
    this.isGone = true;
    this.process.stdin?.end();
  }
}

let keeper: Keeper | null = null;
let idle: NodeJS.Timeout | undefined;
let held = 0;
let count = 0;

async function readyKeeper(): Promise<Keeper | null> {
  if (!keeper || keeper.isGone) keeper = new Keeper();
  const current = keeper;
  if (await current.ready) return current;
  current.close();
  return null;
}

function rest(): void {
  clearTimeout(idle);
  if (held > 0) return;
  idle = setTimeout(() => {
    keeper?.close();
    keeper = null;
  }, IDLE_MS);
  idle.unref();
}

/** The process that holds the others, if there is one. */
export const keeperPid = (): number | null => (keeper && !keeper.isGone ? (keeper.process.pid ?? null) : null);

/** Null when programs can be held together on this machine, otherwise why not. */
export async function whyNoJobs(): Promise<string | null> {
  const works = await readyKeeper();
  rest();
  return works ? null : (keeper?.said.trim().split(/\r?\n/)[0] ?? "It did not start");
}

export interface Held {
  /** Ends the process and everything it started, also what its parents no longer show. False when that did not work. */
  end: () => Promise<boolean>;
}

/**
 * Starts a process with `create` and holds together whatever it starts. When Windows does not play along, the process
 * runs all the same and `end` answers false. Null when `create` changed its mind.
 */
export async function startHeld(
  create: () => ChildProcess | null,
): Promise<{ child: ChildProcess; held: Held } | null> {
  held += 1;
  clearTimeout(idle);
  const release = () => {
    held -= 1;
    rest();
  };
  const current = await readyKeeper();
  const after = Date.now() - CLOCK_SLACK_MS;
  let child: ChildProcess | null = null;
  try {
    child = create();
  } finally {
    if (!child) release();
  }
  if (!child) return null;
  const name = String(++count);
  const taken =
    current && child.pid !== undefined
      ? current.ask(`hold ${name} ${child.pid} ${fileTime(after)} ${fileTime(Date.now() + CLOCK_SLACK_MS)}`, name)
      : Promise.resolve(false);
  let ending: Promise<boolean> | null = null;
  const end = () => {
    ending ??= taken.then((ok) => (ok && current ? current.ask(`end ${name}`, name) : false)).finally(release);
    return ending;
  };
  return { child, held: { end } };
}
