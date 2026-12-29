import {
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  EXECUTION_FLAG_LABEL,
  type Execution,
  FAILURE_REASON_LABEL,
  type Feedback,
  ISSUE_STATUS_LABEL,
  type Issue,
  isActiveExecution,
  isOpenStatus,
  needsAnswer,
  type ObjectRef,
  PRIORITY_LABEL,
  type PullRequest,
  SEVERITY_LABEL,
} from "@helix/contracts";
import type { ReactNode } from "react";
import { openResolve, openRunAgain } from "@/app/dialogs.ts";
import { type CommandContext, runCommand } from "@/commands/registry.ts";
import { Markdown } from "@/components/markdown.tsx";
import {
  Composer,
  DetailsPanel,
  Disclosure,
  Facts,
  Thread,
  useAssistant,
} from "@/components/obsidian/analytics/details.tsx";
import { DiffStat } from "@/components/obsidian/analytics/parts.tsx";
import { Avatar, Button, Skeleton, Time } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import {
  ExecutionState,
  FeedbackKindIcon,
  PriorityIcon,
  PullRequestIcon,
  SeverityIcon,
  StatusIcon,
} from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { evidenceWord, Strand } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { hrefFor, OBJECT_LABEL, refKey } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { api } from "@/lib/api.ts";
import { calendarDay, duration, money, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { isWaitingForAnswer } from "@/modules/executions/answer.ts";
import { useReadReviewRequests } from "@/modules/inbox/read-on-open.ts";
import { Link } from "@/nav/link.tsx";
import { provenLine, whyItEnded } from "@/preview/cards.tsx";

/* What the page shows beside itself for the chosen entry: the facts, what can be done now, and the assistant. */

const ASKABLE = ["issue", "execution", "pull_request"] as const;
type Askable = (typeof ASKABLE)[number];
const isAskable = (type: ObjectRef["type"]): type is Askable => (ASKABLE as readonly string[]).includes(type);
export const canShow = (type: ObjectRef["type"]) => isAskable(type) || type === "feedback";

export function Details({
  target,
  via,
  onClose,
}: {
  target: ObjectRef;
  /** The notification that led here. Its text comes first, because that is what the person clicked on. */
  via: string | null;
  onClose: () => void;
}) {
  return isAskable(target.type) ? (
    <Answering key={refKey(target)} type={target.type} id={target.id} via={via} onClose={onClose} />
  ) : (
    <DetailsPanel key={refKey(target)} title={<BarTitle target={target} />} onClose={onClose}>
      <Message id={via} />
      <Body target={target} />
    </DetailsPanel>
  );
}

const QUESTIONS: Record<Askable, string[]> = {
  issue: ["Is this verified?", "How many people are affected?", "What is next?"],
  execution: ["What changed?", "Is this verified?", "Why did it fail?"],
  pull_request: ["What changed?", "Is this verified?", "What is next?"],
};
/** What someone wrote, above the facts about the thing they wrote it on. */
function Message({ id }: { id: string | null }) {
  const item = useRow("notifications", id);
  if (!item) return null;
  return (
    <figure className="mb-4 rounded-lg bg-sunken px-3 py-2.5 text-sm">
      <figcaption className="flex items-center justify-between gap-3">
        <span className="min-w-0 font-medium">{item.title}</span>
        <Time iso={item.createdAt} className="shrink-0 self-start text-xs text-subtle" />
      </figcaption>
      {item.body && <blockquote className="mt-1 break-words text-pretty text-muted">{item.body}</blockquote>}
    </figure>
  );
}
function Answering({ type, id, via, onClose }: { type: Askable; id: string; via: string | null; onClose: () => void }) {
  const run = useRow("executions", type === "execution" ? id : null);
  const { messages, send } = useAssistant(`${type}:${id}`, (question) =>
    api("assistant.ask", { body: { question, subjectType: type, subjectId: id } }),
  );
  const questions = QUESTIONS[type].filter((question) => question !== "Why did it fail?" || run?.state === "failed");
  return (
    <DetailsPanel
      title={<BarTitle target={{ type, id }} />}
      onClose={onClose}
      composer={
        <Composer placeholder={`Ask about this ${OBJECT_LABEL[type].one.toLowerCase()}`} onSubmit={send}>
          <span className="flex h-6 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden">
            {messages.length === 0 &&
              questions.slice(0, 2).map((question) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => send(question)}
                  className="h-6 shrink-0 rounded-md px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
                >
                  {question}
                </button>
              ))}
          </span>
        </Composer>
      }
    >
      <Message id={via} />
      <Body target={{ type, id }} />
      <Thread messages={messages} renderText={(text) => <Markdown source={text} />} />
    </DetailsPanel>
  );
}
function BarTitle({ target }: { target: ObjectRef }) {
  return (
    <span className="flex items-center justify-between gap-3">
      {OBJECT_LABEL[target.type].one}
      <Link href={hrefFor(target)} className="link-more shrink-0" data-tip="Open as a page" data-shortcut="o">
        Open page
      </Link>
    </span>
  );
}

