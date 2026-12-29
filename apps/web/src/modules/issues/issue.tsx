import {
  type Execution,
  ISSUE_STATUS_LABEL,
  ISSUE_TYPES,
  type Issue,
  isActiveExecution,
  isOpenStatus,
  type ObjectRef,
  PRIORITY_LABEL,
  SEVERITY_LABEL,
} from "@helix/contracts";
import { endOfDueDay } from "@helix/search";
import { ChevronDown, ChevronUp, MoreHorizontal, Plus, Star } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { updateIssue, updateIssues } from "@/actions/issues.ts";
import { openCreateIssue, openResolve } from "@/app/dialogs.ts";
import { openContextMenu } from "@/commands/context-menu.tsx";
import {
  assigneeOptions,
  issueOptions,
  labelOptions,
  priorityOptions,
  projectOptions,
  severityOptions,
  statusOptions,
} from "@/commands/core.tsx";
import { type Command, type CommandOption, useCommands } from "@/commands/registry.ts";
import { Timeline } from "@/components/activity.tsx";
import { CLOSED_REASON_LABEL } from "@/components/activity-text.tsx";
import { EnvironmentFacts, Evidence, evidenceSummary } from "@/components/evidence.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Relations, useRelations } from "@/components/relations.tsx";
import { EditableText } from "@/components/rich-text.tsx";
import {
  Avatar,
  Button,
  EmptyState,
  IconButton,
  LabelChip,
  LoadError,
  ProjectMark,
  Skeleton,
  Time,
} from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import {
  ExecutionState,
  FeedbackKindIcon,
  IssueTypeIcon,
  PriorityIcon,
  PullRequestIcon,
  SeverityIcon,
  StatusIcon,
} from "@/components/ui/icons.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { Strand } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRelated, useRow } from "@/data/hooks.ts";
import { findIssue, refKey } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { compactNumber, dateTime, plural, shortDate } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import { provenLine, whyItEnded } from "@/preview/cards.tsx";
import { confirmedRun, MarkResolved } from "./mark-resolved.tsx";
import { neighbour, placeInTrail } from "./trail.ts";

export function IssuePage({ params }: { params: Record<string, string> }) {
  const issue = useDerived(["issues"], () => findIssue(params.key), [params.key]);
  return issue ? <Found issue={issue} /> : <NotInMemory id={params.key ?? ""} />;
}

/** Old closed issues are not kept in memory. Ask the server before saying it does not exist. */
function NotInMemory({ id }: { id: string }) {
  const { isPending, data, error } = useApi("issues.get", { params: { id } }, { enabled: id !== "" });
  if (data) return <Found issue={data} />;
  return (
    <Page title={id}>
      {isPending ? (
        <Skeleton lines={8} className="mx-auto max-w-3xl p-8" />
      ) : (
        <EmptyState
          title="This issue does not exist"
          action={
            <Button asChild>
              <Link href="/issues">Show open issues</Link>
            </Button>
          }
        >
          {error?.message ?? "It was deleted, or the address is wrong."}
        </EmptyState>
      )}
    </Page>
  );
}

