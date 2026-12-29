import type { Automation, AutomationRun } from "@helix/contracts";
import { Check, CircleX, Minus } from "lucide-react";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { OBJECT_LABEL, useTitle } from "@/data/objects.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { RESULT_TEXT, useRuns } from "./lookup.ts";

type Result = AutomationRun["status"];
const RESULT: Record<Result, { Icon: typeof Check; tone: string }> = {
  succeeded: { Icon: Check, tone: "text-good" },
  skipped: { Icon: Minus, tone: "text-subtle" },
  failed: { Icon: CircleX, tone: "text-bad" },
};
export function ResultIcon({ status, className }: { status: Result; className?: string }) {
  const { Icon, tone } = RESULT[status];
  return <Icon role="img" aria-label={RESULT_TEXT[status]} className={cn("size-3.5 shrink-0", tone, className)} />;
}
const FILTERS = ["all", "succeeded", "skipped", "failed"] as const;
type Filter = (typeof FILTERS)[number];
/* The API answers with the newest 100, and deletes runs after 90 days. */
const MOST = 100;

/** Everything a rule did, and why it did nothing when it did nothing. */
export function History({ rule, title = "History" }: { rule: Automation; title?: string }) {
  const runs = useRuns(rule, { watch: true });
  const wanted = useQueryParam("show") as Filter | null;
  const counts = { succeeded: 0, skipped: 0, failed: 0 };
  for (const run of runs.data ?? []) counts[run.status]++;
  const mixed = Object.values(counts).filter(Boolean).length > 1;
  const filter = wanted && FILTERS.includes(wanted) ? wanted : "all";
  const shown = runs.data?.filter((run) => filter === "all" || run.status === filter);
  return (
    <section aria-label={title}>
      <header className="mb-2 flex min-h-7 flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {rule.runCount > 0 && (
          <span className="text-xs tabular-nums text-subtle">Acted {plural(rule.runCount, "time")}</span>
        )}
        {(mixed || filter !== "all") && (
          <Parts className="ml-auto w-fit">
            <Segmented
              label="Which results"
              value={filter}
              options={[
                { id: "all", label: "All" },
                ...(["succeeded", "skipped", "failed"] as const)
                  .filter((status) => counts[status] > 0 || status === filter)
                  .map((status) => ({ id: status, label: RESULT_TEXT[status], count: counts[status] })),
              ]}
              onChange={(next) => setQuery({ show: next === "all" ? null : next })}
            />
          </Parts>
        )}
      </header>
      {runs.error && !runs.data ? (
        <LoadError what="the history" error={runs.error} retry={() => void runs.refetch()} />
      ) : !shown ? (
        <Skeleton lines={4} className="py-3" />
      ) : shown.length === 0 ? (
        <p className="max-w-[62ch] text-sm text-muted">
          {filter !== "all"
            ? `Nothing here was ${RESULT_TEXT[filter].toLowerCase()}.`
            : rule.enabled
              ? "Nothing yet. Each time the rule acts, is skipped or fails, it is listed here with the reason. Events that do not meet its conditions are not listed."
              : "This rule is off, so nothing happens. Turn it on to start."}
        </p>
      ) : (
        <ul className="overflow-hidden rounded-[10px] bg-raised shadow-control" aria-live="polite">
          {shown.map((run) => (
            <Run key={run.id} run={run} />
          ))}
        </ul>
      )}
      {runs.data?.length === MOST && (
        <p className="mt-2 text-xs text-subtle">These are the latest {MOST}. Older ones are deleted after 90 days.</p>
      )}
    </section>
  );
}

function Run({ run }: { run: AutomationRun }) {
  const target = { type: run.subjectType, id: run.subjectId };
  const title = useTitle(target);
  return (
    <li className="border-b border-line px-3 py-2 text-sm last:border-0">
      <div className="flex min-w-0 items-start gap-2">
        <ResultIcon status={run.status} className="mt-[3px]" />
        <p className={cn("min-w-0 flex-1 text-pretty", run.status !== "succeeded" && "text-muted")}>{run.detail}</p>
        <Time iso={run.createdAt} className="mt-px shrink-0 text-xs text-subtle" />
      </div>
      <p className="mt-0.5 flex min-w-0 pl-[22px] text-xs text-muted">
        {/* What it was about can have been deleted since. The line stays true without it. */}
        <ObjectLink target={target}>
          {title ? undefined : `${OBJECT_LABEL[run.subjectType].one} no longer in HELIX`}
        </ObjectLink>
      </p>
    </li>
  );
}