function Body({ target: { type, id } }: { target: ObjectRef }) {
  const issue = useRow("issues", type === "issue" ? id : null);
  const run = useRow("executions", type === "execution" ? id : null);
  const pr = useRow("pullRequests", type === "pull_request" ? id : null);
  const item = useRow("feedback", type === "feedback" ? id : null);
  if (issue) return <IssueBody issue={issue} />;
  if (run) return <RunBody run={run} />;
  if (pr) return <PullRequestBody pr={pr} />;
  if (item) return <FeedbackBody item={item} />;
  return (
    <p className="text-sm text-muted">
      This {OBJECT_LABEL[type].one.toLowerCase()} was deleted, or you do not have access to it.
    </p>
  );
}

/** Heading, then what can be done, then the facts. */
function Head({ status, title, actions }: { status: ReactNode; title: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <p className="flex items-center gap-1.5 text-sm font-medium">{status}</p>
      <h2 className="details-title break-words">{title}</h2>
      {actions && <div className="mt-3 flex flex-wrap items-center gap-1.5 empty:hidden">{actions}</div>}
    </>
  );
}
/** A button that runs a command from the command bar's list on this object, so both do exactly the same. */
function Act({
  command,
  target,
  children,
  main,
}: {
  command: string;
  target: ObjectRef;
  children: ReactNode;
  main?: boolean;
}) {
  const context: CommandContext = { targets: [target], path: "/" };
  return (
    <Button variant={main ? "primary" : "secondary"} size="sm" onClick={() => runCommand(command, context)}>
      {children}
    </Button>
  );
}

