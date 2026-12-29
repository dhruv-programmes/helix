import { type Feedback, ISSUE_STATUS_LABEL } from "@helix/contracts";
import { useState } from "react";
import { linkFeedback } from "@/actions/other.ts";
import { issueOptions } from "@/commands/core.tsx";
import type { CommandOption } from "@/commands/registry.ts";
import { Button, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { keyOf, queryClient, useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { above, cover, Part, Rows, rowClass, useOutcome } from "./feedback-parts.tsx";
import { type Candidate, LIKELY, rankMatches, type Similar } from "./feedback-state.ts";

/** Below this the texts share one or two everyday words. Kept behind a button, so they do not look like advice. */
const WEAK = 0.3;
const SHOWN = 3;

const issueIdOf = (id: string) => store.get("feedback", id)?.issueId;
/** For lists that open on a key: the likely issues first, then all the others. */
export function linkOptions(ids: readonly string[], choose: (issueId: string) => void): CommandOption[] {
  const [first] = ids;
  const similar = first
    ? queryClient.getQueryData<Similar>(keyOf("feedback.similar", { params: { id: first } }))
    : undefined;
  const current = first ? issueIdOf(first) : null;
  const likely = similar
    ? rankMatches(similar, issueIdOf)
        .candidates.filter((each) => each.score >= WEAK && each.issueId !== current)
        .slice(0, 5)
        .map((each) => each.issueId)
    : [];
  const project = first ? store.get("feedback", first)?.projectId : undefined;
  const isNear = (id: string) => Number(store.get("issues", id)?.projectId === project);
  // The sort is stable, so inside and outside the project open and recent ones stay first.
  const all = issueOptions(choose, current ? [current] : []).sort((a, b) => isNear(b.id) - isNear(a.id));
  return [
    ...likely.flatMap((id) => {
      const option = all.find((each) => each.id === id);
      return option ? [{ ...option, hint: `Similar, ${option.hint ?? ""}` }] : [];
    }),
    ...all.filter((option) => !likely.includes(option.id)),
  ];
}

/** Issues that may already cover an open report, and other reports that say the same. */
export function Matches({ item, canLink }: { item: Feedback; canLink: boolean }) {
  const similar = useApi("feedback.similar", { params: { id: item.id } });
  const [showWeak, setShowWeak] = useState(false);
  const { data } = similar;
  const ranked = useDerived(
    ["feedback", "issues"],
    // Text, because the shape is nested and only its content decides whether to draw again.
    () => {
      if (!data) return null;
      const { candidates, loose } = rankMatches(data, issueIdOf);
      return JSON.stringify({
        candidates: candidates.filter((each) => store.get("issues", each.issueId)),
        loose: loose.filter((each) => store.get("feedback", each.feedbackId)?.status === "new"),
      });
    },
    [data],
  );
  if (similar.error)
    return (
      <Part title="Same problem?">
        <LoadError what="similar issues" error={similar.error} retry={() => void similar.refetch()} />
      </Part>
    );
  if (ranked === null)
    return (
      <Part title="Same problem?">
        <Skeleton lines={2} className="py-2" />
      </Part>
    );
  const { candidates, loose } = JSON.parse(ranked) as {
    candidates: Candidate[];
    loose: { feedbackId: string; score: number }[];
  };
  const strong = candidates.filter((each) => each.score >= WEAK).slice(0, SHOWN);
  const weak = candidates.filter((each) => !strong.includes(each)).slice(0, 5);
  const shown = showWeak ? [...strong, ...weak] : strong;
  const alike = loose.filter((each) => each.score >= WEAK).slice(0, SHOWN);
  return (
    <>
      <Part title="Same problem?" note={shown.length > 0 ? "Issues that read like this report" : undefined}>
        {shown.length > 0 ? (
          <Rows label="Similar issues">
            {shown.map((each) => (
              <Match key={each.issueId} candidate={each} feedbackId={item.id} canLink={canLink} />
            ))}
          </Rows>
        ) : (
          <p className="text-sm text-muted">No issue in this project reads like this report.</p>
        )}
        {weak.length > 0 && !showWeak && (
          <button
            type="button"
            onClick={() => setShowWeak(true)}
            className="mt-2 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
          >
            Show {plural(weak.length, "weaker match", "weaker matches")}
          </button>
        )}
      </Part>
      {alike.length > 0 && (
        <Part title="Others who may mean the same" note="Not on an issue yet">
          <Rows label="Similar reports">
            {alike.map((each) => (
              <ReportRow key={each.feedbackId} id={each.feedbackId} />
            ))}
          </Rows>
        </Part>
      )}
    </>
  );
}

function Match({ candidate, feedbackId, canLink }: { candidate: Candidate; feedbackId: string; canLink: boolean }) {
  const issue = useRow("issues", candidate.issueId);
  if (!issue) return null;
  const why = [
    candidate.reports.length > 0 && plural(candidate.reports.length, "similar report"),
    candidate.reason?.replace(/^Shares: /, "Both mention "),
  ].filter(Boolean);
  return (
    <li className={cn(rowClass, "flex items-center gap-2.5 py-2")}>
      <StatusIcon status={issue.status} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 tabular-nums text-subtle">{issue.identifier}</span>
          <Link
            href={`/issues/${issue.identifier}`}
            data-cover=""
            data-obj={refKey({ type: "issue", id: issue.id })}
            className={cn("truncate", cover, candidate.score >= LIKELY && "font-medium")}
          >
            {issue.title}
          </Link>
        </span>
        <span className="block truncate text-xs text-subtle">
          {ISSUE_STATUS_LABEL[issue.status]}. {why.join(". ")}
        </span>
      </span>
      {canLink && (
        <Button
          className={above}
          aria-label={`Link to ${issue.identifier}`}
          onClick={() => linkFeedback([feedbackId], issue.id)}
        >
          Link
        </Button>
      )}
    </li>
  );
}

/** One report in the detail of something else: who, and what they said. */
export function ReportRow({ id }: { id: string }) {
  const item = useRow("feedback", id);
  return item ? <Reported item={item} /> : null;
}
function Reported({ item }: { item: Feedback }) {
  const { id } = item;
  const customer = useRow("customers", item.customerId);
  const { outcome } = useOutcome(item);
  return (
    <li className={cn(rowClass, "py-2")}>
      <Link
        href={`/feedback/${id}`}
        data-cover=""
        data-obj={refKey({ type: "feedback", id })}
        className={cn("block truncate", cover)}
      >
        {item.title}
      </Link>
      <span className="block truncate text-xs text-subtle">
        {customer ? [customer.name, customer.company].filter(Boolean).join(", ") : "Anonymous"}
        {customer && outcome === "fixed" && <span className="text-warn">, not told yet</span>}
        {customer && outcome === "told" && ", told"}
      </span>
    </li>
  );
}
