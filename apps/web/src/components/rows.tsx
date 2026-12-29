import {
  type Execution,
  type Feedback,
  ISSUE_STATUS_LABEL,
  type Issue,
  isActiveExecution,
  PRIORITY_LABEL,
  type PullRequest,
  type ViewDisplay,
} from "@helix/contracts";
import { MessageSquareText, TriangleAlert, Video } from "lucide-react";
import { assigneeOptions, priorityOptions, statusOptions } from "@/commands/core.tsx";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { provenLine } from "@/preview/cards.tsx";
import { Avatar, LabelChip, ProjectMark, Time } from "./ui/basics.tsx";
import { AgentMark } from "./ui/brands.tsx";
import {
  ExecutionIcon,
  ExecutionState,
  FeedbackKindIcon,
  PriorityIcon,
  PullRequestIcon,
  SeverityIcon,
  StatusIcon,
} from "./ui/icons.tsx";
import { ObjectLink } from "./ui/object-link.tsx";
import { Picker } from "./ui/picker.tsx";
import { Strand } from "./ui/strand.tsx";

/* The one way each object looks in a list, wherever the list is. Anything interactive needs `relative z-[1]`, to sit above the row's link. */
const above = "relative z-[1]";
/** Room for a finger around a small control, unseen. Each use sets the sides, so that neighbours never overlap. */
const fingerSized = "pointer-coarse:after:absolute pointer-coarse:after:inset-y-0";

