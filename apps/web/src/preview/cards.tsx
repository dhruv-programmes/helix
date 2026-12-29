import {
  AGENT_KIND_LABEL,
  EXECUTION_FLAG_LABEL,
  type Execution,
  excerpt,
  FAILURE_REASON_LABEL,
  hasUnfinishedWork,
  ISSUE_STATUS_LABEL,
  type Issue,
  isActiveExecution,
  isOpenStatus,
  isWorkingExecution,
  needsAnswer,
  type ObjectRef,
  PRIORITY_LABEL,
  SEVERITY_LABEL,
} from "@helix/contracts";
import type { ReactNode } from "react";
import { Avatar, Badge, LabelChip, ProjectMark, Skeleton, Time } from "@/components/ui/basics.tsx";
import { AgentMark, RepositoryMark } from "@/components/ui/brands.tsx";
import {
  ExecutionState,
  FeedbackKindIcon,
  IssueTypeIcon,
  OBJECT_ICON,
  PriorityIcon,
  PullRequestIcon,
  SeverityIcon,
  StatusIcon,
} from "@/components/ui/icons.tsx";
import { describeEvidence, Strand } from "@/components/ui/strand.tsx";
import { useDerived, useRelated, useRow } from "@/data/hooks.ts";
import { type EntityOf, isStored, OBJECT_LABEL, type StoredType, titleOf } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { compactNumber, duration, money, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";

/**
 * What hovering any object shows. Everything here comes from memory, so a card appears complete. The only exceptions
 * are commits and files, which are not held in memory; they show a placeholder of the right size while they load.
 */
export function PreviewCard({ target }: { target: ObjectRef }) {
  if (target.type === "commit" || target.type === "file") return <CodeCard target={target} />;
  if (target.type === "recording") return <RecordingCard id={target.id} />;
  if (!isStored(target.type)) return <Missing target={target} />;
  return <StoredCard type={target.type} id={target.id} />;
}

type Cards = { [T in StoredType]: (props: { row: EntityOf<T> }) => ReactNode };
function StoredCard({ type, id }: { type: StoredType; id: string }) {
  const row = useDerived(COLLECTIONS, () => STORE_READ[type](id), [type, id]);
  if (!row) return <Missing target={{ type, id }} />;
  const Card = CARDS[type] as (props: { row: unknown }) => ReactNode;
  return <Card row={row} />;
}
function Missing({ target }: { target: ObjectRef }) {
  return (
    <p className="px-3.5 py-3 text-muted">
      This {OBJECT_LABEL[target.type].one.toLowerCase()} was deleted, or you do not have access to it.
    </p>
  );
}

/* ── Pieces ── */

function Shell({
  mark,
  kind,
  title,
  aside,
  children,
  foot,
}: {
  mark: ReactNode;
  kind: ReactNode;
  title: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <article>
      <div className="px-3.5 pb-3 pt-3">
        <header className="flex h-5 items-center gap-1.5 text-xs text-subtle">
          {mark}
          <span className="min-w-0 truncate">{kind}</span>
          <span className="ml-auto flex shrink-0 items-center gap-2">{aside}</span>
        </header>
        <h3 dir="auto" className="mt-1 line-clamp-2 text-pretty font-semibold leading-snug">
          {title}
        </h3>
        {children}
      </div>
      {foot && <div className="border-t border-line bg-sunken px-3.5 py-2.5">{foot}</div>}
    </article>
  );
}
const Excerpt = ({ children }: { children: string }) =>
  children ? (
    <p dir="auto" className="mt-1.5 line-clamp-3 text-pretty text-muted">
      {children}
    </p>
  ) : null;
const Row = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted", className)}>
    {children}
  </div>
);
const Item = ({ icon, children }: { icon?: ReactNode; children: ReactNode }) => (
  <span className="inline-flex min-w-0 items-center gap-1.5">
    {icon}
    <span className="truncate">{children}</span>
  </span>
);
const Numbers = ({ items }: { items: [value: ReactNode, label: string][] }) => (
  <dl className="mt-3 flex gap-5">
    {items.map(([value, label]) => (
      <div key={label}>
        <dd className="text-lg font-semibold leading-tight tabular-nums">{value}</dd>
        <dt className="text-2xs text-subtle">{label}</dt>
      </div>
    ))}
  </dl>
);
function Person({ id, none = "Unassigned" }: { id: string | null; none?: string }) {
  const user = useRow("users", id);
  return <Item icon={<Avatar user={user} size={16} />}>{user?.name ?? none}</Item>;
}