function Found({ issue }: { issue: Issue }) {
  const target: ObjectRef = { type: "issue", id: issue.id };
  const project = useRow("projects", issue.projectId);
  const starred = isFavorite(usePreference("favorites"), target);
  const active = useDerived(
    ["executions"],
    () => store.by("executions", "issueId", issue.id).find((run) => isActiveExecution(run.state)),
    [issue.id],
  );
  const canDispatch = useCan("executions.dispatch");
  const place = placeInTrail(issue.id);
  const commands = useMemo((): Command[] => {
    const go = (step: 1 | -1) => () => {
      const next = store.get("issues", neighbour(issue.id, step));
      // Replaces the entry, so going back returns to the list and not through every issue on the way.
      if (next) navigate(`/issues/${next.identifier}`, { replace: true });
    };
    return [
      {
        id: "issue.next",
        title: "Next issue",
        group: "Go to",
        shortcut: "j",
        when: () => Boolean(neighbour(issue.id, 1)),
        run: go(1),
      },
      {
        id: "issue.previous",
        title: "Previous issue",
        group: "Go to",
        shortcut: "k",
        when: () => Boolean(neighbour(issue.id, -1)),
        run: go(-1),
      },
    ];
  }, [issue.id]);
  useCommands(commands);
  return (
    <Page
      target={target}
      documentTitle={`${issue.identifier} ${issue.title}`}
      label={`${issue.identifier} ${issue.title}`}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          {project && (
            <Link
              href={`/projects/${project.key}`}
              data-obj={refKey({ type: "project", id: project.id })}
              className="hidden min-w-0 items-center gap-1.5 text-muted hover:text-ink @lg/dashboard-shell:flex"
            >
              <ProjectMark project={project} />
              <span className="truncate">{project.name}</span>
            </Link>
          )}
          <span className="hidden text-faint @lg/dashboard-shell:inline">/</span>
          <span className="font-semibold tabular-nums">{issue.identifier}</span>
        </span>
      }
      status={
        place && (
          <span className="flex items-center gap-0.5">
            <TitleNote>
              {place.position} of {place.total}
            </TitleNote>
            <IconButton
              label="Previous issue"
              shortcut="k"
              className="size-6"
              disabled={place.position === 1}
              onClick={() => commands[1]?.run?.({ targets: [], path: "" })}
            >
              <ChevronUp />
            </IconButton>
            <IconButton
              label="Next issue"
              shortcut="j"
              className="size-6"
              disabled={place.position === place.total}
              onClick={() => commands[0]?.run?.({ targets: [], path: "" })}
            >
              <ChevronDown />
            </IconButton>
          </span>
        )
      }
      headerActions={
        <>
          <IconButton
            label={starred ? "Remove from favorites" : "Add to favorites"}
            shortcut="shift+f"
            onClick={() => toggleFavorite(target)}
          >
            <Star className={cn(starred && "fill-current")} />
          </IconButton>
          <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
            <MoreHorizontal />
          </IconButton>
          {active ? (
            <Button asChild>
              <Link href={`/executions/${active.id}`}>Watch the agent</Link>
            </Button>
          ) : (
            canDispatch &&
            isOpenStatus(issue.status) && (
              <Button variant="agent" onClick={() => openResolve(issue.id)}>
                Resolve now
              </Button>
            )
          )}
        </>
      }
    >
      <Body key={issue.id} issue={issue} />
    </Page>
  );
}

export function IssueDetail({ id }: { id: string }) {
  const issue = useRow("issues", id);
  if (!issue) return <EmptyState title="This issue is not available" />;
  return <Body issue={issue} />;
}

