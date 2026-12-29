import {
  EXECUTION_STATE_LABEL,
  type Execution,
  type FeedbackKind,
  ISSUE_STATUS_LABEL,
  type IssueStatus,
  type IssueType,
  needsAnswer,
  type ObjectType,
  PRIORITY_LABEL,
  type Priority,
  type PullRequestState,
  type ReviewDecision,
  type ExecutionState as RunState,
  SEVERITY_LABEL,
  type Severity,
} from "@helix/contracts";
import {
  AppWindow,
  Bookmark,
  Bot,
  Bug,
  Building2,
  CircleDot,
  FileCode2,
  FileText,
  FolderGit2,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Layers,
  Lightbulb,
  MessageSquareText,
  OctagonAlert,
  Play,
  Plug,
  Server,
  SquareCheck,
  Tag,
  User,
  Workflow,
  Zap,
} from "lucide-react";
import type { ComponentType } from "react";
import { cn } from "@/lib/utils.ts";

type IconProps = { className?: string | undefined };
const Svg = ({
  label,
  className,
  children,
}: {
  label: string;
  className?: string | undefined;
  children: React.ReactNode;
}) => (
  <svg viewBox="0 0 14 14" fill="none" role="img" aria-label={label} className={cn("size-3.5 shrink-0", className)}>
    {children}
  </svg>
);

/* Shape carries the meaning; colour repeats it. Each status is recognisable in greyscale. */
const STATUS_TONE: Record<IssueStatus, string> = {
  triage: "text-info",
  backlog: "text-subtle",
  todo: "text-muted",
  in_progress: "text-warn",
  in_review: "text-review",
  resolved: "text-good",
  closed: "text-subtle",
};
/** A pie from 12 o'clock, on a radius of 3.2. */
const pie = (fraction: number) => {
  const angle = fraction * Math.PI * 2;
  return `M7 7 V3.8 A3.2 3.2 0 ${fraction > 0.5 ? 1 : 0} 1 ${(7 + 3.2 * Math.sin(angle)).toFixed(3)} ${(7 - 3.2 * Math.cos(angle)).toFixed(3)} Z`;
};
export function StatusIcon({ status, className }: { status: IssueStatus } & IconProps) {
  return (
    <Svg label={ISSUE_STATUS_LABEL[status]} className={cn(STATUS_TONE[status], className)}>
      {status === "resolved" || status === "closed" ? (
        <>
          <circle cx="7" cy="7" r="6" fill="currentColor" />
          <path
            d={status === "resolved" ? "M4.4 7.2 6.2 9l3.5-3.9" : "M5 5l4 4M9 5 5 9"}
            stroke="var(--hx-surface)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <circle
            cx="7"
            cy="7"
            r="5.4"
            stroke="currentColor"
            strokeWidth="1.4"
            {...(status === "backlog" ? { strokeDasharray: "1.6 1.8" } : {})}
          />
          {status === "triage" && (
            <path d="M7 4.2v3.3M7 9.6v.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          )}
          {status === "in_progress" && <path d={pie(0.5)} fill="currentColor" />}
          {status === "in_review" && <path d={pie(0.78)} fill="currentColor" />}
        </>
      )}
    </Svg>
  );
}

export function PriorityIcon({ priority, className }: { priority: Priority } & IconProps) {
  const label = PRIORITY_LABEL[priority];
  if (priority === "urgent")
    return (
      <Svg label={label} className={cn("text-bad", className)}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor" />
        <path d="M7 3.8v3.7M7 10v.1" stroke="var(--hx-surface)" strokeWidth="1.7" strokeLinecap="round" />
      </Svg>
    );
  if (priority === "none")
    return (
      <Svg label={label} className={cn("text-faint", className)}>
        <path d="M2.5 7h1M6.5 7h1M10.5 7h1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </Svg>
    );
  const level = { high: 3, medium: 2, low: 1 }[priority];
  return (
    <Svg label={label} className={cn("text-muted", className)}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={1.5 + i * 4}
          y={9 - i * 3}
          width="3"
          height={3.5 + i * 3}
          rx="1"
          fill="currentColor"
          opacity={i < level ? 1 : 0.25}
        />
      ))}
    </Svg>
  );
}

const SEVERITY_TONE: Record<Severity, string> = {
  critical: "text-bad",
  major: "text-warn",
  minor: "text-muted",
  trivial: "text-subtle",
};
export function SeverityIcon({ severity, className }: { severity: Severity } & IconProps) {
  const filled = severity === "critical" || severity === "major";
  return (
    <Svg label={`${SEVERITY_LABEL[severity]} severity`} className={cn(SEVERITY_TONE[severity], className)}>
      <path
        d="M7 1.6 13 12H1Z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      {severity !== "trivial" && (
        <path
          d="M7 5.4v3M7 10.2v.1"
          stroke={filled ? "var(--hx-surface)" : "currentColor"}
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      )}
    </Svg>
  );
}