function Evidence({ evidence }: { evidence: Execution["evidence"] }) {
  return (
    <ul className="flex flex-col gap-1.5 pt-1">
      {EVIDENCE_LEVELS.map((level) => {
        const status = evidence[level];
        return (
          <li key={level} className="flex items-baseline justify-between gap-3 text-sm">
            <span className={status ? "" : "text-subtle"}>{EVIDENCE_LABEL[level]}</span>
            <span
              className={cn(
                "shrink-0 text-xs",
                level === "agent_report" && status !== "failed"
                  ? status
                    ? "text-agent"
                    : "text-subtle"
                  : ({
                      passed: "text-good",
                      failed: "text-bad",
                      running: "text-warn",
                      pending: "text-warn",
                      stale: "text-warn",
                    }[status as string] ?? "text-subtle"),
              )}
            >
              {evidenceWord(level, status)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function IssueBody({ issue }: { issue: Issue }) {
  const project = useRow("projects", issue.projectId);
  const assignee = useRow("users", issue.assigneeId);
  const run = useRow("executions", issue.latestExecutionId);
  const mayRun = useCan("executions.dispatch");
  const mayReview = useCan("executions.review");
  const mayEdit = useCan("issues.write");
  const target: ObjectRef = { type: "issue", id: issue.id };
  const busy = run !== undefined && isActiveExecution(run.state);
  return (
    <>
      <Head
        status={
          <>
            <StatusIcon status={issue.status} />
            <span>{ISSUE_STATUS_LABEL[issue.status]}</span>
            <span className="font-normal tabular-nums text-subtle">{issue.identifier}</span>
          </>
        }
        title={issue.title}
        actions={
          <>
            {mayRun && isOpenStatus(issue.status) && !busy && run?.state !== "ready" && (
              <Button variant="agent" size="sm" onClick={() => openResolve(issue.id)}>
                Resolve now
              </Button>
            )}
            {run?.state === "ready" && (
              <Act command="execution.review" target={{ type: "execution", id: run.id }} main>
                {mayReview ? "Review changes" : "See changes"}
              </Act>
            )}
            {mayEdit && (
              <>
                <Act command="issue.status" target={target}>
                  Change status
                </Act>
                <Act command="issue.assign" target={target}>
                  Assign
                </Act>
              </>
            )}
          </>
        }
      />
      <Facts
        items={[
          {
            label: "Priority",
            value: (
              <>
                <PriorityIcon priority={issue.priority} />
                {PRIORITY_LABEL[issue.priority]}
              </>
            ),
          },
          {
            label: "Severity",
            value: issue.severity ? (
              <>
                <SeverityIcon severity={issue.severity} />
                {SEVERITY_LABEL[issue.severity]}
              </>
            ) : (
              <None>Not set</None>
            ),
          },
          {
            label: "Assignee",
            value: assignee ? (
              <>
                <Avatar user={assignee} size={16} />
                {assignee.name}
              </>
            ) : (
              <None>Nobody</None>
            ),
          },
          {
            label: "Project",
            value: project ? <ObjectLink target={{ type: "project", id: project.id }} /> : <None>Deleted</None>,
          },
          {
            label: "Reported by customers",
            value: issue.feedbackCount > 0 ? plural(issue.feedbackCount, "time") : <None>No</None>,
          },
          ...(issue.occurrenceCount > 0 ? [{ label: "Error seen", value: plural(issue.occurrenceCount, "time") }] : []),
          ...(issue.dueDate ? [{ label: "Due", value: calendarDay(issue.dueDate) }] : []),
          { label: "Opened", value: <Time iso={issue.createdAt} /> },
          ...(issue.resolvedAt ? [{ label: "Resolved", value: <Time iso={issue.resolvedAt} /> }] : []),
        ]}
      />
      {issue.excerpt && (
        <Disclosure title="Description">
          <p className="pt-1 text-sm break-words text-pretty whitespace-pre-line text-muted">{issue.excerpt}</p>
        </Disclosure>
      )}
      {run && (
        <Disclosure title="Latest run">
          <RunSummary run={run} />
        </Disclosure>
      )}
    </>
  );
}
const None = ({ children }: { children: ReactNode }) => <span className="text-subtle">{children}</span>;
function RunSummary({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const ended = whyItEnded(run);
  return (
    <div className="flex flex-col gap-2 pt-1 text-sm">
      <div className="flex items-center gap-2">
        {agent && <AgentMark kind={agent.kind} />}
        <ObjectLink target={{ type: "execution", id: run.id }} mark={false}>
          {agent?.name ?? "Agent"}, run {run.number}
        </ObjectLink>
        <ExecutionState run={run} className="ml-auto" />
      </div>
      {isActiveExecution(run.state) && run.currentActivity && <p className="text-muted">{run.currentActivity}</p>}
      {ended && <p className={ended.className}>{ended.text}</p>}
      <p className="flex items-center gap-2 text-muted">
        <Strand evidence={run.evidence} />
        {provenLine(run)}
      </p>
    </div>
  );
}

function RunBody({ run }: { run: Execution }) {
  useReadReviewRequests(run.id);
  const agent = useRow("agents", run.agentId);
  const issue = useRow("issues", run.issueId);
  const repository = useRow("repositories", run.repositoryId);
  const pr = useRow("pullRequests", run.pullRequestId);
  const mayReview = useCan("executions.review");
  const mayRun = useCan("executions.dispatch");
  const { data: detail, isPending } = useApi("executions.get", { params: { id: run.id } });
  const target: ObjectRef = { type: "execution", id: run.id };
  const active = isActiveExecution(run.state);
  const asks = useDerived(
    ["executions"],
    () => isWaitingForAnswer(run, store.by("executions", "issueId", run.issueId)),
    [run],
  );
  return (
    <>
      <Head
        status={
          <>
            <ExecutionState run={run} className="text-sm" />
            <span className="font-normal tabular-nums text-subtle">Run {run.number}</span>
          </>
        }
        title={issue?.title ?? "The issue was deleted"}
        actions={
          <>
            {run.state === "ready" && (
              <Act command="execution.review" target={target} main>
                {mayReview ? "Review changes" : "See changes"}
              </Act>
            )}
            {mayRun && asks && (
              <Act command="execution.answer" target={target} main>
                Answer
              </Act>
            )}
            {mayRun && !active && run.state !== "ready" && !asks && issue && (
              <Button variant="agent" size="sm" onClick={() => openRunAgain(run)}>
                Run again
              </Button>
            )}
            {mayRun && run.state === "running" && (
              <Act command="execution.pause" target={target}>
                Pause
              </Act>
            )}
            {mayRun && run.state === "paused" && (
              <Act command="execution.resume" target={target}>
                Resume
              </Act>
            )}
            {mayRun && active && (
              <Act command="execution.cancel" target={target}>
                Cancel
              </Act>
            )}
          </>
        }
      />
      {active && (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted">
          <span
            aria-hidden="true"
            className={cn("size-1.5 shrink-0 rounded-full bg-agent", run.state === "running" && "hx-live")}
          />
          {run.currentActivity ?? "No activity reported yet"}
        </p>
      )}
      {run.failureReason && (
        <p className="mt-3 text-sm break-words text-pretty">
          <span className={cn("font-medium", needsAnswer(run) ? "text-warn" : "text-bad")}>
            {FAILURE_REASON_LABEL[run.failureReason]}
          </span>
          {run.failureDetail && (
            <span className="mt-1 block text-muted">
              {needsAnswer(run) ? whyItEnded(run)?.text : run.failureDetail}
            </span>
          )}
        </p>
      )}
      <Facts
        items={[
          {
            label: "Agent",
            value: (
              <>
                {agent && <AgentMark kind={agent.kind} />}
                {agent?.name ?? "Deleted"}
              </>
            ),
          },
          {
            label: "Issue",
            value: issue ? (
              <ObjectLink target={{ type: "issue", id: issue.id }}>{issue.identifier}</ObjectLink>
            ) : (
              <None>Deleted</None>
            ),
          },
          { label: "Repository", value: repository?.name ?? <None>Deleted</None> },
          ...(pr
            ? [
                {
                  label: "Pull request",
                  value: <ObjectLink target={{ type: "pull_request", id: pr.id }}>#{pr.number}</ObjectLink>,
                },
              ]
            : []),
          {
            label: "Changes",
            value:
              run.filesChanged > 0 ? (
                <>
                  {plural(run.filesChanged, "file")}
                  <DiffStat additions={run.additions} deletions={run.deletions} />
                </>
              ) : (
                <None>None</None>
              ),
          },
          {
            label: "Time",
            value: !run.startedAt ? (
              <None>Not started</None>
            ) : run.finishedAt ? (
              duration(Date.parse(run.finishedAt) - Date.parse(run.startedAt))
            ) : (
              <>
                Started <Time iso={run.startedAt} />
              </>
            ),
          },
          { label: "Cost", value: run.usage.costUsd === null ? <None>Not reported</None> : money(run.usage.costUsd) },
        ]}
      />
      <Disclosure title="What is proven">
        <span className="flex pt-1 pb-1">
          <Strand evidence={run.evidence} />
        </span>
        <Evidence evidence={run.evidence} />
      </Disclosure>
      {run.flags.length > 0 && (
        <Disclosure title={plural(run.flags.length, "warning")}>
          <ul className="flex flex-col gap-1 pt-1 text-sm text-warn">
            {run.flags.map((flag) => (
              <li key={flag}>{EXECUTION_FLAG_LABEL[flag]}</li>
            ))}
          </ul>
        </Disclosure>
      )}
      {(isPending || detail?.execution.agentSummary) && (
        <Disclosure title="What the agent says">
          <div className="pt-1 text-sm text-muted">
            {detail?.execution.agentSummary ? (
              <Markdown source={detail.execution.agentSummary} />
            ) : (
              <Skeleton lines={3} />
            )}
          </div>
        </Disclosure>
      )}
    </>
  );
}

function PullRequestBody({ pr }: { pr: PullRequest }) {
  const issue = useRow("issues", pr.issueId);
  const run = useRow("executions", pr.executionId);
  const repository = useRow("repositories", pr.repositoryId);
  return (
    <>
      <Head
        status={
          <>
            <PullRequestIcon state={pr.state} />
            <span>{{ draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" }[pr.state]}</span>
            <span className="font-normal tabular-nums text-subtle">
              {repository?.name} #{pr.number}
            </span>
          </>
        }
        title={pr.title}
        actions={
          <Button variant="primary" size="sm" asChild>
            <Link href={hrefFor({ type: "pull_request", id: pr.id })}>
              {pr.state === "open" && pr.review === "approved" ? "Open to merge" : "Open pull request"}
            </Link>
          </Button>
        }
      />
      <Facts
        items={[
          {
            label: "Review",
            value: pr.review ? (
              { approved: "Approved", changes_requested: "Changes requested", rejected: "Rejected" }[pr.review]
            ) : (
              <None>Not reviewed</None>
            ),
          },
          {
            label: "Checks",
            value: pr.checks ? evidenceWord("automated_tests", pr.checks) : <None>None reported</None>,
          },
          { label: "Author", value: pr.author.name },
          { label: "Into", value: <span className="font-mono text-xs">{pr.baseBranch}</span> },
          {
            label: "Changes",
            value: (
              <>
                {plural(pr.filesChanged, "file")}
                <DiffStat additions={pr.additions} deletions={pr.deletions} />
              </>
            ),
          },
          ...(issue
            ? [
                {
                  label: "Issue",
                  value: <ObjectLink target={{ type: "issue", id: issue.id }}>{issue.identifier}</ObjectLink>,
                },
              ]
            : []),
          { label: "Updated", value: <Time iso={pr.updatedAt} /> },
        ]}
      />
      {run && (
        <Disclosure title="The run behind it">
          <RunSummary run={run} />
        </Disclosure>
      )}
    </>
  );
}

function FeedbackBody({ item }: { item: Feedback }) {
  const customer = useRow("customers", item.customerId);
  const project = useRow("projects", item.projectId);
  const mayTriage = useCan("feedback.write");
  const mayCreate = useCan("issues.write");
  const { data: detail, error } = useApi("feedback.get", { params: { id: item.id } });
  const target: ObjectRef = { type: "feedback", id: item.id };
  return (
    <>
      <Head
        status={
          <>
            <FeedbackKindIcon kind={item.kind} />
            <span>
              {{ new: "Not looked at yet", linked: "Linked to an issue", dismissed: "Dismissed" }[item.status]}
            </span>
          </>
        }
        title={item.title}
        actions={
          item.status === "new" && (
            <>
              {mayCreate && (
                <Act command="feedback.issue" target={target} main>
                  Create an issue
                </Act>
              )}
              {mayTriage && (
                <>
                  <Act command="feedback.link" target={target}>
                    Link to issue
                  </Act>
                  <Act command="feedback.dismiss" target={target}>
                    Dismiss
                  </Act>
                </>
              )}
            </>
          )
        }
      />
      <Facts
        items={[
          {
            label: "From",
            value: customer ? (
              <ObjectLink target={{ type: "customer", id: customer.id }} mark={false} />
            ) : (
              <None>Anonymous</None>
            ),
          },
          { label: "Project", value: project?.name ?? <None>Deleted</None> },
          ...(item.issueId
            ? [{ label: "Issue", value: <ObjectLink target={{ type: "issue", id: item.issueId }} /> }]
            : []),
          ...(item.recordingId
            ? [
                {
                  label: "Recording",
                  value: <ObjectLink target={{ type: "recording", id: item.recordingId }}>Watch</ObjectLink>,
                },
              ]
            : []),
          ...(item.errorCount > 0 ? [{ label: "Errors captured", value: item.errorCount }] : []),
          { label: "Received", value: <Time iso={item.createdAt} /> },
        ]}
      />
      <Disclosure title="What they wrote">
        {/* The excerpt is in memory and the rest follows, so the text grows rather than appears. */}
        <p className="pt-1 text-sm break-words text-pretty whitespace-pre-line text-muted">
          {detail?.body || item.excerpt || (error ? "The text could not be loaded." : "No text.")}
        </p>
      </Disclosure>
    </>
  );
}
