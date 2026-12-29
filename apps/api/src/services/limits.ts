import { type ExecutionLimits, type ExecutionUsage, executionUsageSchema } from "@helix/contracts";
import type { ExecutionRow, RunnerJobRow } from "./executions.ts";

/** What earlier jobs of the same run used. A runner reports only its own. */
export interface Spent {
  usage: ExecutionUsage;
  minutes: number;
}

const NOTHING: Spent = {
  usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
  minutes: 0,
};
export const spentBefore = (job: RunnerJobRow): Spent => (job.payload.spent as Spent | undefined) ?? NOTHING;

export function totalUsage(job: RunnerJobRow, usage: ExecutionUsage): ExecutionUsage {
  const before = spentBefore(job).usage;
  const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
  return {
    inputTokens: add(before.inputTokens, usage.inputTokens),
    outputTokens: add(before.outputTokens, usage.outputTokens),
    costUsd: add(before.costUsd, usage.costUsd),
    turns: add(before.turns, usage.turns),
    toolCalls: before.toolCalls + usage.toolCalls,
  };
}

/** What a job said about its use while it was working, and the number of the event that said it. */
interface Reported {
  seq: number;
  usage: ExecutionUsage;
}

/**
 * The newest usage among these events, if it is news. The number decides, so a batch that arrives twice or late
 * changes nothing.
 */
export function newestReport(
  job: RunnerJobRow,
  events: readonly { seq: number; kind: string; data: unknown }[],
): Reported | null {
  let newest = (job.payload.reported as Reported | undefined) ?? null;
  const known = newest;
  for (const { seq, kind, data } of events) {
    if (kind !== "usage" || seq <= (newest?.seq ?? -1)) continue;
    const usage = executionUsageSchema.safeParse(data);
    if (usage.success) newest = { seq, usage: usage.data };
  }
  return newest === known ? null : newest;
}

/**
 * What the run used until now. A job that is lost never sends its total, so what it reported on the way counts.
 * Both numbers are totals of the whole run, so the larger one is right whether or not the total arrived too.
 */
export function usageSoFar(job: RunnerJobRow, execution: ExecutionRow): ExecutionUsage {
  const reported = job.payload.reported as Reported | undefined;
  if (!reported) return execution.usage;
  const { usage: known } = execution;
  const total = totalUsage(job, reported.usage);
  const larger = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  return {
    inputTokens: larger(known.inputTokens, total.inputTokens),
    outputTokens: larger(known.outputTokens, total.outputTokens),
    costUsd: larger(known.costUsd, total.costUsd),
    turns: larger(known.turns, total.turns),
    toolCalls: Math.max(known.toolCalls, total.toolCalls),
  };
}

/**
 * Which limit cannot be kept any more after this job was cut short. Claude Code, for one, says what it cost only at the
 * end, so an attempt that never ended may have used all of it. `told` is what the runner said when it ended the job, if
 * it still could. Null there means that no agent had been started.
 */
export function unknownSpending(
  job: RunnerJobRow,
  { limits }: ExecutionRow,
  told?: ExecutionUsage | null,
): "spending" | "turn" | null {
  if (!job.payload.startedAt) return null;
  const reported = (job.payload.reported as Reported | undefined)?.usage;
  if (told === null && !reported) return null;
  const isKnown = (key: "costUsd" | "turns") => (told?.[key] ?? reported?.[key] ?? null) !== null;
  if (limits.maxCostUsd !== null && !isKnown("costUsd")) return "spending";
  return limits.maxTurns !== null && !isKnown("turns") ? "turn" : null;
}

/** When work on a job ended at the latest. A computer that was off for a night did not work through it. */
export const lastSignOfLife = ({ leaseExpiresAt }: RunnerJobRow): Date =>
  new Date(Math.min(Date.now(), leaseExpiresAt?.getTime() ?? Number.POSITIVE_INFINITY));

/** Handed to the job that continues this one, so that a run cannot use its limits again with every pause. */
export function spentAfter(job: RunnerJobRow, execution: ExecutionRow): Spent {
  const { startedAt } = job.payload;
  const end = (job.finishedAt ?? lastSignOfLife(job)).getTime();
  const minutes = typeof startedAt === "string" ? Math.max(0, end - Date.parse(startedAt)) / 60_000 : 0;
  return { usage: usageSoFar(job, execution), minutes: spentBefore(job).minutes + minutes };
}

/** Someone decided that the run goes on, so there is always a little left of every limit. */
export function remainingLimits(limits: ExecutionLimits, { usage, minutes }: Spent): ExecutionLimits {
  const { maxMinutes, maxCostUsd, maxTurns } = limits;
  return {
    ...limits,
    maxMinutes: Math.max(1, Math.round(maxMinutes - minutes)),
    maxCostUsd: maxCostUsd === null ? null : Math.max(Math.min(0.01, maxCostUsd), maxCostUsd - (usage.costUsd ?? 0)),
    maxTurns: maxTurns === null ? null : Math.max(1, maxTurns - (usage.turns ?? 0)),
  };
}
