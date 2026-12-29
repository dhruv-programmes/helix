import { type ExecutionLimits, type FailureReason, plainText, type RunnerExecuteJob } from "@helix/contracts";
import type { AgentParser, AgentSignal, AgentUsage, Launch } from "./agents/types.ts";
import type { EventStream } from "./events.ts";
import { LoopDetector } from "./loops.ts";
import { type RunResult, run } from "./process.ts";
import { CappedText, clip, firstLine, LineReader, settledLine } from "./text.ts";

export interface AgentFailure {
  reason: FailureReason;
  detail: string;
}

export interface AgentReport {
  exit: RunResult;
  /** Why HELIX or the agent itself says this run did not work out. Null when it ended normally. */
  failure: AgentFailure | null;
  summary: string | null;
  usage: AgentUsage & { toolCalls: number };
  repeatedActions: boolean;
}

export interface SuperviseOptions {
  launch: Launch;
  parser: AgentParser;
  mustReport: boolean;
  name: string;
  workdir: string;
  limits: ExecutionLimits;
  /** Only for the wording. `limits` is what counts. */
  whole?: RunnerExecuteJob["whole"];
  minuteMs: number;
  signal: AbortSignal;
  events: EventStream;
  onSession: (id: string) => void;
  /** Handed over at the start and kept up to date, so what was used is known however the run ends. */
  onUsage?: (usage: AgentReport["usage"]) => void;
}

/** An agent that has given its answer and says nothing more is only held up by something it started. */
const QUIET_AFTER_RESULT = 0.5;
/** Agents keep trying for as long as they are let. People should hear what is wrong before the time limit. */
const OFFLINE_MINUTES = 5;
/** How often numbers that still grow are sent. They are for the case that this runner never gets to send the last ones. */
const INTERIM_USAGE_MINUTES = 0.5;
const RETRY_GAP_MINUTES = 2;

