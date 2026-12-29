import { FEEDBACK_KIND_LABEL, type Feedback, type FeedbackKind, type Issue } from "@helix/contracts";
import type { ReactNode } from "react";
import type { CommandOption } from "@/commands/registry.ts";
import { FeedbackKindIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { money } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { decidingIssue, type Outcome, outcomeOf } from "./feedback-state.ts";

/* The frame both detail pages share. The container is called "detail": it is a page, half of one, or the side panel. */

export function Part({
  title,
  note,
  action,
  className,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className}>
      <header className="mb-2 flex min-h-6 items-center gap-2">
        <h3 className="shrink-0 text-sm font-semibold">{title}</h3>
        {note && <span className="min-w-0 truncate text-xs text-subtle">{note}</span>}
        {action && <span className="ml-auto flex shrink-0 items-center gap-1">{action}</span>}
      </header>
      {children}
    </section>
  );
}
export const Side = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-5 border-t border-line pt-4">
    <h3 className="mb-1.5 text-xs font-medium text-subtle">{title}</h3>
    {children}
  </section>
);
export const Rows = ({ children, label }: { children: ReactNode; label?: string }) => (
  <ul aria-label={label} className="overflow-hidden rounded-[10px] bg-raised shadow-control">
    {children}
  </ul>
);
export const rowClass =
  "relative border-b border-line px-3 text-sm transition-colors last:border-0 hover:bg-hover has-[[data-cover]:focus-visible]:bg-hover";
/** Makes a link cover its row. Controls in the row need `above`. */
export const cover = "after:absolute after:inset-0";
export const above = "relative z-[1]";

/** One fact with its name. With `options` it can be changed in place. */
export function Property({
  label,
  options,
  placeholder,
  shortcut,
  children,
}: {
  label: string;
  options?: (() => CommandOption[]) | undefined;
  placeholder?: string;
  shortcut?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-sm">
      <dt className="w-20 shrink-0 text-xs text-subtle">{label}</dt>
      <dd className="min-w-0 flex-1">
        {options ? (
          <Picker
            label={`Change ${label.toLowerCase()}`}
            shortcut={shortcut}
            options={options}
            width={260}
            className="-ml-1.5 h-auto min-h-7 w-[calc(100%+6px)] px-1.5 text-left"
            {...(placeholder ? { placeholder } : {})}
          >
            {children}
          </Picker>
        ) : (
          <span className="flex min-h-7 min-w-0 items-center gap-1.5">{children}</span>
        )}
      </dd>
    </div>
  );
}

export const KindIcon = ({ kind }: { kind: FeedbackKind }) => (
  <span
    role="img"
    aria-label={FEEDBACK_KIND_LABEL[kind]}
    data-tip={FEEDBACK_KIND_LABEL[kind]}
    className="inline-flex shrink-0"
  >
    <FeedbackKindIcon kind={kind} />
  </span>
);

export const yearly = (value: number) => `${money(value)} a year`;

/** The issue that decides what became of a report, following duplicates, and the outcome itself. */
export function useOutcome(item: Feedback): { outcome: Outcome; issue: Issue | undefined } {
  const issue = useDerived(
    ["issues"],
    () => decidingIssue(store.get("issues", item.issueId), (id) => store.get("issues", id)),
    [item.issueId],
  );
  return { outcome: outcomeOf(item, issue), issue };
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  new: "New",
  waiting: "Waiting for",
  fixed: "Fixed in",
  told: "Fixed in",
  declined: "Closed with",
  dismissed: "Dismissed",
};
/** "Fixed in SHOP-12, not told yet". The same words wherever a report shows what became of it. */
export function OutcomeText({ item, className }: { item: Feedback; className?: string }) {
  const { outcome, issue } = useOutcome(item);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 text-xs text-muted", className)}>
      <span className="shrink-0">{OUTCOME_LABEL[outcome]}</span>
      {issue && outcome !== "new" && outcome !== "dismissed" && (
        <span className={cn(above, "inline-flex shrink-0 items-center gap-1")}>
          <StatusIcon status={issue.status} />
          <ObjectLink target={{ type: "issue", id: issue.id }} mark={false} className="tabular-nums">
            {issue.identifier}
          </ObjectLink>
          {outcome === "fixed" && item.customerId && <span className="-ml-1">,</span>}
        </span>
      )}
      {!issue && outcome === "waiting" && <span>an issue</span>}
      {outcome === "fixed" && item.customerId && <span className="truncate text-warn">not told yet</span>}
      {outcome === "told" && <span className="truncate">and told</span>}
    </span>
  );
}
