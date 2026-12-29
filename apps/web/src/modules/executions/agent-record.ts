import { type Execution, isWorkingExecution } from "@helix/contracts";

/** How a run turned out, judged by people and by HELIX, never by the agent. */
export type Outcome =
  "approved" | "sent_back" | "rejected" | "failed" | "canceled" | "waiting" | "working" | "paused" | "queued";
export const OUTCOME_LABEL: Record<Outcome, string> = {
  approved: "Approved",
  sent_back: "Changes requested",
  rejected: "Rejected",
  failed: "Did not finish",
  canceled: "Canceled",
  waiting: "Waiting for a review",
  working: "Working",
  paused: "Paused",
  queued: "Waiting for a runner",
};
export function outcomeOf(run: Pick<Execution, "state" | "review">): Outcome {
  if (run.review === "approved") return "approved";
  if (run.review === "changes_requested") return "sent_back";
  if (run.review === "rejected") return "rejected";
  if (run.state === "failed") return "failed";
  if (run.state === "canceled") return "canceled";
  if (run.state === "paused" || run.state === "queued") return run.state;
  return isWorkingExecution(run.state) ? "working" : "waiting";
}

export interface AgentRecord {
  /** Newest first. */
  runs: Execution[];
  counts: Record<Outcome, number>;
  /** Runs with a result that says something about the agent: reviewed by a person, or not finished. */
  decided: number;
  /** Middle of the working times of finished runs. */
  typicalMs: number | null;
  /** Null when no run reported its cost. */
  costUsd: number | null;
}
/** One record for each agent, the busiest first. */
export function recordsByAgent(all: readonly Execution[]): { agentId: string; record: AgentRecord }[] {
  const runs = new Map<string, Execution[]>();
  for (const run of all) {
    const known = runs.get(run.agentId);
    if (known) known.push(run);
    else runs.set(run.agentId, [run]);
  }
  return [...runs]
    .map(([agentId, theirs]) => ({ agentId, record: recordOf(theirs) }))
    .sort((a, b) => b.record.runs.length - a.record.runs.length);
}
export function recordOf(all: readonly Execution[]): AgentRecord {
  const runs = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const counts: Record<Outcome, number> = {
    approved: 0,
    sent_back: 0,
    rejected: 0,
    failed: 0,
    canceled: 0,
    waiting: 0,
    working: 0,
    paused: 0,
    queued: 0,
  };
  for (const run of runs) counts[outcomeOf(run)]++;
  const times = runs
    .flatMap((run) =>
      run.startedAt && run.finishedAt && run.state !== "canceled"
        ? [Date.parse(run.finishedAt) - Date.parse(run.startedAt)]
        : [],
    )
    .sort((a, b) => a - b);
  const costs = runs.flatMap((run) => run.usage.costUsd ?? []);
  return {
    runs,
    counts,
    decided: counts.approved + counts.sent_back + counts.rejected + counts.failed,
    typicalMs: times[Math.floor(times.length / 2)] ?? null,
    costUsd: costs.length > 0 ? costs.reduce((sum, cost) => sum + cost, 0) : null,
  };
}
