import type { Feedback, Issue } from "@helix/contracts";
import { compileFeedbackFilter, parseQuery } from "@helix/search";
import { MessageSquareText, Paperclip, Video } from "lucide-react";
import { useDeferredValue } from "react";
import type { ListGroup } from "@/components/list.tsx";
import { ProjectMark, Time } from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { compileFilter, filterContext } from "@/search/filters.ts";
import { above, KindIcon } from "./feedback-parts.tsx";
import { DAY, decidingIssue, outcomeOf, type Tab, tabOf } from "./feedback-state.ts";

export type Sort = "newest" | "oldest" | "value";
export const SORTS: Record<Sort, string> = { newest: "Newest first", oldest: "Oldest first", value: "Most valuable" };
export const isSort = (value: string | null): value is Sort => value !== null && value in SORTS;

const issueOf = (item: Feedback): Issue | undefined =>
  decidingIssue(store.get("issues", item.issueId), (id) => store.get("issues", id));
export const placeOf = (item: Feedback) => tabOf(outcomeOf(item, issueOf(item)), item.customerId !== null);

/** `compileFilter` cannot answer `plan:` for feedback, because a report only holds the id of its customer. */
function matcher(query: string): (item: Feedback) => boolean {
  const parsed = parseQuery(query);
  const matches = compileFeedbackFilter(parsed, {
    ...filterContext(),
    customerPlan: (id) => store.get("customers", id)?.plan ?? null,
  });
  if (!parsed.text.trim()) return matches;
  const reads = compileFilter("feedback", parsed.text);
  return (item) => reads(item) && matches(item);
}

const worthOf = (item: Feedback) => store.get("customers", item.customerId)?.value ?? -1;
const COMPARE: Record<Sort, (a: Feedback, b: Feedback) => number> = {
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
  value: (a, b) => worthOf(b) - worthOf(a) || b.createdAt.localeCompare(a.createdAt),
};

/**
 * The reports of one tab. New ones are split by how long they have been waiting for a decision. Linked and fixed ones
 * are gathered under their issue, the most reported first, which is how many people said the same.
 */
export function useFeedbackGroups(
  tab: Tab,
  query: string,
  sort: Sort,
): {
  groups: ListGroup<Feedback>[];
  /** Changes when another list was asked for, not when a report moved. */
  scope: string;
} {
  const text = useDeferredValue(query);
  const now = useNow();
  // Changes once an hour, so the split is right without rebuilding the list twice a minute.
  const hour = Math.floor(now / 3_600_000);
  const groups = useDerived(["feedback", "issues", "customers"], (): ListGroup<Feedback>[] => {
    if (tab === "errors") return [];
    const found = store
      .all("feedback")
      .filter(matcher(text))
      .filter((item) => tab === "all" || placeOf(item) === tab)
      .sort(COMPARE[sort]);
    if (tab === "new") {
      const since = (hour + 1) * 3_600_000 - DAY;
      const isFresh = (item: Feedback) => Date.parse(item.createdAt) >= since;
      const fresh = found.filter(isFresh);
      const waiting = found.filter((item) => !isFresh(item));
      if (fresh.length === 0 || waiting.length === 0 || sort === "value") return [{ key: "new", items: found }];
      const parts = [
        { key: "fresh", header: "Last 24 hours", items: fresh },
        { key: "waiting", header: "Waiting to be linked", items: waiting },
      ];
      return sort === "oldest" ? parts.reverse() : parts;
    }
    if (tab !== "linked" && tab !== "fixed") return [{ key: "all", items: found }];
    const byIssue = new Map<string, Feedback[]>();
    for (const item of found) {
      const key = issueOf(item)?.id ?? "none";
      byIssue.set(key, [...(byIssue.get(key) ?? []), item]);
    }
    return [...byIssue]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([key, items]) => ({ key, header: <IssueHeading id={key} />, items }));
  }, [tab, text, sort, hour]);
  return { groups, scope: `${tab} ${sort} ${text}` };
}

function IssueHeading({ id }: { id: string }) {
  const issue = useRow("issues", id);
  if (!issue) return <span>Being created, or no longer in memory</span>;
  return (
    <span data-obj={refKey({ type: "issue", id })} className="flex min-w-0 items-center gap-2">
      <StatusIcon status={issue.status} />
      <span className="shrink-0 font-normal tabular-nums text-subtle">{issue.identifier}</span>
      <span className="truncate">{issue.title}</span>
    </span>
  );
}

/** Two lines: who and when, then what they said. */
export function TriageRow({ item, showIssue }: { item: Feedback; showIssue: boolean }) {
  const customer = useRow("customers", item.customerId);
  const project = useRow("projects", item.projectId);
  const issue = useRow("issues", showIssue ? item.issueId : null);
  const isNew = item.status === "new";
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5 text-xs">
        <KindIcon kind={item.kind} />
        <span
          data-obj={customer ? refKey({ type: "customer", id: customer.id }) : undefined}
          className={cn(above, "min-w-0 shrink truncate", isNew ? "font-medium text-ink" : "text-muted")}
        >
          {customer?.name ?? (item.customerId ? "Customer" : "Anonymous")}
        </span>
        {customer?.company && <span className="min-w-0 flex-1 truncate text-subtle">{customer.company}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-subtle">
          {item.recordingId && <Video className="size-3.5" aria-label="Has a session recording" />}
          {item.attachmentCount > 0 && <Paperclip className="size-3.5" aria-label="Has files" />}
          <Time iso={item.createdAt} />
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn("min-w-0 flex-1 truncate", !isNew && "text-muted")}>{item.title}</span>
        {issue && (
          <span
            data-obj={refKey({ type: "issue", id: issue.id })}
            className={cn(above, "flex shrink-0 items-center gap-1 text-xs tabular-nums text-subtle")}
          >
            <StatusIcon status={issue.status} />
            {issue.identifier}
            {issue.feedbackCount > 1 && (
              <span data-tip={`${plural(issue.feedbackCount, "report")} on this issue`} className="flex gap-0.5">
                <MessageSquareText aria-hidden="true" className="size-3.5" />
                {issue.feedbackCount}
              </span>
            )}
          </span>
        )}
        <span data-tip={project?.name} className={cn(above, "shrink-0")}>
          <ProjectMark project={project} size={14} />
        </span>
      </span>
    </span>
  );
}
