import { type Execution, isActiveExecution } from "@helix/contracts";
import { Bot, SearchX, Zap } from "lucide-react";
import { useEffect, useMemo } from "react";
import { canCancel, canPause, canResume } from "@/actions/other.ts";
import { runCommand, useTargets } from "@/commands/registry.ts";
import { FilterBar } from "@/components/filter-bar.tsx";
import { ObjectList, SelectionBar } from "@/components/list.tsx";
import { Page } from "@/components/page.tsx";
import { ExecutionRow } from "@/components/rows.tsx";
import { Button, EmptyState } from "@/components/ui/basics.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { compileFilter } from "@/search/filters.ts";
import { groupRuns } from "./groups.ts";
import { RunnerNotice } from "./runner-notice.tsx";
import { setRunTrail } from "./trail.ts";

const TABS = [
  { value: "", label: "All" },
  { value: "state:ready", label: "Ready for review" },
  { value: "is:active", label: "Active" },
  { value: "is:finished", label: "Finished" },
] as const;
const renderRow = (run: Execution) => <ExecutionRow run={run} />;

export function ExecutionsPage(_props: { params: Record<string, string> }) {
  const query = useQueryParam("q") ?? "";
  const me = useMyId();
  const counts = useDerived(["executions"], () => {
    const runs = store.all("executions");
    return {
      "state:ready": runs.filter((run) => run.state === "ready").length,
      "is:active": runs.filter((run) => isActiveExecution(run.state)).length,
    } as Record<string, number>;
  });
  const matching = useDerived(
    ["executions", "issues", "agents", "projects", "users"],
    () => store.all("executions").filter(compileFilter("execution", query)),
    [query, me],
  );
  const groups = useMemo(() => {
    const grouped = groupRuns(matching);
    return grouped.map(({ key, label, items }) => ({
      key,
      items,
      ...(grouped.length > 1 ? { header: label } : {}),
    }));
  }, [matching]);
  useEffect(() => setRunTrail(groups.flatMap((group) => group.items.map((run) => run.id))), [groups]);
  return (
    <Page
      title="Agent executions"
      madeOf={["executions"]}
      tabs={TABS.map((tab) => ({ ...tab, ...(counts[tab.value] ? { count: counts[tab.value] as number } : {}) }))}
      tab={TABS.some((tab) => tab.value === query) ? query : "custom"}
      onTabChange={(value) => setQuery({ q: value || null }, {})}
      headerActions={
        <Button asChild>
          <Link href="/agents">
            <Bot /> Agents and runners
          </Link>
        </Button>
      }
      filters={
        <FilterBar type="execution" value={query} onChange={(next) => setQuery({ q: next || null })} noun="runs" />
      }
      scroll={false}
    >
      <RunnerNotice />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ObjectList
          id="executions"
          type="execution"
          label="Agent runs"
          groups={groups}
          renderRow={renderRow}
          empty={<NothingHere query={query} />}
        />
        <RunSelectionBar />
      </div>
    </Page>
  );
}

function RunSelectionBar() {
  const canDispatch = useCan("executions.dispatch");
  const ids = useTargets((state) => (state.selection.length > 0 ? state.selection.map((ref) => ref.id).join() : ""));
  const can = useDerived(["executions"], () => {
    const runs = ids.split(",").flatMap((id) => store.get("executions", id) ?? []);
    const active = runs.filter(canCancel);
    return {
      pause: runs.some(canPause),
      resume: runs.some(canResume),
      cancel: active.length > 0,
      onlyChecks: active.every((run) => run.state === "verifying"),
    };
  }, [ids]);
  return (
    <SelectionBar noun="run">
      {canDispatch && can.pause && (
        <Button variant="ghost" onClick={() => runCommand("execution.pause")}>
          Pause
        </Button>
      )}
      {canDispatch && can.resume && (
        <Button variant="ghost" onClick={() => runCommand("execution.resume")}>
          Resume
        </Button>
      )}
      {canDispatch && can.cancel && (
        <Button variant="ghost" onClick={() => runCommand("execution.cancel")}>
          {can.onlyChecks ? "Stop the checks" : "Cancel"}
        </Button>
      )}
      <Button variant="ghost" onClick={() => runCommand("actions.open")}>
        More
      </Button>
    </SelectionBar>
  );
}

const EMPTY_TAB: Record<string, { title: string; text: string }> = {
  "state:ready": { title: "Nothing waits for a review", text: "Runs appear here when an agent has finished its work." },
  "is:active": { title: "No run is active", text: "Runs appear here from the moment they are queued." },
  "is:finished": { title: "No run has finished yet", text: "Reviewed, failed and canceled runs are kept here." },
};
function NothingHere({ query }: { query: string }) {
  const none = useDerived(["executions"], () => store.all("executions").length === 0);
  const canDispatch = useCan("executions.dispatch");
  if (none)
    return (
      <EmptyState
        icon={<Zap />}
        title="No agent has worked here yet"
        action={
          <Button asChild variant="primary">
            <Link href="/issues">Choose an issue</Link>
          </Button>
        }
      >
        {canDispatch
          ? "Open an issue and choose Resolve now. The agent's work, HELIX's checks and your review are kept here."
          : "When someone sends an agent to work on an issue, you can follow it here."}
      </EmptyState>
    );
  const tab = EMPTY_TAB[query];
  return (
    <EmptyState
      icon={tab ? <Zap /> : <SearchX />}
      title={tab?.title ?? "No runs match"}
      action={<Button onClick={() => setQuery({ q: null })}>Show all runs</Button>}
    >
      {tab?.text ?? "Remove a filter, or look at all runs."}
    </EmptyState>
  );
}
