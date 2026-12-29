import {
  FEEDBACK_KIND_LABEL,
  type Feedback,
  type FeedbackKind,
  type FeedbackDetail as Full,
  ISSUE_STATUS_LABEL,
} from "@helix/contracts";
import { ChevronDown, ChevronUp, CirclePlus, Link2, MoreHorizontal } from "lucide-react";
import { useId, useState } from "react";
import { linkFeedback } from "@/actions/other.ts";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { projectOptions } from "@/commands/core.tsx";
import type { CommandOption } from "@/commands/registry.ts";
import { Timeline } from "@/components/activity.tsx";
import { EnvironmentFacts, Evidence, evidenceSummary } from "@/components/evidence.tsx";
import {
  Avatar,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  LoadError,
  ProjectMark,
  Skeleton,
  Time,
} from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { dateTime, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { customerOptions } from "./customer-options.tsx";
import {
  convertFeedback,
  dismissFeedback,
  feedbackRef,
  foldAll,
  putBack,
  reasonOptions,
  setCustomer,
  setKind,
  setProject,
  unfold,
  unlinkFeedback,
  useUnfolded,
} from "./feedback-actions.ts";
import { linkOptions, Matches, ReportRow } from "./feedback-matches.tsx";
import {
  above,
  cover,
  KindIcon,
  OutcomeText,
  Part,
  Property,
  Rows,
  rowClass,
  Side,
  useOutcome,
  yearly,
} from "./feedback-parts.tsx";
import { TellCustomers } from "./feedback-tell.tsx";

/** Where the open report is in the list beside it. Only the Feedback page has one, and its keys. */
export interface Place {
  position: number;
  total: number;
  go: (step: 1 | -1) => void;
}

export function FeedbackDetail({ id }: { id: string }) {
  return <Report key={id} id={id} />;
}

export function Report({ id, place }: { id: string; place?: Place }) {
  const item = useRow("feedback", id);
  // Reports that are not held in memory still have an address that somebody may have kept.
  const { data, error, isPending } = useApi("feedback.get", { params: { id } });
  const row = item ?? data;
  if (row) return <Body item={row} detail={data} error={error} {...(place ? { place } : {})} />;
  if (isPending) return <Skeleton lines={7} className="p-6" />;
  return (
    <EmptyState
      title="This report does not exist"
      action={
        <Button asChild>
          <Link href="/feedback">Show new feedback</Link>
        </Button>
      }
    >
      {error?.message ?? "It was deleted, or the address is wrong."}
    </EmptyState>
  );
}

function Body({
  item,
  detail,
  error,
  place,
}: {
  item: Feedback;
  detail: Full | undefined;
  error: Error | null;
  place?: Place;
}) {
  const canWrite = useCan("feedback.write");
  const context = useApi("feedback.context", { params: { id: item.id } });
  const { outcome } = useOutcome(item);
  const part = useUnfolded((state) => (state.id === item.id ? state.part : null));
  const recordings = context.data?.recording ? [context.data.recording] : [];
  const diagnostics = context.data?.diagnostics ?? [];
  const files = detail?.attachments ?? [];
  const expects = item.recordingId !== null || item.attachmentCount > 0 || item.errorCount > 0;
  const hasEvidence = files.length + recordings.length + diagnostics.length > 0;
  return (
    <div className="@container/detail flex min-h-full flex-col">
      <Actions item={item} canWrite={canWrite} isFixed={outcome === "fixed"} place={place} />
      <div className="mx-auto grid w-full max-w-[1176px] flex-1 grid-cols-1 content-start @3xl/detail:grid-cols-[minmax(0,1fr)_var(--hx-side)] @3xl/detail:grid-rows-[auto_1fr] @3xl/detail:content-stretch">
        <div className="flex min-w-0 flex-col gap-6 px-5 pt-5 @3xl/detail:px-8">
          <Message item={item} body={detail?.body} error={error} />
          {part === "create" && item.status !== "linked" && <CreateIssue item={item} />}
          {item.status === "linked" ? (
            <LinkedIssue item={item} canWrite={canWrite} isTelling={part === "tell"} />
          ) : (
            item.status === "new" && <Matches item={item} canLink={canWrite} />
          )}
          {(hasEvidence || (expects && !context.isSuccess)) && (
            <Part title="What was captured" note={evidenceSummary(files, recordings, diagnostics)}>
              {context.error ? (
                <LoadError what="what was captured" error={context.error} retry={() => void context.refetch()} />
              ) : hasEvidence ? (
                <Evidence attachments={files} recordings={recordings} diagnostics={diagnostics} />
              ) : (
                <Skeleton lines={3} />
              )}
            </Part>
          )}
        </div>
        <aside
          aria-label="About this report"
          className="mx-5 mt-6 border-t border-line pt-4 @3xl/detail:col-start-2 @3xl/detail:row-span-2 @3xl/detail:row-start-1 @3xl/detail:m-0 @3xl/detail:border-t-0 @3xl/detail:border-l @3xl/detail:px-4 @3xl/detail:pt-5 @3xl/detail:pb-16"
        >
          <Properties item={item} canWrite={canWrite} />
          <Person item={item} />
          <CustomFields item={item} fields={detail?.customFields} />
          {detail?.environmentInfo && Object.values(detail.environmentInfo).some(Boolean) && (
            <Side title="Where it happened">
              <EnvironmentFacts info={detail.environmentInfo} />
            </Side>
          )}
        </aside>
        <div className="min-w-0 px-5 pt-7 pb-20 @3xl/detail:px-8">
          <Timeline subject={{ type: "feedback", id: item.id }} />
        </div>
      </div>
    </div>
  );
}

/* ── What to do with it ── */

function Actions({
  item,
  canWrite,
  isFixed,
  place,
}: {
  item: Feedback;
  canWrite: boolean;
  isFixed: boolean;
  place: Place | undefined;
}) {
  const canCreate = useCan("issues.write");
  // The form that is open has its own button.
  const part = useUnfolded((state) => (state.id === item.id ? state.part : null));
  // Beside another page the keys belong to that page, so none are promised.
  const key = (keys: string) => (place ? { "data-shortcut": keys } : {});
  return (
    <div className="sticky top-0 z-10 flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-canvas px-4 py-1.5">
      {item.status === "new" && canCreate && part !== "create" && (
        <Button
          variant="primary"
          data-tip="Create issue from this report"
          {...key("c")}
          onClick={() => unfold(item.id, "create")}
        >
          <CirclePlus /> Create issue
        </Button>
      )}
      {item.status === "new" && canWrite && (
        <>
          <Picker
            label="Link to an existing issue"
            shortcut={place ? "l" : undefined}
            width={400}
            placeholder="Find an issue"
            options={() => linkOptions([item.id], (issueId) => linkFeedback([item.id], issueId))}
            className={controlClass}
          >
            <Link2 className="size-3.5" /> Link
          </Picker>
          <span className="flex">
            <Button
              data-tip="Dismiss"
              {...key("backspace")}
              className="rounded-r-none"
              onClick={() => dismissFeedback([item.id])}
            >
              Dismiss
            </Button>
            <Picker
              label="Dismiss with reason"
              shortcut={place ? "shift+backspace" : undefined}
              placeholder="Why, or choose below"
              options={() => reasonOptions([item.id])}
              create={{ label: (text) => `Dismiss: ${text}`, run: (text) => dismissFeedback([item.id], text) }}
              className={cn(controlClass, "rounded-l-none border-l border-line px-1 pointer-coarse:px-3")}
            >
              <ChevronDown className="size-3.5" />
            </Picker>
          </span>
        </>
      )}
      {item.status === "linked" && canWrite && (
        <>
          {item.customerId && part !== "tell" && (
            <Button
              variant={isFixed ? "primary" : "secondary"}
              data-tip="Write to the people who reported this"
              {...key("t")}
              onClick={() => unfold(item.id, "tell")}
            >
              {isFixed ? "Tell the customer" : "Send an update"}
            </Button>
          )}
          <Picker
            label="Move to another issue"
            shortcut={place ? "l" : undefined}
            width={400}
            placeholder="Find an issue"
            options={() => linkOptions([item.id], (issueId) => linkFeedback([item.id], issueId))}
            className={controlClass}
          >
            Move
          </Picker>
          <Button data-tip="Take this report off the issue" {...key("u")} onClick={() => unlinkFeedback([item.id])}>
            Unlink
          </Button>
        </>
      )}
      {item.status === "dismissed" && (
        <>
          <span className="text-sm text-muted">Dismissed</span>
          {canWrite && (
            <Button data-tip="Back to the new reports" {...key("u")} onClick={() => putBack([item.id])}>
              Put back
            </Button>
          )}
        </>
      )}
      {!canWrite && <OutcomeText item={item} />}
      <span className="ml-auto flex items-center gap-0.5">
        <IconButton
          label="More actions"
          onClick={(event) => openContextMenu(feedbackRef(item.id), event.currentTarget)}
        >
          <MoreHorizontal />
        </IconButton>
        {place && place.position > 0 && (
          <>
            <span className="px-1 text-xs tabular-nums text-subtle">
              {place.position} of {place.total}
            </span>
            <IconButton
              label="Previous report"
              shortcut="k"
              disabled={place.position === 1}
              onClick={() => place.go(-1)}
            >
              <ChevronUp />
            </IconButton>
            <IconButton
              label="Next report"
              shortcut="j"
              disabled={place.position === place.total}
              onClick={() => place.go(1)}
            >
              <ChevronDown />
            </IconButton>
          </>
        )}
      </span>
    </div>
  );
}
const controlClass = "h-(--hx-control) bg-raised px-2.5 text-xs font-medium shadow-control";

/** Creates the issue where the report is, with the title already filled in. Enter is enough. */
function CreateIssue({ item }: { item: Feedback }) {
  const field = useId();
  const [title, setTitle] = useState(item.title);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const similar = useApi("feedback.similar", { params: { id: item.id } });
  const alike = useDerived(
    ["feedback"],
    () =>
      (similar.data?.feedback ?? [])
        .filter((each) => each.score >= 0.3 && store.get("feedback", each.feedbackId)?.status === "new")
        .map((each) => each.feedbackId),
    [similar.data],
  );
  const also = alike.filter((id) => !left.has(id));
  const submit = () => {
    const text = title.trim();
    if (!text) return;
    convertFeedback(item.id, { ...(text === item.title ? {} : { title: text }), also });
    foldAll();
  };
  return (
    <form
      className="rounded-[10px] bg-raised p-3 shadow-control"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={field} className="mb-1.5 block text-xs font-medium">
        Title of the issue
      </label>
      <Input
        id={field}
        autoFocus
        maxLength={300}
        value={title}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          foldAll();
        }}
      />
      {alike.length > 0 && (
        <fieldset className="mt-3">
          <legend className="mb-1 text-xs text-muted">Put these reports on it as well</legend>
          {alike.map((id) => (
            <AlsoRow
              key={id}
              id={id}
              checked={!left.has(id)}
              onToggle={() => {
                const next = new Set(left);
                if (!next.delete(id)) next.add(id);
                setLeft(next);
              }}
            />
          ))}
        </fieldset>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Button type="submit" variant="primary" disabled={!title.trim()}>
          Create issue
        </Button>
        <Button variant="ghost" onClick={foldAll}>
          Cancel
        </Button>
        <span className="text-xs text-subtle">
          It starts in triage, with the whole message, where it happened and what was captured.
        </span>
      </div>
    </form>
  );
}
function AlsoRow({ id, checked, onToggle }: { id: string; checked: boolean; onToggle: () => void }) {
  const item = useRow("feedback", id);
  const customer = useRow("customers", item?.customerId);
  if (!item) return null;
  return (
    <div className="flex min-h-7 items-center gap-2 text-sm">
      <Checkbox checked={checked} label={`Include "${item.title}"`} onChange={onToggle} />
      <span className="truncate">{item.title}</span>
      <span className="shrink-0 text-xs text-subtle">{customer?.name ?? "Anonymous"}</span>
    </div>
  );
}

/* ── What they said ── */

const SOURCE_LABEL: Record<Feedback["source"], string> = {
  widget: "Feedback widget",
  email: "Email",
  api: "API",
  webhook: "Webhook",
  manual: "Recorded by hand",
};

function Message({ item, body, error }: { item: Feedback; body: string | undefined; error: Error | null }) {
  const customer = useRow("customers", item.customerId);
  return (
    <article>
      <header className="mb-3 flex min-w-0 items-center gap-2.5">
        <Avatar user={customer && { name: customer.name, hue: hueOf(customer.id) }} size={28} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            {customer ? (
              <ObjectLink
                target={{ type: "customer", id: customer.id }}
                mark={false}
                className="shrink-0 font-semibold"
              >
                {customer.name}
              </ObjectLink>
            ) : (
              <span className="font-semibold">{item.customerId ? "Customer" : "Anonymous"}</span>
            )}
            {customer?.company && <span className="truncate text-muted">{customer.company}</span>}
          </span>
          <span className="block truncate text-xs text-subtle">
            {[customer?.plan, customer?.value != null && yearly(customer.value), customer?.email]
              .filter(Boolean)
              .join(", ") || (item.customerId ? "Nothing else is known about them" : "Nobody knows who sent this")}
          </span>
        </span>
        <Time iso={item.createdAt} className="shrink-0 self-start pt-0.5 text-xs text-subtle" />
      </header>
      {/* Written by strangers: shown as the characters they typed, never as Markdown or HTML. */}
      <p className="max-w-[72ch] whitespace-pre-wrap text-base leading-relaxed [overflow-wrap:anywhere]">
        {body ?? item.excerpt}
      </p>
      {error && !body && (
        <p role="alert" className="mt-2 text-xs text-bad">
          This may only be the beginning of the message. {error.message}
        </p>
      )}
    </article>
  );
}
/** Customers have no colour of their own. Derived from the id, so a person looks the same everywhere. */
export const hueOf = (id: string) => [...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 360, 7);

/* ── The issue it is on, and closing the loop ── */

function LinkedIssue({ item, canWrite, isTelling }: { item: Feedback; canWrite: boolean; isTelling: boolean }) {
  const linked = useRow("issues", item.issueId);
  const { outcome, issue } = useOutcome(item);
  const others = useDerived(
    ["feedback"],
    () =>
      store
        .by("feedback", "issueId", item.issueId)
        .filter((each) => each.id !== item.id)
        .map((each) => each.id),
    [item.issueId, item.id],
  );
  const [all, setAll] = useState(false);
  const customer = useRow("customers", item.customerId);
  if (!linked)
    return (
      <Part title="Issue">
        <p className="text-sm text-muted">
          {item.issueId
            ? "This report is on an issue that is no longer in memory, because it was closed long ago."
            : "The issue is being created."}
        </p>
      </Part>
    );
  const name = customer?.name ?? "the customer";
  return (
    <>
      <Part title="Issue">
        <div className="overflow-hidden rounded-[10px] bg-raised shadow-control">
          <div className={cn(rowClass, "py-2.5")}>
            <span className="flex min-w-0 items-center gap-2">
              <StatusIcon status={linked.status} />
              <span className="shrink-0 tabular-nums text-subtle">{linked.identifier}</span>
              <Link
                href={`/issues/${linked.identifier}`}
                data-cover=""
                data-obj={refKey({ type: "issue", id: linked.id })}
                className={cn("truncate font-medium", cover)}
              >
                {linked.title}
              </Link>
              <span className="ml-auto shrink-0 text-xs text-muted">{ISSUE_STATUS_LABEL[linked.status]}</span>
            </span>
            {issue && issue.id !== linked.id && (
              <span
                className={cn(above, "mt-1 flex w-fit max-w-full items-center gap-1.5 pl-[22px] text-xs text-muted")}
              >
                <span className="shrink-0">Duplicate of</span>
                <ObjectLink target={{ type: "issue", id: issue.id }} />
              </span>
            )}
          </div>
          {isTelling && canWrite ? (
            <TellCustomers item={item} issue={issue} onDone={foldAll} />
          ) : (
            <p className="px-3 py-2.5 text-xs text-muted">
              {!item.customerId
                ? "Nobody knows who sent this, so nobody can be told."
                : outcome === "fixed"
                  ? `Fixed${issue?.resolvedAt ? ` on ${dateTime(issue.resolvedAt)}` : ""}. ${name} has not been told.`
                  : outcome === "told"
                    ? `Fixed, and ${name} was told${item.notifiedAt ? ` on ${dateTime(item.notifiedAt)}` : ""}.`
                    : outcome === "declined"
                      ? `Closed without a fix. ${item.notifiedAt ? `${name} was last written to on ${dateTime(item.notifiedAt)}.` : `${name} has not heard back.`}`
                      : `${name} is waiting.${item.notifiedAt ? ` Last written to on ${dateTime(item.notifiedAt)}.` : " HELIX shows here when it is fixed, so you can tell them."}`}
            </p>
          )}
        </div>
      </Part>
      {others.length > 0 && (
        <Part title="Others who said the same" note={plural(others.length, "report")}>
          <Rows label="Other reports on this issue">
            {others.slice(0, all ? undefined : 4).map((id) => (
              <ReportRow key={id} id={id} />
            ))}
          </Rows>
          {others.length > 4 && !all && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="mt-2 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
            >
              Show {others.length - 4} more
            </button>
          )}
        </Part>
      )}
    </>
  );
}

