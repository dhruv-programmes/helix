import { z } from "zod";

/* Issue lifecycle. Deliberately separate from the execution lifecycle in lifecycle.ts. */
export const ISSUE_STATUSES = ["triage", "backlog", "todo", "in_progress", "in_review", "resolved", "closed"] as const;
export const issueStatusSchema = z.enum(ISSUE_STATUSES);
export type IssueStatus = z.infer<typeof issueStatusSchema>;
export const OPEN_ISSUE_STATUSES: readonly IssueStatus[] = ["triage", "backlog", "todo", "in_progress", "in_review"];
export const isOpenStatus = (status: IssueStatus) => OPEN_ISSUE_STATUSES.includes(status);
export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  triage: "Triage",
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  resolved: "Resolved",
  closed: "Closed",
};

export const CLOSED_REASONS = ["wont_fix", "duplicate", "cannot_reproduce", "not_a_bug"] as const;
export const closedReasonSchema = z.enum(CLOSED_REASONS);
export type ClosedReason = z.infer<typeof closedReasonSchema>;

export const PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const;
export const prioritySchema = z.enum(PRIORITIES);
export type Priority = z.infer<typeof prioritySchema>;
export const PRIORITY_LABEL: Record<Priority, string> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "No priority",
};

export const SEVERITIES = ["critical", "major", "minor", "trivial"] as const;
export const severitySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof severitySchema>;
export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  major: "Major",
  minor: "Minor",
  trivial: "Trivial",
};

export const ISSUE_TYPES = ["bug", "feature", "task"] as const;
export const issueTypeSchema = z.enum(ISSUE_TYPES);
export type IssueType = z.infer<typeof issueTypeSchema>;

export const ROLES = ["owner", "admin", "member", "viewer"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const FEEDBACK_KINDS = ["bug", "feature", "general"] as const;
export const feedbackKindSchema = z.enum(FEEDBACK_KINDS);
export type FeedbackKind = z.infer<typeof feedbackKindSchema>;
/** The team's words. Customers choose between Problem, Idea and Other in the widget. */
export const FEEDBACK_KIND_LABEL: Record<FeedbackKind, string> = {
  bug: "Problem",
  feature: "Request",
  general: "Comment",
};

export const FEEDBACK_SOURCES = ["widget", "email", "api", "webhook", "manual"] as const;
export const feedbackSourceSchema = z.enum(FEEDBACK_SOURCES);
export type FeedbackSource = z.infer<typeof feedbackSourceSchema>;

/** new: nobody looked yet. linked: attached to an issue. dismissed: read, no action. */
export const FEEDBACK_STATUSES = ["new", "linked", "dismissed"] as const;
export const feedbackStatusSchema = z.enum(FEEDBACK_STATUSES);
export type FeedbackStatus = z.infer<typeof feedbackStatusSchema>;

export const AGENT_KINDS = ["claude_code", "codex", "cursor", "command"] as const;
export const agentKindSchema = z.enum(AGENT_KINDS);
export type AgentKind = z.infer<typeof agentKindSchema>;
export const AGENT_KIND_LABEL: Record<AgentKind, string> = {
  claude_code: "Claude Code",
  codex: "OpenAI Codex",
  cursor: "Cursor",
  command: "Custom command",
};

/** local: a runner on a machine someone sits at. cloud: a runner on a server, container or CI host you control. */
export const EXECUTION_ENVIRONMENTS = ["local", "cloud"] as const;
export const executionEnvironmentSchema = z.enum(EXECUTION_ENVIRONMENTS);
export type ExecutionEnvironment = z.infer<typeof executionEnvironmentSchema>;

export const REPOSITORY_PROVIDERS = ["github", "local"] as const;
export const repositoryProviderSchema = z.enum(REPOSITORY_PROVIDERS);
export type RepositoryProvider = z.infer<typeof repositoryProviderSchema>;

export const PULL_REQUEST_STATES = ["draft", "open", "merged", "closed"] as const;
export const pullRequestStateSchema = z.enum(PULL_REQUEST_STATES);
export type PullRequestState = z.infer<typeof pullRequestStateSchema>;

export const INTEGRATION_KINDS = ["github", "email", "ai"] as const;
export const integrationKindSchema = z.enum(INTEGRATION_KINDS);
export type IntegrationKind = z.infer<typeof integrationKindSchema>;

/** Everything that can be opened, previewed, linked, searched or mentioned. */
export const OBJECT_TYPES = [
  "issue",
  "project",
  "user",
  "customer",
  "feedback",
  "agent",
  "runner",
  "execution",
  "pull_request",
  "commit",
  "file",
  "document",
  "integration",
  "automation",
  "application",
  "repository",
  "label",
  "view",
  "recording",
  "error_group",
] as const;
export const objectTypeSchema = z.enum(OBJECT_TYPES);
export type ObjectType = z.infer<typeof objectTypeSchema>;

export const LINK_KINDS = ["mentions", "relates", "blocks", "duplicates", "implements"] as const;
export const linkKindSchema = z.enum(LINK_KINDS);
export type LinkKind = z.infer<typeof linkKindSchema>;

export const COMMENT_SUBJECTS = ["issue", "execution", "document", "feedback", "pull_request"] as const;
export const commentSubjectSchema = z.enum(COMMENT_SUBJECTS);
export type CommentSubject = z.infer<typeof commentSubjectSchema>;

export const DIAGNOSTIC_KINDS = ["console", "network", "exception", "interaction", "navigation"] as const;
export const diagnosticKindSchema = z.enum(DIAGNOSTIC_KINDS);
export type DiagnosticKind = z.infer<typeof diagnosticKindSchema>;