const CLAIM = /^[\s*_>#-]*outcome[\s*_]*:/im;

type ToolStart = Extract<AgentSignal, { type: "tool_start" }>;
type ToolEnd = Extract<AgentSignal, { type: "tool_end" }>;

const VERBS: Record<ToolStart["action"], string> = {
  command: "Running",
  edit: "Editing",
  read: "Reading",
  search: "Searching for",
  web: "Looking up",
  other: "Using",
};
const describe = ({ action, name, target }: ToolStart): string =>
  target ? `${action === "other" ? `Using ${name}:` : VERBS[action]} ${target}` : `Using ${name}`;

/** Turns what the agent does into events people can follow. */
class Narrator {
  private readonly open = new Map<string, { start: ToolStart; seq: number; at: number }>();

  constructor(private readonly events: EventStream) {}

  start(start: ToolStart): void {
    const isCommand = start.action === "command";
    const seq = this.events.emit({
      kind: isCommand ? "command" : "tool",
      title: isCommand ? start.target || start.name : [start.name, start.target].filter(Boolean).join(" "),
      data: { callId: start.id, tool: start.name, target: start.target, phase: "started" },
      activity: describe(start),
    });
    this.open.set(start.id, { start, seq, at: performance.now() });
  }

  end(end: ToolEnd): void {
    const call = this.open.get(end.id);
    this.open.delete(end.id);
    for (const path of end.files ?? []) this.events.emit({ kind: "file", title: `Edited ${path}`, data: { path } });
    if (!call) return;
    const { start, seq, at } = call;
    const durationMs = Math.round(performance.now() - at);
    const data = { callId: end.id, tool: start.name, target: start.target, phase: "finished", ok: end.ok, durationMs };
    if (start.action === "command") {
      // A quick command needs one line, not two.
      this.events.retract(seq);
      this.events.emit({
        kind: "command",
        level: end.ok ? "info" : "warn",
        title: start.target || start.name,
        detail: end.output,
        data: { ...data, exitCode: end.exitCode },
      });
    } else if (!end.ok)
      this.events.emit({ kind: "tool", level: "warn", title: `${start.name} did not work`, detail: end.output, data });
  }
}

const usageTitle = (usage: AgentUsage): string => {
  const parts = [
    usage.inputTokens === null ? null : `${usage.inputTokens.toLocaleString("en")} input tokens`,
    usage.outputTokens === null ? null : `${usage.outputTokens.toLocaleString("en")} output tokens`,
    usage.costUsd === null ? null : `$${usage.costUsd.toFixed(2)}`,
  ].filter(Boolean);
  return `The agent reports ${parts.join(", ") || "no usage"}`;
};

/** Names the limit somebody set and all that the run used of it, not what was left after a pause. */
function budgetText(costUsd: number, limits: ExecutionLimits, whole: SuperviseOptions["whole"]): string {
  const total = costUsd + (whole?.usage.costUsd ?? 0);
  const allowed = whole?.limits.maxCostUsd ?? limits.maxCostUsd ?? 0;
  return `The agent reported $${total.toFixed(2)} of $${allowed.toFixed(2)} allowed.`;
}

function timeoutText(limits: ExecutionLimits, whole: SuperviseOptions["whole"]): string {
  const minutes = (count: number) => `${count} ${count === 1 ? "minute" : "minutes"}`;
  const before = Math.round(whole?.minutes ?? 0);
  if (!whole || before === 0) return `The agent was stopped after ${minutes(limits.maxMinutes)}.`;
  return `The agent was stopped after ${minutes(before + limits.maxMinutes)} in all, of ${minutes(whole.limits.maxMinutes)} allowed.`;
}

/** Runs the agent, narrates it, and stops it at the limits of the run. */
export async function superviseAgent(options: SuperviseOptions): Promise<AgentReport> {
  const { launch, parser, limits, events, name } = options;
  const narrator = new Narrator(events);
  const loops = new LoopDetector(limits.maxRepeats);
  const limitReached = new AbortController();
  const isDone = new AbortController();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let offline: { since: number; last: number } | null = null;
  const usage = {
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    turns: null,
    toolCalls: 0,
  } as AgentReport["usage"];
  options.onUsage?.(usage);
  let interimUsage: { timer: ReturnType<typeof setTimeout> } | null = null;
  // The first numbers go out soon after they are known, and later ones wait their turn, so a long silence hides nothing.
  let nextInterim = 0;
  const tellInterim = () => {
    if (interimUsage) return;
    const tell = () => {
      interimUsage = null;
      nextInterim = performance.now() + INTERIM_USAGE_MINUTES * options.minuteMs;
      events.emit({ kind: "usage", title: usageTitle(usage), data: { ...usage, interim: true } });
    };
    interimUsage = { timer: setTimeout(tell, Math.max(0, nextInterim - performance.now())) };
  };
  const dropInterim = () => {
    clearTimeout(interimUsage?.timer);
    interimUsage = null;
  };
  const printed = new CappedText(0, 8_000);
  const errors = new CappedText(0, 4_000);
  const seen: { limit: AgentFailure | null; result: Extract<AgentSignal, { type: "result" }> | null } = {
    limit: null,
    result: null,
  };

  const stop = (reason: FailureReason, detail: string) => {
    if (seen.limit) return;
    seen.limit = { reason, detail };
    limitReached.abort();
  };

  const handle = (signal: AgentSignal): void => {
    // Output that was already on its way when the run was stopped describes nothing people asked for.
    if (seen.limit) return;
    if (signal.type === "retry") {
      if (signal.giveUp) {
        stop("agent_error", signal.giveUp);
        return;
      }
      // Counted from one attempt to the next, because an agent that got through again may stay silent for long.
      const now = performance.now();
      if (!offline || now - offline.last > RETRY_GAP_MINUTES * options.minuteMs) offline = { since: now, last: now };
      offline.last = now;
      if (now - offline.since >= OFFLINE_MINUTES * options.minuteMs) {
        stop(
          "agent_error",
          `${name} got no answer from its model server for ${OFFLINE_MINUTES} minutes. The last thing it said was: ${firstLine(signal.text)}. Check the network, proxy and firewall of the runner's machine, then dispatch again.`,
        );
        return;
      }
      events.emit({
        kind: "log",
        level: "warn",
        title: firstLine(signal.text),
        activity: signal.text,
      });
      return;
    }
    offline = null;
    switch (signal.type) {
      case "session":
        events.session = signal.id;
        options.onSession(signal.id);
        return;
      case "message": {
        const title = firstLine(signal.text);
        events.emit({
          kind: "message",
          title,
          detail: signal.text.trim() === title ? null : signal.text,
          // One line that is shown as it is, so without the marks of its formatting.
          activity: plainText(title),
        });
        return;
      }
      case "tool_start": {
        usage.toolCalls += 1;
        narrator.start(signal);
        const loop = loops.record(signal.name, signal.input);
        const what = clip(`${signal.name} ${signal.target}`.trim(), 200);
        if (loop === "same")
          stop("loop_detected", `The agent made the same call ${limits.maxRepeats} times in a row: ${what}`);
        if (loop === "alternating")
          stop(
            "loop_detected",
            `The agent switched between the same two calls ${limits.maxRepeats} times. The last one was: ${what}`,
          );
        return;
      }
      case "tool_end":
        narrator.end(signal);
        return;
      case "log":
        printed.push(`${signal.text}\n`);
        events.output(signal.text, { kind: "log" });
        return;
      case "error":
        events.emit({ kind: "error", level: "error", title: firstLine(signal.text), detail: signal.text });
        return;
      case "usage": {
        const { type: _type, interim, ...totals } = signal;
        // Agents leave out what did not change, and that must not erase what is known.
        for (const [key, value] of Object.entries(totals)) if (value !== null) usage[key as keyof AgentUsage] = value;
        if (interim) {
          tellInterim();
          return;
        }
        dropInterim();
        events.emit({ kind: "usage", title: usageTitle(usage), data: { ...usage } });
        // Once the work is done there is nothing left to save by stopping.
        if (limits.maxCostUsd !== null && usage.costUsd !== null && usage.costUsd >= limits.maxCostUsd && !seen.result)
          stop("budget_exceeded", budgetText(usage.costUsd, limits, options.whole));
        return;
      }
      case "result":
        // An agent may be woken by something it started and speak again. That does not undo what it reported.
        if (
          !seen.result ||
          seen.result.failure ||
          !CLAIM.test(seen.result.summary ?? "") ||
          CLAIM.test(signal.summary ?? "")
        )
          seen.result = signal;
        return;
    }
  };

  const stdout = new LineReader((line) => {
    for (const signal of parser.parse(settledLine(line))) handle(signal);
    if (!seen.result) return;
    clearTimeout(quiet);
    quiet = setTimeout(() => isDone.abort(), QUIET_AFTER_RESULT * options.minuteMs);
  });
  const stderr = new LineReader((raw) => {
    const line = settledLine(raw);
    errors.push(`${line}\n`);
    if (!seen.limit) events.output(line, { kind: "log" });
  });
  const timer = setTimeout(() => {
    // Its answer is in, so the time went into waiting for something it left running.
    if (seen.result) return isDone.abort();
    stop("timeout", timeoutText(limits, options.whole));
  }, limits.maxMinutes * options.minuteMs);
  let exit: RunResult;
  try {
    exit = await run(launch.program, launch.args, {
      cwd: options.workdir,
      env: launch.env,
      stdin: launch.stdin,
      endsFamily: true,
      signal: AbortSignal.any([options.signal, limitReached.signal, isDone.signal]),
      onStdout: (chunk) => stdout.push(chunk),
      onStderr: (chunk) => stderr.push(chunk),
    });
  } finally {
    clearTimeout(timer);
    clearTimeout(quiet);
    dropInterim();
  }
  stdout.end();
  stderr.end();

  return {
    exit,
    failure: seen.limit ?? seen.result?.failure ?? unexplainedExit(),
    // A plain command has no closing message, so the end of what it printed stands in for one.
    summary: seen.result?.summary?.trim() || (options.mustReport ? null : printed.toString().trim()) || null,
    usage,
    repeatedActions: loops.repeated,
  };

  /** Null when the agent ended the way it should. */
  function unexplainedExit(): AgentFailure | null {
    if (exit.stopped !== null || seen.result) return null;
    const said = errors.toString().trim() || printed.toString().trim();
    const tail = said ? `\n${said}` : "";
    if (exit.code !== 0)
      return {
        reason: "agent_error",
        detail: `${name} stopped with ${exit.code === null ? `signal ${exit.signal}` : `exit code ${exit.code}`}.${tail}`,
      };
    return options.mustReport
      ? { reason: "agent_error", detail: `${name} stopped without finishing its report.${tail}` }
      : null;
  }
}