/* ── Facts ── */

const KINDS: readonly FeedbackKind[] = ["bug", "feature", "general"];
export const kindOptions = (ids: readonly string[]): CommandOption[] =>
  KINDS.map((kind) => ({
    id: kind,
    title: FEEDBACK_KIND_LABEL[kind],
    icon: () => <KindIcon kind={kind} />,
    selected: ids.every((id) => store.get("feedback", id)?.kind === kind),
    run: () => setKind(ids, kind),
  }));

function Properties({ item, canWrite }: { item: Feedback; canWrite: boolean }) {
  const project = useRow("projects", item.projectId);
  const application = useRow("applications", item.applicationId);
  const customer = useRow("customers", item.customerId);
  return (
    <dl>
      <Property
        label="From"
        placeholder="Find a customer"
        options={
          canWrite
            ? () => customerOptions((id) => setCustomer([item.id], id), item.customerId, "Nobody known")
            : undefined
        }
      >
        <span className={cn("truncate", !customer && "text-subtle")}>{customer?.name ?? "Nobody known"}</span>
      </Property>
      <Property label="Kind" options={canWrite ? () => kindOptions([item.id]) : undefined}>
        <KindIcon kind={item.kind} />
        {FEEDBACK_KIND_LABEL[item.kind]}
      </Property>
      <Property
        label="Project"
        options={canWrite ? () => projectOptions((id) => setProject([item.id], id), item.projectId) : undefined}
      >
        <ProjectMark project={project} />
        <span className="truncate">{project?.name ?? "Not available"}</span>
      </Property>
      <Property label="Came by">
        <span className="truncate">
          {SOURCE_LABEL[item.source]}
          {application && application.name !== project?.name ? `, ${application.name}` : ""}
        </span>
      </Property>
      <Property label="Received">
        <span className="truncate tabular-nums">{dateTime(item.createdAt)}</span>
      </Property>
    </dl>
  );
}