/** A run inside another card: who, what state, what it is doing, and what has been proven. */
function RunSummary({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const ended = whyItEnded(run);
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <div className="flex items-center gap-2">
        {agent && <AgentMark kind={agent.kind} className="size-4" />}
        <span className="truncate font-medium">{agent?.name ?? "Agent"}</span>
        <ExecutionState run={run} className="ml-auto" />
      </div>
      {isActiveExecution(run.state) && run.currentActivity && (
        <p className="truncate text-muted">{run.currentActivity}</p>
      )}
      {ended && <p className={cn("line-clamp-2", ended.className)}>{ended.text}</p>}
      <div className="flex items-center gap-2 text-subtle">
        <Strand evidence={run.evidence} />
        <span className="truncate">{provenLine(run)}</span>
      </div>
    </div>
  );
}
/** The strongest thing that has actually been shown, in words. */
export function provenLine({ evidence, review }: Pick<Execution, "evidence" | "review">): string {
  const failed = evidence.independent === "failed" || evidence.automated_tests === "failed";
  if (evidence.confirmed_resolution === "passed") return "Resolution confirmed";
  if (evidence.deployment === "passed") return "Deployed";
  if (evidence.human_approval === "failed")
    return review === "changes_requested" ? "A person asked for changes" : "Rejected by a person";
  if (evidence.human_approval === "passed")
    return failed ? "Approved by a person although checks failed" : "Approved by a person";
  if (evidence.independent === "failed") return "Checks failed in a clean checkout";
  if (evidence.automated_tests === "failed") return "Tests failed";
  if (evidence.independent === "passed") return "Checks passed in a clean checkout";
  if (evidence.automated_tests === "passed") return "Tests passed";
  if (evidence.agent_report === "passed") return "Only the agent says it works";
  return "Nothing verified yet";
}

/** Why a run ended without a result. A question is quoted, as the agent's words, and is nothing that broke. */
export function whyItEnded(
  run: Pick<Execution, "state" | "failureReason" | "failureDetail">,
): { text: string; className: string } | null {
  if (!run.failureReason) return null;
  if (needsAnswer(run) && run.failureDetail)
    return { text: `It says: “${excerpt(run.failureDetail)}”`, className: "text-muted" };
  return { text: FAILURE_REASON_LABEL[run.failureReason], className: "text-bad" };
}

/* ── Cards ── */