/** Finished, and waiting for a person: sent back by a reviewer, or ended with a question. Not states of the run itself. */
type RunGlyph = RunState | "sent_back" | "needs_answer";
const NEEDS_ANSWER = "Needs an answer";
const EXECUTION_TONE: Record<RunGlyph, string> = {
  sent_back: "text-warn",
  needs_answer: "text-warn",
  queued: "text-subtle",
  preparing: "text-agent",
  running: "text-agent",
  paused: "text-warn",
  verifying: "text-agent",
  ready: "text-review",
  completed: "text-good",
  failed: "text-bad",
  canceled: "text-subtle",
};
/** What a run is doing. "Completed" means a person approved it, never that the agent said so. */
export function ExecutionIcon({ state, className }: { state: RunGlyph } & IconProps) {
  const live = state === "preparing" || state === "running" || state === "verifying";
  return (
    <Svg
      label={
        state === "sent_back"
          ? REVIEWED.changes_requested.label
          : state === "needs_answer"
            ? NEEDS_ANSWER
            : EXECUTION_STATE_LABEL[state]
      }
      className={cn(EXECUTION_TONE[state], className)}
    >
      <path
        d="M7 .9 12.3 4v6L7 13.1 1.7 10V4Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
        {...(state === "queued" ? { strokeDasharray: "1.8 1.8" } : {})}
        fill={state === "completed" || state === "failed" ? "currentColor" : "none"}
      />
      {live && <circle cx="7" cy="7" r="2.3" fill="currentColor" className="hx-live" />}
      {state === "paused" && (
        <path d="M5.7 5v4M8.3 5v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      )}
      {state === "sent_back" && (
        <path
          d="M6 4.6 4.4 6.2 6 7.8M4.6 6.2h3.1a1.6 1.6 0 0 1 0 3.2H6.4"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {state === "needs_answer" && (
        <path
          d="M5.5 5.7a1.5 1.5 0 1 1 2.3 1.3c-.5.3-.8.6-.8 1.1M7 9.9v.1"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {state === "ready" && <circle cx="7" cy="7" r="2.3" fill="currentColor" />}
      {state === "completed" && (
        <path
          d="M4.6 7.2 6.3 8.9l3.2-3.6"
          stroke="var(--hx-surface)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {state === "failed" && (
        <path d="M5.2 5.2l3.6 3.6M8.8 5.2 5.2 8.8" stroke="var(--hx-surface)" strokeWidth="1.5" strokeLinecap="round" />
      )}
      {state === "canceled" && <path d="M4.8 7h4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
    </Svg>
  );
}
export const executionTone = (state: RunState) => EXECUTION_TONE[state];
const REVIEWED: Record<ReviewDecision, { label: string; icon: RunGlyph; tone: string }> = {
  approved: { label: "Approved", icon: "completed", tone: "text-good" },
  changes_requested: { label: "Changes requested", icon: "sent_back", tone: "text-warn" },
  rejected: { label: "Rejected", icon: "canceled", tone: "text-bad" },
};
/**
 * Where a run stands. A run that was rejected or sent back is "completed" too, and that word with a green mark reads as
 * a success, so what the reviewer decided is shown instead. In the same way a question is not a failure.
 */
export function ExecutionState({
  run,
  className,
  labelClassName,
}: {
  run: Pick<Execution, "state" | "review" | "failureReason">;
  className?: string;
  /** For rows that show the words only where there is room. */
  labelClassName?: string;
}) {
  const { label, icon, tone } =
    run.review && run.state === "completed"
      ? REVIEWED[run.review]
      : needsAnswer(run)
        ? { label: NEEDS_ANSWER, icon: "needs_answer" as const, tone: EXECUTION_TONE.needs_answer }
        : { label: EXECUTION_STATE_LABEL[run.state], icon: run.state, tone: EXECUTION_TONE[run.state] };
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium", tone, className)}>
      <span aria-hidden className="contents">
        <ExecutionIcon state={icon} className={tone} />
      </span>
      <span className={labelClassName}>{label}</span>
    </span>
  );
}

const TYPE_ICON: Record<IssueType, ComponentType<IconProps>> = { bug: Bug, feature: Lightbulb, task: SquareCheck };
export const IssueTypeIcon = ({ type, className }: { type: IssueType } & IconProps) => {
  const Icon = TYPE_ICON[type];
  return <Icon className={cn("size-3.5 shrink-0 text-subtle", className)} />;
};
const KIND_ICON: Record<FeedbackKind, ComponentType<IconProps>> = {
  bug: Bug,
  feature: Lightbulb,
  general: MessageSquareText,
};
export const FeedbackKindIcon = ({ kind, className }: { kind: FeedbackKind } & IconProps) => {
  const Icon = KIND_ICON[kind];
  return <Icon className={cn("size-3.5 shrink-0 text-subtle", className)} />;
};
const PR: Record<PullRequestState, { Icon: ComponentType<IconProps>; tone: string; label: string }> = {
  draft: { Icon: GitPullRequestDraft, tone: "text-subtle", label: "Draft" },
  open: { Icon: GitPullRequest, tone: "text-good", label: "Open" },
  merged: { Icon: GitMerge, tone: "text-review", label: "Merged" },
  closed: { Icon: GitPullRequestClosed, tone: "text-bad", label: "Closed" },
};
export function PullRequestIcon({ state, className }: { state: PullRequestState } & IconProps) {
  const { Icon, tone, label } = PR[state];
  return (
    <span role="img" aria-label={`${label} pull request`} className={cn("inline-flex", tone)}>
      <Icon className={cn("size-3.5 shrink-0", className)} />
    </span>
  );
}

export const OBJECT_ICON: Record<ObjectType, ComponentType<IconProps>> = {
  issue: CircleDot,
  project: Layers,
  user: User,
  customer: Building2,
  feedback: MessageSquareText,
  agent: Bot,
  runner: Server,
  execution: Zap,
  pull_request: GitPullRequest,
  commit: GitCommitHorizontal,
  file: FileCode2,
  document: FileText,
  integration: Plug,
  automation: Workflow,
  application: AppWindow,
  repository: FolderGit2,
  label: Tag,
  view: Bookmark,
  recording: Play,
  error_group: OctagonAlert,
};