/** The same content as a page and beside one; there is only a second column when there is room for it. */
function Body({ issue }: { issue: Issue }) {
  const target = { type: "issue", id: issue.id } as const;
  const canEdit = useCan("issues.write");
  const detail = useApi("issues.get", { params: { id: issue.id } });
  const context = useApi("issues.context", { params: { id: issue.id } });
  const description = detail.data?.description ?? issue.excerpt;
  /** The beginning of the description was clicked before the rest had arrived. */
  const [wantsToEdit, setWantsToEdit] = useState(false);
  const captured = context.data && {
    ...context.data,
    // Files in the description and in comments are shown where they were put.
    attachments: context.data.attachments.filter(
      ({ id, subjectType }) => subjectType !== "comment" && !description.includes(id),
    ),
  };
  const info = detail.data?.environmentInfo;
  return (
    <div className="@container/issue flex min-h-full flex-col">
      <div className="mx-auto grid w-full max-w-[1176px] flex-1 grid-cols-1 content-start @3xl/issue:grid-cols-[minmax(0,1fr)_var(--hx-side)] @3xl/issue:grid-rows-[auto_1fr] @3xl/issue:content-stretch">
        <div className="min-w-0 px-5 pt-6 @3xl/issue:px-8">
          {issue.parentId && <ParentLine id={issue.parentId} />}
          <InlineText
            value={issue.title}
            label="Title"
            disabled={!canEdit}
            className="text-xl font-semibold leading-snug tracking-[-0.01em]"
            onSave={(title) => updateIssue(issue.id, { title })}
          />
          {issue.duplicateOfId && (
            <p className="mt-2 flex items-center gap-1.5 text-sm text-muted">
              Closed as a duplicate of <ObjectLink target={{ type: "issue", id: issue.duplicateOfId }} />
            </p>
          )}
        </div>
        <aside
          aria-label="Properties"
          className="px-5 pt-3 @3xl/issue:col-start-2 @3xl/issue:row-span-2 @3xl/issue:row-start-1 @3xl/issue:border-l @3xl/issue:border-line @3xl/issue:px-4 @3xl/issue:pt-6 @3xl/issue:pb-16"
        >
          <Properties issue={issue} canEdit={canEdit} />
          <SideRelations issue={issue} />
          {info && (
            <Side title="Where it happened">
              <EnvironmentFacts info={info} />
            </Side>
          )}
        </aside>
        <div className="flex min-w-0 flex-col gap-7 px-5 pt-4 pb-16 @3xl/issue:px-8 @3xl/issue:pt-3">
          <div>
            <EditableText
              key={detail.isSuccess ? "full" : "excerpt"}
              value={description}
              label="Description"
              placeholder="Add a description"
              subject={target}
              canEdit={canEdit && detail.isSuccess}
              startOpen={wantsToEdit}
              onEarlyClick={canEdit ? () => setWantsToEdit(true) : undefined}
              onSave={(next, basedOn) => updateIssue(issue.id, { description: next, basedOn })}
            />
            {detail.error && (
              <LoadError what="the full description" error={detail.error} retry={() => void detail.refetch()} />
            )}
          </div>
          <RelationsBelow issue={issue} />
          {captured && captured.attachments.length + captured.recordings.length + captured.diagnostics.length > 0 && (
            <Part
              title="What was captured"
              note={evidenceSummary(captured.attachments, captured.recordings, captured.diagnostics)}
            >
              <Evidence
                attachments={captured.attachments}
                recordings={captured.recordings}
                diagnostics={captured.diagnostics}
              />
            </Part>
          )}
          {info && (
            <Below>
              <Part title="Where it happened">
                <EnvironmentFacts info={info} />
              </Part>
            </Below>
          )}
          <Runs issue={issue} />
          <SubIssues issue={issue} canEdit={canEdit} />
          <Reports issue={issue} />
          <Timeline subject={target} />
        </div>
      </div>
    </div>
  );
}

function ParentLine({ id }: { id: string }) {
  return (
    <p className="mb-1.5 flex items-center gap-1.5 text-xs text-muted">
      Part of <ObjectLink target={{ type: "issue", id }} />
    </p>
  );
}

export function Part({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <header className="mb-2 flex h-6 items-center gap-2">
        <h2 className="max-w-full shrink-0 truncate text-sm font-semibold">{title}</h2>
        {note && <span className="truncate text-xs text-subtle">{note}</span>}
        {action && <span className="ml-auto flex items-center gap-1">{action}</span>}
      </header>
      {children}
    </section>
  );
}
/** Part of the side column. Where there is no room for one, the same facts are `Below`, in the text. */
const Side = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-5 hidden border-t border-line pt-4 @3xl/issue:block">
    <h2 className="mb-2 text-xs font-medium text-subtle">{title}</h2>
    {children}
  </section>
);

const Below = ({ children }: { children: ReactNode }) => <div className="@3xl/issue:hidden">{children}</div>;

/* ── Agent runs ── */

