import type { CheckResult, RepositoryConfig } from "@helix/contracts";
import type { Env } from "./env.ts";
import { commandEnv } from "./env.ts";
import type { EventStream } from "./events.ts";
import { runShell } from "./process.ts";
import type { Redactor } from "./redact.ts";
import { CappedText, clip, formatDuration, LineReader, settledLine, storable } from "./text.ts";

const OUTPUT_HEAD = 4_000;
const OUTPUT_TAIL = 28_000;

type CheckKind = "setup" | "lint" | "build" | "test" | "browser";
export interface Check {
  kind: CheckKind;
  name: string;
  command: string;
}

/** The repository's own commands, cheapest first. */
export function configuredChecks(config: RepositoryConfig): Check[] {
  const all: [CheckKind, string, string | null][] = [
    ["setup", "Setup", config.setupCommand],
    ["lint", "Lint", config.lintCommand],
    ["build", "Build", config.buildCommand],
    ["test", "Tests", config.testCommand],
    ["browser", "Browser tests", config.browserCommand],
  ];
  return all.flatMap(([kind, name, command]) => (command?.trim() ? [{ kind, name, command: command.trim() }] : []));
}

export const pendingResult = (check: Check): CheckResult => ({
  name: check.name,
  kind: check.kind,
  command: check.command,
  status: "pending",
  exitCode: null,
  durationMs: null,
  output: null,
  baseline: null,
});

export interface CheckContext {
  cwd: string;
  env: Env;
  timeoutMinutes: number;
  /** Length of a minute, so tests do not have to wait for one. */
  minuteMs: number;
  signal: AbortSignal;
  events: EventStream;
  redactor: Redactor;
  /** Added to titles when the same check runs in more than one place. */
  where?: string;
}

/** Runs one command and records exactly what happened. Only exit code 0 counts as passed. */
export async function runCheck(check: Check, context: CheckContext): Promise<CheckResult> {
  const { events, redactor } = context;
  const label = context.where ? `${check.name} ${context.where}` : check.name;
  const data = { check: check.kind, command: check.command, ...(context.where ? { where: context.where } : {}) };
  events.emit({
    kind: "check",
    title: `${label}: ${clip(check.command, 200)}`,
    data: { ...data, phase: "started" },
    activity: `Running ${clip(check.command, 200)}`,
  });
  const output = new CappedText(OUTPUT_HEAD, OUTPUT_TAIL);
  const readers = [0, 1].map(
    () =>
      new LineReader((raw) => {
        const line = settledLine(raw);
        output.push(`${line}\n`);
        events.output(line, { kind: "check", title: `${label} output`, data: { ...data, phase: "output" } });
      }),
  );
  let result: Awaited<ReturnType<typeof runShell>>;
  try {
    result = await runShell(check.command, {
      cwd: context.cwd,
      env: commandEnv(context.env),
      signal: context.signal,
      timeoutMs: context.timeoutMinutes * context.minuteMs,
      onStdout: (chunk) => readers[0]!.push(chunk),
      onStderr: (chunk) => readers[1]!.push(chunk),
    });
  } catch (error) {
    // The shell itself could not start. That is a failed check, not a crashed runner.
    output.push(`HELIX could not start this command: ${error instanceof Error ? error.message : String(error)}\n`);
    result = { code: null, signal: null, stopped: null, durationMs: 0 };
  }
  for (const reader of readers) reader.end();
  context.signal.throwIfAborted();

  const passed = result.code === 0;
  const outcome =
    result.stopped === "timeout"
      ? `stopped after ${context.timeoutMinutes} ${context.timeoutMinutes === 1 ? "minute" : "minutes"}`
      : `exit code ${result.code ?? "none"}`;
  if (result.stopped === "timeout") output.push(`\n[HELIX ${outcome}: the time limit for one command]\n`);
  events.emit({
    kind: "check",
    level: passed ? "success" : "error",
    title: `${label} ${passed ? "passed" : "failed"} in ${formatDuration(result.durationMs)}${passed ? "" : `, ${outcome}`}`,
    data: { ...data, phase: "finished", exitCode: result.code, durationMs: result.durationMs },
  });
  return {
    ...pendingResult(check),
    status: passed ? "passed" : "failed",
    exitCode: result.code,
    durationMs: result.durationMs,
    output: storable(redactor.text(output.toString())),
  };
}

export const skipped = (check: Check, why: string): CheckResult => ({
  ...pendingResult(check),
  status: "skipped",
  output: why,
});

/** Runs every check, whatever the others say, except after a failed setup: nothing that follows would mean anything. */
export async function runChecks(checks: readonly Check[], context: CheckContext): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    const setupFailed = results.some((result) => result.kind === "setup" && result.status === "failed");
    results.push(setupFailed ? skipped(check, "Not run, because setup failed.") : await runCheck(check, context));
  }
  return results;
}

export function summarize(results: readonly CheckResult[]): string {
  if (results.length === 0) return "No check commands are configured, so nothing was tested.";
  const names = (status: CheckResult["status"], before = false) =>
    results
      .filter((result) => result.status === status && (result.baseline === "failed") === before)
      .map((result) => result.name)
      .join(", ");
  const parts = [
    ["Failed", names("failed")],
    ["Already failing before this change", names("failed", true)],
    ["Passed", names("passed")],
    ["Not run", names("skipped")],
  ];
  return parts.flatMap(([label, list]) => (list ? [`${label}: ${list}.`] : [])).join(" ");
}
