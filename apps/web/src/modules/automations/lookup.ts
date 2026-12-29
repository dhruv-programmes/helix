import type { Automation, AutomationRun, SyncCollection } from "@helix/contracts";
import { useEffect, useRef } from "react";
import { useDerived } from "@/data/hooks.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { exists, nameOf } from "./actions.ts";
import type { Exists } from "./draft.ts";
import { type Definition, type NameOf, type Piece, rulePieces } from "./sentence.ts";

const NAMED: SyncCollection[] = ["users", "labels", "agents", "applications", "repositories", "projects"];

/** Names for rendering. Each is a new function when something was renamed or deleted, so sentences follow. */
export function useNames(): { nameOf: NameOf; exists: Exists } {
  return useDerived(NAMED, () => ({
    nameOf: (type, id) => nameOf(type, id),
    exists: (type, id) => exists(type, id),
  }));
}
export function useRulePieces(rule: Definition): Piece[] {
  return useDerived(NAMED, () => rulePieces(rule, nameOf), [rule]);
}

/**
 * What a rule did, newest first. Runs are not part of the live stream, so an open page asks again now and then; a rule
 * that did something also changes its own row, and that asks at once.
 */
export function useRuns(rule: Automation, options: { watch?: boolean } = {}) {
  const query = useApi(
    "automations.runs",
    { params: { id: rule.id } },
    { staleTime: 5 * 60_000, refetchInterval: options.watch ? 15_000 : false },
  );
  const { refetch } = query;
  const seen = useRef(rule.runCount);
  useEffect(() => {
    if (seen.current === rule.runCount) return;
    seen.current = rule.runCount;
    void refetch();
  }, [rule.runCount, refetch]);
  return query;
}

export const RESULT_TEXT: Record<AutomationRun["status"], string> = {
  succeeded: "Applied",
  skipped: "Skipped",
  failed: "Failed",
};
/** What else a rule has to get along with. */
export const agentsAndRunners = () => ({
  agents: store.all("agents"),
  runners: store.all("runners"),
  repositories: store.all("repositories"),
  projects: store.all("projects"),
  rules: store.all("automations"),
});