function Runs({ issue }: { issue: Issue }) {
  const runs = useDerived(
    ["executions"],
    () => [...store.by("executions", "issueId", issue.id)].sort((a, b) => b.number - a.number),
    [issue.id],
  );
  const pulls = useRelated("pullRequests", "issueId", issue.id);
  const canDispatch = useCan("executions.dispatch");
  if (runs.length === 0 && pulls.length === 0) {
    if (!canDispatch || !isOpenStatus(issue.status)) return null;
    return (
      <Part title="Agent runs">
        <p className="text-sm text-muted">
          No agent has worked on this.{" "}
          <button
            type="button"
            onClick={() => openResolve(issue.id)}
            className="font-medium text-ink underline decoration-line-strong underline-offset-3 hover:decoration-ink"
          >
            Choose one to look into it
          </button>
          .
        </p>
      </Part>
    );
  }
  const confirmed = isOpenStatus(issue.status) ? confirmedRun(runs, issue.reopenedCount) : undefined;
  return (
    <Part title="Agent runs" note={runs.length > 1 ? plural(runs.length, "run") : undefined}>
      {confirmed && (
        <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <p>Someone confirmed that the problem is gone with run {confirmed.number}.</p>
          <MarkResolved issueId={issue.id} />
        </div>
      )}
      <ul className="overflow-hidden rounded-[10px] shadow-control">
        {runs.map((run) => (
          <RunLine key={run.id} run={run} />
        ))}
        {pulls
          .filter((pr) => !runs.some((run) => run.pullRequestId === pr.id))
          .map((pr) => (
            <li key={pr.id} className="border-b border-line bg-raised px-3 py-2.5 text-sm last:border-0">
              <ObjectLink target={{ type: "pull_request", id: pr.id }} />
            </li>
          ))}
      </ul>
    </Part>
  );
}
function RunLine({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const pr = useRow("pullRequests", run.pullRequestId);
  const running = isActiveExecution(run.state);
  return (
    <li className="relative border-b border-line bg-raised px-3 py-2.5 text-sm transition-colors last:border-0 hover:bg-hover">
      <div className="flex items-center gap-2">
        {agent && <AgentMark kind={agent.kind} />}
        <Link
          href={`/executions/${run.id}`}
          data-obj={refKey({ type: "execution", id: run.id })}
          className="min-w-0 truncate font-medium after:absolute after:inset-0"
        >
          Run {run.number} by {agent?.name ?? "a deleted agent"}
        </Link>
        <ExecutionState run={run} className="ml-auto shrink-0" />
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-2.5 pl-[26px] text-xs text-muted">
        <Strand evidence={run.evidence} />
        <span className="min-w-0 truncate">
          {running
            ? (run.currentActivity ?? "Waiting for the first report")
            : (whyItEnded(run)?.text ?? provenLine(run))}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2.5">
          {pr && (
            <span className="relative z-[1]">
              <ObjectLink target={{ type: "pull_request", id: pr.id }} mark={false}>
                <span className="flex items-center gap-1">
                  <PullRequestIcon state={pr.state} /> #{pr.number}
                </span>
              </ObjectLink>
            </span>
          )}
          {run.filesChanged > 0 && (
            <span className="font-mono text-2xs tabular-nums">
              <span className="text-good">+{run.additions}</span> <span className="text-bad">−{run.deletions}</span>
            </span>
          )}
          <Time iso={run.updatedAt} />
        </span>
      </div>
    </li>
  );
}

/* ── Sub-issues ── */

function SubIssues({ issue, canEdit }: { issue: Issue; canEdit: boolean }) {
  const children = useDerived(
    ["issues"],
    () => [...store.by("issues", "parentId", issue.id)].sort((a, b) => a.sortOrder - b.sortOrder),
    [issue.id],
  );
  const done = children.filter((child) => !isOpenStatus(child.status)).length;
  if (children.length === 0) return null;
  return (
    <Part
      title="Sub-issues"
      note={`${done} of ${children.length} done`}
      action={
        canEdit && (
          <IconButton
            label="Create sub-issue"
            className="size-6"
            onClick={() => openCreateIssue({ parentId: issue.id, projectId: issue.projectId })}
          >
            <Plus />
          </IconButton>
        )
      }
    >
      <ul className="overflow-hidden rounded-[10px] bg-raised shadow-control">
        {children.map((child) => (
          <SubIssue key={child.id} issue={child} />
        ))}
      </ul>
    </Part>
  );
}
function SubIssue({ issue }: { issue: Issue }) {
  const assignee = useRow("users", issue.assigneeId);
  return (
    <li className="relative flex h-(--hx-row) items-center gap-2 border-b border-line px-3 text-sm transition-colors last:border-0 hover:bg-hover">
      <Picker
        label={`Status: ${ISSUE_STATUS_LABEL[issue.status]}`}
        options={() => statusOptions([issue.id])}
        className="relative z-[1] -ml-1"
      >
        <StatusIcon status={issue.status} />
      </Picker>
      <span className="shrink-0 text-xs tabular-nums text-subtle">{issue.identifier}</span>
      <Link
        href={`/issues/${issue.identifier}`}
        data-obj={refKey({ type: "issue", id: issue.id })}
        className="min-w-0 flex-1 truncate after:absolute after:inset-0"
      >
        {issue.title}
      </Link>
      {assignee && <Avatar user={assignee} />}
    </li>
  );
}

/* ── Who reported it ── */

const FIRST_REPORTS = 4;
function Reports({ issue }: { issue: Issue }) {
  const feedback = useDerived(
    ["feedback"],
    () => [...store.by("feedback", "issueId", issue.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [issue.id],
  );
  const errors = useRelated("errorGroups", "issueId", issue.id);
  const [all, setAll] = useState(false);
  if (feedback.length + errors.length === 0) return null;
  const shown = all ? feedback : feedback.slice(0, FIRST_REPORTS);
  const people = new Set(feedback.map((item) => item.customerId ?? item.id)).size;
  return (
    <Part
      title="Reported by"
      note={[feedback.length > 0 && plural(people, "customer"), errors.length > 0 && plural(errors.length, "error")]
        .filter(Boolean)
        .join(", ")}
    >
      <ul className="overflow-hidden rounded-[10px] bg-raised shadow-control">
        {errors.map((error) => (
          <li
            key={error.id}
            className="relative flex items-center gap-2.5 border-b border-line px-3 py-2 text-sm transition-colors last:border-0 hover:bg-hover"
          >
            <Link
              href={`/errors/${error.id}`}
              data-obj={refKey({ type: "error_group", id: error.id })}
              className="min-w-0 flex-1 truncate font-mono text-xs after:absolute after:inset-0"
            >
              {error.title}
            </Link>
            <span className="shrink-0 text-xs tabular-nums text-subtle">
              {compactNumber(error.count)} times, last <Time iso={error.lastSeenAt} />
            </span>
          </li>
        ))}
        {shown.map((item) => (
          <ReportLine key={item.id} id={item.id} />
        ))}
      </ul>
      {feedback.length > shown.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-2 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
        >
          Show {plural(feedback.length - shown.length, "more report")}
        </button>
      )}
    </Part>
  );
}
function ReportLine({ id }: { id: string }) {
  const item = useRow("feedback", id);
  const customer = useRow("customers", item?.customerId);
  if (!item) return null;
  return (
    <li className="relative border-b border-line px-3 py-2.5 text-sm transition-colors last:border-0 hover:bg-hover">
      <div className="flex items-center gap-2 text-xs text-subtle">
        <FeedbackKindIcon kind={item.kind} />
        <span
          className="relative z-[1] font-medium text-ink"
          data-obj={customer ? refKey({ type: "customer", id: customer.id }) : undefined}
        >
          {customer?.name ?? "Anonymous"}
        </span>
        {customer?.company && <span className="truncate">{customer.company}</span>}
        <Time iso={item.createdAt} className="ml-auto" />
      </div>
      <Link
        href={`/feedback/${item.id}`}
        data-obj={refKey({ type: "feedback", id: item.id })}
        className="mt-1 line-clamp-2 text-pretty text-muted after:absolute after:inset-0"
      >
        {item.excerpt || item.title}
      </Link>
    </li>
  );
}

/* ── Properties ── */

/**
 * A line in the side column. Without room for a column it is a chip under the title, and `minor` ones wait behind the
 * "More" button. The value of a `named` one does not say what it is, so its chip has the label in front.
 */
function Property({
  label,
  shortcut,
  options,
  canEdit,
  children,
  placeholder,
  minor,
  named = minor,
}: {
  label: string;
  shortcut?: string;
  options?: () => CommandOption[];
  canEdit: boolean;
  children: ReactNode;
  placeholder?: string;
  minor?: boolean;
  named?: boolean | undefined;
}) {
  return (
    <div
      className={cn(
        "min-w-0 items-center gap-2 text-sm @3xl/issue:flex @3xl/issue:min-h-7",
        minor ? "hidden group-data-[more=true]/properties:flex" : "flex",
      )}
    >
      <dt
        className={cn(
          "shrink-0 text-xs text-subtle @3xl/issue:w-20",
          named ? "pl-1 @3xl/issue:pl-0" : "sr-only @3xl/issue:not-sr-only",
        )}
      >
        {label}
      </dt>
      <dd className="min-w-0 flex-1">
        {options && canEdit ? (
          <Picker
            label={`Change ${label.toLowerCase()}`}
            shortcut={shortcut}
            options={options}
            className="h-auto min-h-7 max-w-full px-2 text-left shadow-control pointer-coarse:min-h-10 @3xl/issue:-ml-1.5 @3xl/issue:w-full @3xl/issue:px-1.5 @3xl/issue:shadow-none"
            {...(placeholder ? { placeholder } : {})}
          >
            {children}
          </Picker>
        ) : (
          <span className="flex min-h-7 items-center gap-1.5 pointer-coarse:min-h-10">{children}</span>
        )}
      </dd>
    </div>
  );
}
const TYPE_LABEL: Record<Issue["type"], string> = { bug: "Bug", feature: "Feature", task: "Task" };
const None = ({ children }: { children: ReactNode }) => <span className="text-subtle">{children}</span>;

function Properties({ issue, canEdit }: { issue: Issue; canEdit: boolean }) {
  const ids = [issue.id];
  const assignee = useRow("users", issue.assigneeId);
  const project = useRow("projects", issue.projectId);
  const parent = useRow("issues", issue.parentId);
  const labels = useDerived(["labels"], () => issue.labelIds.flatMap((id) => store.get("labels", id) ?? []), [
    issue.labelIds,
  ]);
  const [more, setMore] = useState(false);
  return (
    <div data-more={more} className="group/properties flex flex-wrap gap-1.5 @3xl/issue:block">
      <dl className="contents @3xl/issue:grid @3xl/issue:grid-cols-1">
        <Property label="Status" shortcut="s" canEdit={canEdit} options={() => statusOptions(ids)}>
          <StatusIcon status={issue.status} />
          <span className="truncate">
            {ISSUE_STATUS_LABEL[issue.status]}
            {issue.closedReason && `, ${CLOSED_REASON_LABEL[issue.closedReason]}`}
          </span>
        </Property>
        <Property label="Priority" shortcut="p" canEdit={canEdit} options={() => priorityOptions(ids)}>
          <PriorityIcon priority={issue.priority} />
          {issue.priority === "none" ? <None>No priority</None> : PRIORITY_LABEL[issue.priority]}
        </Property>
        <Property
          label="Severity"
          minor={!issue.severity}
          shortcut="shift+s"
          canEdit={canEdit}
          options={() => severityOptions(ids)}
        >
          {issue.severity ? (
            <>
              <SeverityIcon severity={issue.severity} />
              {SEVERITY_LABEL[issue.severity]}
            </>
          ) : (
            <None>Not set</None>
          )}
        </Property>
        <Property label="Assignee" shortcut="a" canEdit={canEdit} options={() => assigneeOptions(ids)}>
          <Avatar user={assignee} size={16} />
          <span className="truncate">{assignee?.name ?? <None>Unassigned</None>}</span>
        </Property>
        <Property
          label="Labels"
          minor={labels.length === 0}
          shortcut="l"
          canEdit={canEdit}
          options={() => labelOptions(ids)}
        >
          {labels.length > 0 ? (
            <span className="flex flex-wrap gap-1 py-1">
              {labels.map((label) => (
                <LabelChip key={label.id} label={label} />
              ))}
            </span>
          ) : (
            <None>None</None>
          )}
        </Property>
        <Property
          label="Type"
          minor
          canEdit={canEdit}
          options={() =>
            ISSUE_TYPES.map((type) => ({
              id: type,
              title: TYPE_LABEL[type],
              selected: issue.type === type,
              run: () => updateIssues(ids, { type }),
            }))
          }
        >
          <IssueTypeIcon type={issue.type} />
          {TYPE_LABEL[issue.type]}
        </Property>
        <Property
          label="Project"
          shortcut="shift+p"
          canEdit={canEdit}
          options={() => projectOptions((projectId) => updateIssues(ids, { projectId }), issue.projectId)}
        >
          <ProjectMark project={project} />
          <span className="truncate">{project?.name}</span>
        </Property>
        <Property
          label="Parent"
          minor={!parent}
          shortcut="shift+m"
          canEdit={canEdit}
          placeholder="Find an issue"
          options={() => [
            ...(issue.parentId
              ? [{ id: "none", title: "No parent", run: () => updateIssues(ids, { parentId: null }) }]
              : []),
            ...issueOptions((parentId) => updateIssues(ids, { parentId }), ids),
          ]}
        >
          <span className="truncate">{parent ? parent.identifier : <None>None</None>}</span>
        </Property>
        <Property label="Due" canEdit={false} minor={!issue.dueDate} named>
          <DueDate issue={issue} canEdit={canEdit} />
        </Property>
        {issue.environment && (
          <Property label="Environment" canEdit={false} minor>
            <span className="truncate">{issue.environment}</span>
          </Property>
        )}
        <Property label="Reporter" canEdit={false} minor>
          <ActorName actor={issue.reporter} className="truncate font-normal" />
        </Property>
        <Property label="Created" canEdit={false} minor>
          <span title={dateTime(issue.createdAt)}>{shortDate(issue.createdAt)}</span>
        </Property>
        {issue.resolvedAt && (
          <Property label="Resolved" canEdit={false} minor>
            <span title={dateTime(issue.resolvedAt)}>{shortDate(issue.resolvedAt)}</span>
          </Property>
        )}
        {issue.reopenedCount > 0 && (
          <Property label="Reopened" canEdit={false} minor>
            <span className="text-warn">{plural(issue.reopenedCount, "time")}</span>
          </Property>
        )}
      </dl>
      <button
        type="button"
        aria-expanded={more}
        aria-label={more ? "Fewer properties" : "More properties"}
        onClick={() => setMore(!more)}
        className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted transition-colors hover:bg-hover hover:text-ink pointer-coarse:h-10 @3xl/issue:hidden"
      >
        {more ? "Less" : "More"}
        <ChevronDown aria-hidden className={cn("size-3.5", more && "rotate-180")} />
      </button>
    </div>
  );
}
function DueDate({ issue, canEdit }: { issue: Issue; canEdit: boolean }) {
  const now = useNow();
  const overdue = issue.dueDate !== null && isOpenStatus(issue.status) && endOfDueDay(issue.dueDate) <= now;
  return (
    <input
      type="date"
      aria-label="Due date"
      disabled={!canEdit}
      value={issue.dueDate?.slice(0, 10) ?? ""}
      onChange={(event) => {
        const { value } = event.target;
        // While a year is being typed the field holds dates such as 0002-05-01.
        if (value && Number(value.slice(0, 4)) < 2000) return;
        updateIssues([issue.id], { dueDate: value ? `${value}T00:00:00.000Z` : null }, { quiet: true });
      }}
      className={cn(
        "-ml-1.5 h-7 w-full rounded-md bg-transparent px-1.5 tabular-nums transition-colors enabled:hover:bg-hover pointer-coarse:h-10",
        !issue.dueDate && "text-subtle",
        overdue && "text-bad",
      )}
    />
  );
}

function SideRelations({ issue }: { issue: Issue }) {
  const target: ObjectRef = { type: "issue", id: issue.id };
  if (useRelations(target).length === 0) return null;
  return (
    <Side title="Relations">
      <Relations target={target} />
    </Side>
  );
}
function RelationsBelow({ issue }: { issue: Issue }) {
  const target: ObjectRef = { type: "issue", id: issue.id };
  if (useRelations(target).length === 0) return null;
  return (
    <Below>
      <Part title="Relations">
        <Relations target={target} />
      </Part>
    </Below>
  );
}
