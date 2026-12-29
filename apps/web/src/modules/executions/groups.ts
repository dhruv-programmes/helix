import type { Execution, ExecutionState } from "@helix/contracts";

/** Runs in the order a person cares about: what waits for them, what is moving, what is stuck, what is over. */
export const RUN_GROUPS = [
  { key: "review", label: "Ready for review", states: ["ready"] },
  { key: "working", label: "Working", states: ["running", "verifying", "preparing"] },
  { key: "paused", label: "Paused", states: ["paused"] },
  { key: "queued", label: "Waiting for a runner", states: ["queued"] },
  { key: "finished", label: "Finished", states: ["completed", "failed", "canceled"] },
] as const satisfies readonly { key: string; label: string; states: readonly ExecutionState[] }[];
export type RunGroupKey = (typeof RUN_GROUPS)[number]["key"];

const GROUP_OF = Object.fromEntries(
  RUN_GROUPS.flatMap((group) => group.states.map((state) => [state, group.key])),
) as Record<ExecutionState, RunGroupKey>;

/** Newest first, except the queue, which a runner works through from the oldest. */
export function groupRuns(runs: readonly Execution[]): { key: RunGroupKey; label: string; items: Execution[] }[] {
  const groups = RUN_GROUPS.map((group) => ({ key: group.key, label: group.label, items: [] as Execution[] }));
  for (const run of runs) groups.find((group) => group.key === GROUP_OF[run.state])?.items.push(run);
  for (const group of groups)
    group.items.sort((a, b) =>
      group.key === "queued" ? a.createdAt.localeCompare(b.createdAt) : b.updatedAt.localeCompare(a.updatedAt),
    );
  return groups.filter((group) => group.items.length > 0);
}