/** Status, priority and assignee change in place. */
export function IssueRow({
  issue,
  columns = DEFAULT_COLUMNS,
}: {
  issue: Issue;
  columns?: readonly ViewDisplay["columns"][number][];
}) {
  const ids = [issue.id];
  const has = (column: ViewDisplay["columns"][number]) => columns.includes(column);
  const run = useRow("executions", has("execution") ? issue.latestExecutionId : null);
  const assignee = useRow("users", issue.assigneeId);
  const project = useRow("projects", issue.projectId);
  const labels = useDerived(["labels"], () => issue.labelIds.flatMap((id) => store.get("labels", id) ?? []), [
    issue.labelIds,
  ]);
  return (
    <>
      {has("priority") && (
        <Picker
          label={`Priority of ${issue.identifier}: ${PRIORITY_LABEL[issue.priority]}`}
          shortcut="p"
          options={() => priorityOptions(ids)}
          className={cn(above, "-mx-1", fingerSized, "pointer-coarse:after:left-1 pointer-coarse:after:-right-5")}
        >
          <PriorityIcon priority={issue.priority} />
        </Picker>
      )}
      {has("identifier") && (
        <span className="w-[68px] shrink-0 truncate text-xs tabular-nums text-subtle">{issue.identifier}</span>
      )}
      {has("status") && (
        <Picker
          label={`Status of ${issue.identifier}: ${ISSUE_STATUS_LABEL[issue.status]}`}
          shortcut="s"
          options={() => statusOptions(ids)}
          className={cn(above, "-mx-1", fingerSized, "pointer-coarse:after:-left-3 pointer-coarse:after:-right-1")}
        >
          <StatusIcon status={issue.status} />
        </Picker>
      )}
      <span dir="auto" className="min-w-0 flex-1 truncate text-left">
        {issue.title}
        {issue.parentId && <ParentNote id={issue.parentId} />}
      </span>
      {has("labels") && (
        <span className="hidden shrink-0 items-center gap-1 @4xl/dashboard-shell:flex">
          {labels.slice(0, 3).map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
          {labels.length > 3 && <span className="text-2xs text-subtle">+{labels.length - 3}</span>}
        </span>
      )}
      {has("feedback") && issue.feedbackCount > 0 && (
        <span
          data-tip={`${plural(issue.feedbackCount, "customer report")}`}
          className={cn(
            above,
            "hidden shrink-0 items-center gap-1 text-xs tabular-nums text-subtle @2xl/dashboard-shell:flex",
          )}
        >
          <MessageSquareText className="size-3.5" />
          {issue.feedbackCount}
        </span>
      )}
      {run && (
        <span
          data-obj={refKey({ type: "execution", id: run.id })}
          className={cn(above, "hidden shrink-0 items-center gap-1.5 @xl/dashboard-shell:flex")}
        >
          {isActiveExecution(run.state) ? <ExecutionIcon state={run.state} /> : <Strand evidence={run.evidence} />}
        </span>
      )}
      {has("severity") && issue.severity && <SeverityIcon severity={issue.severity} />}
      {has("project") && (
        <span data-tip={project?.name} className={cn(above, "hidden shrink-0 @xl/dashboard-shell:block")}>
          <ProjectMark project={project} />
        </span>
      )}
      {has("assignee") && (
        <Picker
          label={assignee ? `${issue.identifier} is assigned to ${assignee.name}` : `Assign ${issue.identifier}`}
          shortcut="a"
          align="end"
          options={() => assigneeOptions(ids)}
          className={cn(above, "-mx-1", fingerSized, "pointer-coarse:after:-left-0.5 pointer-coarse:after:-right-3")}
        >
          <Avatar user={assignee} />
        </Picker>
      )}
      {(has("updated") || has("created")) && (
        <Time
          iso={has("updated") ? issue.updatedAt : issue.createdAt}
          className={cn(above, "hidden w-10 shrink-0 text-right text-xs text-subtle @lg/dashboard-shell:block")}
        />
      )}
    </>
  );
}
export const DEFAULT_COLUMNS: readonly ViewDisplay["columns"][number][] = [
  "priority",
  "identifier",
  "status",
  "labels",
  "project",
  "execution",
  "feedback",
  "assignee",
  "updated",
];
function ParentNote({ id }: { id: string }) {
  const parent = useRow("issues", id);
  return parent ? <span className="ml-2 text-xs text-subtle">in {parent.title}</span> : null;
}

export function ExecutionRow({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const issue = useRow("issues", run.issueId);
  return (
    <>
      {agent && <AgentMark kind={agent.kind} />}
      {/* The title says which run it is. Everything else gives way to it when there is little room. */}
      <span className="hidden w-14 shrink-0 text-xs tabular-nums text-subtle @4xl/dashboard-shell:block">
        Run {run.number}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {issue && <span className="mr-1.5 tabular-nums text-subtle">{issue.identifier}</span>}
        {issue?.title ?? "The issue was deleted"}
        {isActiveExecution(run.state) && run.currentActivity && (
          <span className="ml-2 text-muted">{run.currentActivity}</span>
        )}
      </span>
      {run.filesChanged > 0 && (
        <span className="hidden shrink-0 font-mono text-2xs tabular-nums @4xl/dashboard-shell:block">
          <span className="text-good">+{run.additions}</span> <span className="text-bad">−{run.deletions}</span>
        </span>
      )}
      <span data-tip={provenLine(run)} className={cn(above, "hidden shrink-0 @lg/dashboard-shell:block")}>
        <Strand evidence={run.evidence} />
      </span>
      {(run.evidence.independent === "failed" || run.evidence.automated_tests === "failed") && (
        <TriangleAlert
          role="img"
          aria-label="Checks failed"
          className="size-3.5 shrink-0 text-bad @lg/dashboard-shell:hidden"
        />
      )}
      <ExecutionState
        run={run}
        className="shrink-0 @lg/dashboard-shell:w-34"
        labelClassName="sr-only @lg/dashboard-shell:not-sr-only"
      />
      <Time
        iso={run.updatedAt}
        className={cn(above, "hidden w-10 shrink-0 text-right text-xs text-subtle @lg/dashboard-shell:block")}
      />
    </>
  );
}

export function FeedbackRow({ item }: { item: Feedback }) {
  const customer = useRow("customers", item.customerId);
  const issue = useRow("issues", item.issueId);
  return (
    <>
      <span
        className={cn("size-1.5 shrink-0 rounded-full", item.status === "new" ? "bg-info" : "bg-transparent")}
        role="img"
        aria-label={item.status === "new" ? "New" : "Handled"}
      />
      <FeedbackKindIcon kind={item.kind} />
      <span dir="auto" className={cn("min-w-0 flex-1 truncate text-left", item.status === "new" && "font-medium")}>
        {item.title}
        <span className="ml-2 font-normal text-muted">{item.excerpt}</span>
      </span>
      {item.recordingId && <Video className="size-3.5 shrink-0 text-subtle" aria-label="Has a session recording" />}
      {issue && (
        <span className={cn(above, "hidden max-w-44 shrink-0 text-xs @2xl/dashboard-shell:block")}>
          <ObjectLink target={{ type: "issue", id: issue.id }}>{issue.identifier}</ObjectLink>
        </span>
      )}
      <span
        data-obj={customer ? refKey({ type: "customer", id: customer.id }) : undefined}
        className={cn(above, "hidden w-32 shrink-0 truncate text-xs text-muted @xl/dashboard-shell:block")}
      >
        {customer?.name ?? "Anonymous"}
      </span>
      <Time
        iso={item.createdAt}
        className={cn(above, "hidden w-10 shrink-0 text-right text-xs text-subtle @lg/dashboard-shell:block")}
      />
    </>
  );
}

export function PullRequestRowContent({ pr }: { pr: PullRequest }) {
  const repository = useRow("repositories", pr.repositoryId);
  const issue = useRow("issues", pr.issueId);
  return (
    <>
      <PullRequestIcon state={pr.state} />
      <span className="w-12 shrink-0 text-xs tabular-nums text-subtle">#{pr.number}</span>
      <span dir="auto" className="min-w-0 flex-1 truncate text-left">
        {pr.title}
      </span>
      {issue && (
        <span className={cn(above, "hidden shrink-0 text-xs @2xl/dashboard-shell:block")}>
          <ObjectLink target={{ type: "issue", id: issue.id }}>{issue.identifier}</ObjectLink>
        </span>
      )}
      <span className="hidden max-w-40 shrink-0 truncate text-xs text-subtle @2xl/dashboard-shell:block">
        {repository?.name}
      </span>
      <span className="hidden shrink-0 font-mono text-2xs tabular-nums @xl/dashboard-shell:block">
        <span className="text-good">+{pr.additions}</span> <span className="text-bad">−{pr.deletions}</span>
      </span>
      <Time
        iso={pr.updatedAt}
        className={cn(above, "hidden w-10 shrink-0 text-right text-xs text-subtle @lg/dashboard-shell:block")}
      />
    </>
  );
}