/** What else this person told the team. */
function Person({ item }: { item: Feedback }) {
  const customer = useRow("customers", item.customerId);
  const others = useDerived(
    ["feedback"],
    () =>
      store
        .by("feedback", "customerId", item.customerId)
        .filter((each) => each.id !== item.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [item.customerId, item.id],
  );
  if (!customer) return null;
  return (
    <Side title={others.length > 0 ? "They also wrote" : "From this person"}>
      {others.length === 0 ? (
        <p className="text-sm text-muted">This is the first report from {customer.name}.</p>
      ) : (
        <ul className="-mx-1.5">
          {others.slice(0, 4).map((each) => (
            <li key={each.id} className="relative rounded-md px-1.5 py-1 transition-colors hover:bg-hover">
              <Link
                href={`/feedback/${each.id}`}
                data-obj={refKey(feedbackRef(each.id))}
                className={cn("block truncate text-sm", cover)}
              >
                {each.title}
              </Link>
              <OutcomeText item={each} className="max-w-full" />
            </li>
          ))}
        </ul>
      )}
      {others.length > 4 && (
        <Link
          href={`/customers/${customer.id}`}
          className="mt-1 inline-block text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink"
        >
          All {plural(others.length + 1, "report")}
        </Link>
      )}
    </Side>
  );
}

/** Extra questions of the widget, with the labels the team gave them. */
function CustomFields({ item, fields }: { item: Feedback; fields: Full["customFields"] | undefined }) {
  const application = useRow("applications", item.applicationId);
  const entries = Object.entries(fields ?? {});
  if (entries.length === 0) return null;
  const labels = new Map(application?.widget.customFields.map((field) => [field.key, field.label]));
  return (
    <Side title="Their answers">
      <dl className="flex flex-col gap-2 text-sm">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt className="text-xs text-subtle">{labels.get(key) ?? key}</dt>
            <dd className="[overflow-wrap:anywhere]">{value === true ? "Yes" : value === false ? "No" : value}</dd>
          </div>
        ))}
      </dl>
    </Side>
  );
}