function IssueCard({ row: issue }: { row: Issue }) {
  const project = useRow("projects", issue.projectId);
  const run = useRow("executions", issue.latestExecutionId);
  const labels = useDerived(["labels"], () => issue.labelIds.flatMap((id) => store.get("labels", id) ?? []), [
    issue.labelIds,
  ]);
  return (
    <Shell
      mark={<IssueTypeIcon type={issue.type} />}
      kind={
        <>
          <span className="font-medium tabular-nums text-muted">{issue.identifier}</span> in{" "}
          {project?.name ?? "a deleted project"}
        </>
      }
      title={issue.title}
      aside={<Time iso={issue.updatedAt} />}
      foot={run && <RunSummary run={run} />}
    >
      <Excerpt>{issue.excerpt}</Excerpt>
      <Row>
        <Item icon={<StatusIcon status={issue.status} />}>{ISSUE_STATUS_LABEL[issue.status]}</Item>
        <Item icon={<PriorityIcon priority={issue.priority} />}>{PRIORITY_LABEL[issue.priority]}</Item>
        {issue.severity && (
          <Item icon={<SeverityIcon severity={issue.severity} />}>{SEVERITY_LABEL[issue.severity]}</Item>
        )}
        <Person id={issue.assigneeId} />
      </Row>
      {(labels.length > 0 || issue.feedbackCount > 0 || issue.occurrenceCount > 0) && (
        <Row className="mt-2">
          {labels.slice(0, 4).map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
          {issue.feedbackCount > 0 && <span>{plural(issue.feedbackCount, "report")} from customers</span>}
          {issue.occurrenceCount > 0 && <span>{plural(issue.occurrenceCount, "occurrence")}</span>}
        </Row>
      )}
    </Shell>
  );
}

function ExecutionCard({ row: run }: { row: Execution }) {
  const agent = useRow("agents", run.agentId);
  const issue = useRow("issues", run.issueId);
  const pr = useRow("pullRequests", run.pullRequestId);
  const runner = useRow("runners", run.runnerId);
  const ended = whyItEnded(run);
  const took = run.startedAt
    ? duration(Date.parse(run.finishedAt ?? new Date().toISOString()) - Date.parse(run.startedAt))
    : null;
  return (
    <Shell
      mark={agent && <AgentMark kind={agent.kind} className="size-4" />}
      kind={`${agent?.name ?? "Agent"}, run ${run.number}`}
      title={issue ? `${issue.identifier} ${issue.title}` : `Run ${run.number}`}
      aside={<ExecutionState run={run} />}
      foot={
        <div className="flex items-center gap-2 text-xs text-muted">
          <Strand evidence={run.evidence} />
          <span className="truncate" title={describeEvidence(run.evidence)}>
            {provenLine(run)}
          </span>
        </div>
      }
    >
      {isActiveExecution(run.state) && (
        <p className="mt-1.5 line-clamp-2 text-muted">{run.currentActivity ?? "No activity reported yet"}</p>
      )}
      {ended && (
        <p className={cn("mt-1.5 text-pretty", ended.className)}>
          {needsAnswer(run) ? ended.text : (run.failureDetail ?? ended.text)}
        </p>
      )}
      <Row>
        {took && (
          <span className="tabular-nums">{isActiveExecution(run.state) ? `${took} so far` : `Took ${took}`}</span>
        )}
        {run.filesChanged > 0 && (
          <span className="tabular-nums">
            {plural(run.filesChanged, "file")} <span className="text-good">+{run.additions}</span>{" "}
            <span className="text-bad">−{run.deletions}</span>
            {hasUnfinishedWork(run) && ", unfinished"}
          </span>
        )}
        {run.usage.costUsd !== null && <span className="tabular-nums">{money(run.usage.costUsd)}</span>}
        {runner && <span className="truncate">on {runner.name}</span>}
      </Row>
      {pr && (
        <Row className="mt-2">
          <Item icon={<PullRequestIcon state={pr.state} />}>
            #{pr.number} {pr.title}
          </Item>
        </Row>
      )}
      {run.flags.length > 0 && (
        <p className="mt-2 text-xs text-warn">
          {run.flags
            .slice(0, 2)
            .map((flag) => EXECUTION_FLAG_LABEL[flag])
            .join(". ")}
        </p>
      )}
    </Shell>
  );
}

const OPEN_PRIORITY = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const;
const CARDS: Cards = {
  issue: IssueCard,
  execution: ExecutionCard,
  project: function ProjectCard({ row: project }) {
    const facts = useDerived(["issues", "executions", "feedback"], () => {
      const issues = store.by("issues", "projectId", project.id).filter((issue) => isOpenStatus(issue.status));
      return {
        open: issues.length,
        critical: issues.filter((issue) => issue.severity === "critical").length,
        working: store.by("executions", "projectId", project.id).filter((run) => isWorkingExecution(run.state)).length,
        feedback: store.by("feedback", "projectId", project.id).filter((item) => item.status === "new").length,
        top: issues.sort((a, b) => OPEN_PRIORITY[a.priority] - OPEN_PRIORITY[b.priority])[0],
      };
    }, [project.id]);
    return (
      <Shell
        mark={<ProjectMark project={project} />}
        kind={project.key}
        title={project.name}
        aside={project.archivedAt ? <Badge>Archived</Badge> : null}
      >
        <Excerpt>{project.description}</Excerpt>
        <Numbers
          items={[
            [facts.open, "open issues"],
            [facts.critical, "critical"],
            [facts.feedback, "new feedback"],
            [facts.working, "at work"],
          ]}
        />
        {facts.top && (
          <Row>
            <Item icon={<PriorityIcon priority={facts.top.priority} />}>
              {facts.top.identifier} {facts.top.title}
            </Item>
          </Row>
        )}
      </Shell>
    );
  },
  user: function UserCard({ row: user }) {
    const facts = useDerived(
      ["issues", "executions"],
      () => ({
        open: store.by("issues", "assigneeId", user.id).filter((issue) => isOpenStatus(issue.status)).length,
        progress: store.by("issues", "assigneeId", user.id).filter((issue) => issue.status === "in_progress").length,
        reviewed: store.by("executions", "reviewedBy", user.id).length,
      }),
      [user.id],
    );
    return (
      <Shell
        mark={<Avatar user={user} />}
        kind={user.active ? user.role : `${user.role}, deactivated`}
        title={user.name}
      >
        <p className="mt-0.5 truncate text-muted">{user.email}</p>
        <Numbers
          items={[
            [facts.open, "open issues"],
            [facts.progress, "in progress"],
            [facts.reviewed, "runs reviewed"],
          ]}
        />
      </Shell>
    );
  },
  customer: function CustomerCard({ row: customer }) {
    const feedback = useRelated("feedback", "customerId", customer.id);
    const waiting = feedback.filter((item) => item.status !== "dismissed" && !item.notifiedAt).length;
    const latest = [...feedback].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return (
      <Shell
        mark={<OBJECT_ICON.customer className="size-3.5" />}
        kind={[customer.company, customer.plan].filter(Boolean).join(", ") || "Customer"}
        title={customer.name}
        aside={<Time iso={customer.lastSeenAt} />}
      >
        {customer.email && <p className="mt-0.5 truncate text-muted">{customer.email}</p>}
        <Numbers
          items={[
            [customer.feedbackCount, "reports"],
            [waiting, "waiting for a reply"],
            ...(customer.value === null
              ? []
              : ([[`$${compactNumber(customer.value)}`, "a year"]] as [string, string][])),
          ]}
        />
        {latest && (
          <Row>
            <Item icon={<FeedbackKindIcon kind={latest.kind} />}>{latest.title}</Item>
          </Row>
        )}
      </Shell>
    );
  },
  feedback: function FeedbackCard({ row: item }) {
    const customer = useRow("customers", item.customerId);
    const issue = useRow("issues", item.issueId);
    return (
      <Shell
        mark={<FeedbackKindIcon kind={item.kind} />}
        kind={customer?.name ?? "Anonymous"}
        title={item.title}
        aside={<Time iso={item.createdAt} />}
        foot={
          issue && (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <StatusIcon status={issue.status} />
              <span className="tabular-nums">{issue.identifier}</span>
              <span className="truncate">{issue.title}</span>
            </span>
          )
        }
      >
        <Excerpt>{item.excerpt}</Excerpt>
        <Row>
          <span>{{ new: "Not looked at yet", linked: "Linked to an issue", dismissed: "Dismissed" }[item.status]}</span>
          {item.recordingId && <span>Session recording</span>}
          {item.attachmentCount > 0 && <span>{plural(item.attachmentCount, "attachment")}</span>}
          {item.errorCount > 0 && <span className="text-bad">{plural(item.errorCount, "error")}</span>}
        </Row>
      </Shell>
    );
  },
  agent: function AgentCard({ row: agent }) {
    const runs = useRelated("executions", "agentId", agent.id);
    const active = runs.filter((run) => isActiveExecution(run.state));
    const approved = runs.filter((run) => run.review === "approved").length;
    const decided = runs.filter((run) => run.review !== null || run.state === "failed").length;
    // Such as a sign-in that is missing on the machine it should work on.
    const caveats = useDerived(
      ["runners"],
      () =>
        store
          .all("runners")
          .filter((runner) => runner.online)
          .flatMap(({ id, name, capabilities }) => {
            const note = capabilities.find((each) => each.kind === agent.kind && each.available)?.note;
            return note && agent.kind !== "command" ? [{ id, text: `On ${name}: ${note}` }] : [];
          }),
      [agent.kind],
    );
    return (
      <Shell
        mark={<AgentMark kind={agent.kind} className="size-4" />}
        kind={AGENT_KIND_LABEL[agent.kind]}
        title={agent.name}
        aside={!agent.enabled && <Badge>Off</Badge>}
        foot={active[0] && <RunSummary run={active[0]} />}
      >
        <p className="mt-0.5 text-muted">{agent.model ?? "Default model"}</p>
        <Numbers
          items={[
            [active.filter((run) => isWorkingExecution(run.state)).length, "at work"],
            [runs.length, "runs"],
            [decided > 0 ? `${approved} of ${decided}` : "–", "approved"],
          ]}
        />
        {caveats.map(({ id, text }) => (
          <p key={id} className="mt-2 text-xs text-pretty text-warn">
            {text}
          </p>
        ))}
      </Shell>
    );
  },
  runner: function RunnerCard({ row: runner }) {
    return (
      <Shell
        mark={<OBJECT_ICON.runner className="size-3.5" />}
        kind={runner.environment === "cloud" ? "Cloud runner" : "Local runner"}
        title={runner.name}
        aside={<Badge tone={runner.online ? "good" : "neutral"}>{runner.online ? "Online" : "Offline"}</Badge>}
      >
        <p className="mt-0.5 text-muted">{runner.platform ?? "It has not connected yet"}</p>
        <Row>
          {runner.capabilities.map((capability) => (
            <Item
              key={capability.kind}
              icon={
                <AgentMark kind={capability.kind} className={cn("size-4", !capability.available && "opacity-40")} />
              }
            >
              {capability.available ? (capability.version ?? "Found") : (capability.note ?? "Not installed")}
            </Item>
          ))}
        </Row>
        {runner.capabilities
          .filter(({ kind, available, note }) => available && note && kind !== "command")
          .map(({ kind, note }) => (
            <p key={kind} className="mt-1.5 text-xs text-pretty text-warn">
              {AGENT_KIND_LABEL[kind]}: {note}
            </p>
          ))}
        <Row>
          <span>
            {runner.activeCount} of {runner.maxConcurrency} slots in use
          </span>
          {!runner.online && runner.lastSeenAt && (
            <span>
              Last seen <Time iso={runner.lastSeenAt} />
            </span>
          )}
        </Row>
      </Shell>
    );
  },
  pull_request: function PullRequestCard({ row: pr }) {
    const repository = useRow("repositories", pr.repositoryId);
    const issue = useRow("issues", pr.issueId);
    const run = useRow("executions", pr.executionId);
    return (
      <Shell
        mark={<PullRequestIcon state={pr.state} />}
        kind={`${repository?.name ?? "Repository"} #${pr.number}`}
        title={pr.title}
        aside={<Time iso={pr.updatedAt} />}
        foot={run && <RunSummary run={run} />}
      >
        <Row>
          <span>{pr.author.name}</span>
          <span className="tabular-nums">
            {plural(pr.filesChanged, "file")} <span className="text-good">+{pr.additions}</span>{" "}
            <span className="text-bad">−{pr.deletions}</span>
          </span>
          {pr.checks && (
            <Badge tone={pr.checks === "passed" ? "good" : pr.checks === "failed" ? "bad" : "warn"}>
              {pr.checks === "passed" ? "Checks passed" : pr.checks === "failed" ? "Checks failed" : "Checks running"}
            </Badge>
          )}
          {pr.review && (
            <Badge tone={pr.review === "approved" ? "good" : "warn"}>
              {{ approved: "Approved", changes_requested: "Changes requested", rejected: "Rejected" }[pr.review]}
            </Badge>
          )}
        </Row>
        {issue && (
          <Row>
            <Item icon={<StatusIcon status={issue.status} />}>
              {issue.identifier} {issue.title}
            </Item>
          </Row>
        )}
      </Shell>
    );
  },
  document: function DocumentCard({ row: document }) {
    const project = useRow("projects", document.projectId);
    const links = useDerived(["links"], () => store.by("links", "targetId", document.id).length, [document.id]);
    return (
      <Shell
        mark={<OBJECT_ICON.document className="size-3.5" />}
        kind={project?.name ?? "Workspace document"}
        title={document.title || "Untitled"}
        aside={<Time iso={document.updatedAt} />}
      >
        <Excerpt>{document.excerpt}</Excerpt>
        <Row>
          <span>Edited by {document.updatedBy.name}</span>
          {links > 0 && <span>Mentioned in {plural(links, "place")}</span>}
        </Row>
      </Shell>
    );
  },
  integration: function IntegrationCard({ row: integration }) {
    return (
      <Shell
        mark={<OBJECT_ICON.integration className="size-3.5" />}
        kind="Integration"
        title={integration.name}
        aside={
          <Badge
            tone={integration.status === "connected" ? "good" : integration.status === "error" ? "bad" : "neutral"}
          >
            {{ connected: "Connected", error: "Not working", disabled: "Off" }[integration.status]}
          </Badge>
        }
      >
        {integration.lastError && <p className="mt-1.5 text-bad">{integration.lastError}</p>}
        <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
          {integration.permissions.map((permission) => (
            <li key={permission.label}>
              {permission.granted ? permission.label : `Cannot: ${permission.label.toLowerCase()}`}
            </li>
          ))}
        </ul>
      </Shell>
    );
  },
  automation: function AutomationCard({ row: automation }) {
    return (
      <Shell
        mark={<OBJECT_ICON.automation className="size-3.5" />}
        kind="Automation"
        title={automation.name}
        aside={<Badge tone={automation.enabled ? "good" : "neutral"}>{automation.enabled ? "On" : "Off"}</Badge>}
      >
        <Row>
          <span>{plural(automation.actions.length, "action")}</span>
          <span>{automation.runCount > 0 ? `Ran ${plural(automation.runCount, "time")}` : "Has not run yet"}</span>
          {automation.lastRunAt && <Time iso={automation.lastRunAt} />}
        </Row>
      </Shell>
    );
  },
  application: function ApplicationCard({ row: application }) {
    const waiting = useRelated("feedback", "applicationId", application.id).filter(
      (item) => item.status === "new",
    ).length;
    return (
      <Shell
        mark={<OBJECT_ICON.application className="size-3.5" />}
        kind={application.environment}
        title={application.name}
      >
        <Row>
          <span>{application.lastEventAt ? "Receiving events" : "No events yet"}</span>
          {application.lastEventAt && <Time iso={application.lastEventAt} />}
          {waiting > 0 && <span>{plural(waiting, "new report")}</span>}
        </Row>
      </Shell>
    );
  },
  repository: function RepositoryCard({ row: repository }) {
    const pulls = useRelated("pullRequests", "repositoryId", repository.id).filter(
      (pr) => pr.state === "open" || pr.state === "draft",
    ).length;
    const { testCommand } = repository.config;
    return (
      <Shell
        mark={<RepositoryMark provider={repository.provider} />}
        kind={repository.provider === "github" ? "GitHub" : "Local repository"}
        title={repository.name}
      >
        <Row>
          <span className="font-mono">{repository.defaultBranch}</span>
          <span>{plural(pulls, "open pull request")}</span>
        </Row>
        <p className={cn("mt-2 truncate text-xs", testCommand ? "font-mono text-muted" : "text-warn")}>
          {testCommand ?? "No test command, so runs here cannot be verified"}
        </p>
      </Shell>
    );
  },
  label: function LabelCard({ row: label }) {
    const count = useDerived(
      ["issues"],
      () =>
        store.all("issues").filter((issue) => issue.labelIds.includes(label.id) && isOpenStatus(issue.status)).length,
      [label.id],
    );
    return (
      <Shell mark={null} kind="Label" title={<LabelChip label={label} />}>
        <p className="mt-2 text-xs text-muted">On {plural(count, "open issue")}</p>
      </Shell>
    );
  },
  view: function ViewCard({ row: view }) {
    return (
      <Shell
        mark={<OBJECT_ICON.view className="size-3.5" />}
        kind={view.shared ? "Shared view" : "Private view"}
        title={view.name}
      >
        <p className="mt-1.5 break-words font-mono text-xs text-muted">{view.query || "Everything"}</p>
      </Shell>
    );
  },
  error_group: function ErrorCard({ row: group }) {
    const issue = useRow("issues", group.issueId);
    return (
      <Shell
        mark={<OBJECT_ICON.error_group className="size-3.5 text-bad" />}
        kind="Application error"
        title={<span className="font-mono text-xs">{group.title}</span>}
        aside={<Time iso={group.lastSeenAt} />}
      >
        {group.culprit && <p className="mt-1 truncate font-mono text-2xs text-subtle">{group.culprit}</p>}
        <Row>
          <span>{plural(group.count, "occurrence")}</span>
          <span>
            First seen <Time iso={group.firstSeenAt} />
          </span>
          {issue && (
            <Item icon={<StatusIcon status={issue.status} />}>
              {issue.identifier} {issue.title}
            </Item>
          )}
        </Row>
      </Shell>
    );
  },
};
const COLLECTIONS = [
  "issues",
  "executions",
  "projects",
  "users",
  "customers",
  "feedback",
  "agents",
  "runners",
  "pullRequests",
  "documents",
  "integrations",
  "automations",
  "applications",
  "repositories",
  "labels",
  "views",
  "errorGroups",
] as const;
const STORE_READ: { [T in StoredType]: (id: string) => EntityOf<T> | undefined } = {
  issue: (id) => store.get("issues", id),
  execution: (id) => store.get("executions", id),
  project: (id) => store.get("projects", id),
  user: (id) => store.get("users", id),
  customer: (id) => store.get("customers", id),
  feedback: (id) => store.get("feedback", id),
  agent: (id) => store.get("agents", id),
  runner: (id) => store.get("runners", id),
  pull_request: (id) => store.get("pullRequests", id),
  document: (id) => store.get("documents", id),
  integration: (id) => store.get("integrations", id),
  automation: (id) => store.get("automations", id),
  application: (id) => store.get("applications", id),
  repository: (id) => store.get("repositories", id),
  label: (id) => store.get("labels", id),
  view: (id) => store.get("views", id),
  error_group: (id) => store.get("errorGroups", id),
};

/* ── Not held in memory ── */

/** "<execution or pull request id>/<sha or path>" */
function CodeCard({ target }: { target: ObjectRef }) {
  const [owner = "", ...rest] = target.id.split("/");
  const key = rest.join("/");
  const isPullRequest = owner.startsWith("pul_");
  const pull = useApi("pullRequests.get", { params: { id: owner } }, { enabled: isPullRequest });
  const run = useApi(
    "executions.get",
    { params: { id: owner } },
    { enabled: !isPullRequest && target.type === "commit" },
  );
  const files = useApi(
    "executions.files",
    { params: { id: owner } },
    { enabled: !isPullRequest && target.type === "file" },
  );
  const loading = isPullRequest ? pull.isPending : target.type === "file" ? files.isPending : run.isPending;
  const Icon = OBJECT_ICON[target.type];

  if (target.type === "commit") {
    const commit = (isPullRequest ? pull.data?.commits : run.data?.commits)?.find((item) => item.sha === key);
    return (
      <Shell
        mark={<Icon className="size-3.5" />}
        kind={<span className="font-mono">{key.slice(0, 9)}</span>}
        title={commit?.message.split("\n")[0] ?? "Commit"}
        aside={<Time iso={commit?.committedAt ?? null} />}
      >
        {loading ? (
          <Skeleton lines={2} className="mt-2" />
        ) : (
          <p className="mt-1 text-muted">{commit ? commit.author : "This commit is no longer part of the change."}</p>
        )}
      </Shell>
    );
  }
  const file = (isPullRequest ? pull.data?.files : files.data)?.find((item) => item.path === key);
  const lines = file?.patch
    ?.split("\n")
    .filter((line) => /^[+-](?![+-]{2})/.test(line))
    .slice(0, 7);
  return (
    <Shell
      mark={<Icon className="size-3.5" />}
      kind={key.split("/").slice(0, -1).join("/") || "Repository root"}
      title={<span className="font-mono text-xs">{key.split("/").at(-1) ?? titleOf(target)}</span>}
    >
      {loading ? (
        <Skeleton lines={3} className="mt-2" />
      ) : file ? (
        <>
          <Row className="mt-1.5">
            <span className="tabular-nums">
              <span className="text-good">+{file.additions}</span> <span className="text-bad">−{file.deletions}</span>
            </span>
            {file.isTest && <span>Test</span>}
            {file.outOfScope && <span className="text-warn">Outside the allowed paths</span>}
          </Row>
          {lines && lines.length > 0 && (
            <pre className="mt-2 overflow-hidden rounded-md bg-sunken p-2 font-mono text-2xs leading-relaxed">
              {lines.map((line, i) => (
                <div key={i} className={cn("truncate", line.startsWith("+") ? "text-good" : "text-bad")}>
                  {line}
                </div>
              ))}
            </pre>
          )}
        </>
      ) : (
        <p className="mt-1 text-muted">This file is no longer part of the change.</p>
      )}
    </Shell>
  );
}
function RecordingCard({ id }: { id: string }) {
  const { data, isPending } = useApi("recordings.get", { params: { id } });
  return (
    <Shell
      mark={<OBJECT_ICON.recording className="size-3.5" />}
      kind="Session recording"
      title={data?.recording.url ?? "Recording"}
      aside={<Time iso={data?.recording.startedAt ?? null} />}
    >
      {isPending ? (
        <Skeleton lines={2} className="mt-2" />
      ) : data ? (
        <Row>
          <span>{duration(data.recording.durationMs)}</span>
          {data.recording.environmentInfo?.browser && <span>{data.recording.environmentInfo.browser}</span>}
        </Row>
      ) : (
        <p className="mt-1 text-muted">This recording has expired or was deleted.</p>
      )}
    </Shell>
  );
}
