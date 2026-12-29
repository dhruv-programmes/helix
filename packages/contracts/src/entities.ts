import { z } from "zod";
import {
  agentKindSchema,
  closedReasonSchema,
  commentSubjectSchema,
  diagnosticKindSchema,
  executionEnvironmentSchema,
  feedbackKindSchema,
  feedbackSourceSchema,
  feedbackStatusSchema,
  integrationKindSchema,
  issueStatusSchema,
  issueTypeSchema,
  linkKindSchema,
  objectTypeSchema,
  prioritySchema,
  pullRequestStateSchema,
  repositoryProviderSchema,
  roleSchema,
  severitySchema,
} from "./enums.ts";
import {
  evidenceLevelSchema,
  evidenceSourceSchema,
  evidenceStatusSchema,
  executionFlagSchema,
  executionStateSchema,
  failureReasonSchema,
  reviewDecisionSchema,
} from "./lifecycle.ts";
import { agentPermissionsSchema, executionLimitsSchema } from "./permissions.ts";

/* Conventions: timestamps are ISO-8601 UTC strings; nullable means "known to be empty". */
const id = z.string();
const ts = z.string();
const nts = z.string().nullable();
const count = z.number().int().nonnegative();
const json = z.record(z.string(), z.unknown());

/** Who did something. Agents, customers and automations act too, not only users. */
export const actorSchema = z.object({
  type: z.enum(["user", "agent", "customer", "automation", "integration", "system"]),
  id: z.string().nullable(),
  name: z.string(),
});
export type Actor = z.infer<typeof actorSchema>;

export const userSchema = z.object({
  id,
  name: z.string(),
  email: z.string(),
  role: roleSchema,
  /** 0-359. Avatars are drawn from initials and this hue, so no image service is needed. */
  hue: z.number().int(),
  active: z.boolean(),
  createdAt: ts,
});
export type User = z.infer<typeof userSchema>;

export const workspaceSchema = z.object({
  id,
  slug: z.string(),
  name: z.string(),
  isDemo: z.boolean(),
  settings: z.object({
    retention: z.object({
      recordingsDays: z.number().int().min(1).max(3650),
      diagnosticsDays: z.number().int().min(1).max(3650),
      executionLogsDays: z.number().int().min(1).max(3650),
      auditDays: z.number().int().min(30).max(3650),
    }),
    /** Move issues to In progress / In review as their execution moves. Off by default: lifecycles stay separate. */
    syncIssueStatus: z.boolean(),
    /** Approving while HELIX's own checks are failing or missing takes an explicit, recorded confirmation. */
    requirePassingChecks: z.boolean(),
  }),
  createdAt: ts,
});
export type Workspace = z.infer<typeof workspaceSchema>;
export const DEFAULT_WORKSPACE_SETTINGS: Workspace["settings"] = {
  retention: { recordingsDays: 30, diagnosticsDays: 90, executionLogsDays: 180, auditDays: 365 },
  syncIssueStatus: false,
  requirePassingChecks: true,
};

export const projectSchema = z.object({
  id,
  key: z.string(),
  name: z.string(),
  description: z.string(),
  hue: z.number().int(),
  leadId: z.string().nullable(),
  archivedAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Project = z.infer<typeof projectSchema>;

export const repositoryConfigSchema = z.object({
  /** Run once in a fresh checkout, e.g. "pnpm install --frozen-lockfile". */
  setupCommand: z.string().max(1000).nullable(),
  testCommand: z.string().max(1000).nullable(),
  buildCommand: z.string().max(1000).nullable(),
  lintCommand: z.string().max(1000).nullable(),
  /** Browser check, e.g. "pnpm playwright test". */
  browserCommand: z.string().max(1000).nullable(),
  /** Extra guidance given to every agent working here. */
  instructions: z.string().max(20_000),
  /** Globs agents may never change, whatever the execution allows. */
  protectedPaths: z.array(z.string().max(200)).max(100),
  commandTimeoutMinutes: z.number().int().min(1).max(120),
});
export type RepositoryConfig = z.infer<typeof repositoryConfigSchema>;
export const DEFAULT_REPOSITORY_CONFIG: RepositoryConfig = {
  setupCommand: null,
  testCommand: null,
  buildCommand: null,
  lintCommand: null,
  browserCommand: null,
  instructions: "",
  protectedPaths: [],
  commandTimeoutMinutes: 15,
};

export const repositorySchema = z.object({
  id,
  projectId: id,
  provider: repositoryProviderSchema,
  /** "owner/name" for GitHub, a display name for local repositories. */
  name: z.string(),
  /** Clone URL for GitHub; absolute path on the runner's machine for local. */
  location: z.string(),
  defaultBranch: z.string(),
  config: repositoryConfigSchema,
  createdAt: ts,
  updatedAt: ts,
});
export type Repository = z.infer<typeof repositorySchema>;

export const widgetConfigSchema = z.object({
  /** Empty means any origin may submit. HELIX shows a warning while that is so. */
  allowedOrigins: z.array(z.string().max(300)).max(50),
  kinds: z.array(feedbackKindSchema).min(1),
  position: z.enum(["bottom-right", "bottom-left"]),
  launcherLabel: z.string().max(40),
  theme: z.enum(["auto", "light", "dark"]),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  screenshots: z.boolean(),
  attachments: z.boolean(),
  /** off: never. ask: the person opts in when reporting. always: record a rolling buffer, sent only with a report. */
  recording: z.enum(["off", "ask", "always"]),
  captureConsole: z.boolean(),
  captureNetwork: z.boolean(),
  captureExceptions: z.boolean(),
  askEmail: z.enum(["off", "optional", "required"]),
  privacy: z.object({
    maskAllText: z.boolean(),
    /** Inputs are always masked; this cannot be turned off. */
    maskInputs: z.literal(true),
    maskSelectors: z.array(z.string().max(200)).max(50),
    blockSelectors: z.array(z.string().max(200)).max(50),
    /** Query strings are dropped from captured URLs unless listed here. */
    keepQueryParams: z.array(z.string().max(100)).max(50),
    notice: z.string().max(500),
  }),
  customFields: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        label: z.string().min(1).max(60),
        type: z.enum(["text", "select", "checkbox"]),
        options: z.array(z.string().max(80)).max(30),
        required: z.boolean(),
      }),
    )
    .max(10),
});
export type WidgetConfig = z.infer<typeof widgetConfigSchema>;
export const DEFAULT_WIDGET_CONFIG: WidgetConfig = {
  allowedOrigins: [],
  kinds: ["bug", "feature", "general"],
  position: "bottom-right",
  launcherLabel: "Feedback",
  theme: "auto",
  accent: "#2563eb",
  screenshots: true,
  attachments: true,
  recording: "ask",
  captureConsole: true,
  captureNetwork: true,
  captureExceptions: true,
  askEmail: "optional",
  privacy: {
    maskAllText: false,
    maskInputs: true,
    maskSelectors: [],
    blockSelectors: [],
    keepQueryParams: [],
    notice: "Your report includes page details to help us fix the problem.",
  },
  customFields: [],
};

export const applicationSchema = z.object({
  id,
  projectId: id,
  name: z.string(),
  environment: z.string(),
  /** Public by design: it can only submit feedback and diagnostics. */
  ingestKey: z.string(),
  widget: widgetConfigSchema,
  lastEventAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Application = z.infer<typeof applicationSchema>;

export const labelSchema = z.object({ id, name: z.string(), hue: z.number().int(), createdAt: ts });
export type Label = z.infer<typeof labelSchema>;

export const environmentInfoSchema = z.object({
  environment: z.string().nullable(),
  release: z.string().nullable(),
  url: z.string().nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  device: z.string().nullable(),
  viewport: z.string().nullable(),
  locale: z.string().nullable(),
});
export type EnvironmentInfo = z.infer<typeof environmentInfoSchema>;

/** The row every list, board, search result and preview uses. The long description is fetched separately. */
export const issueSchema = z.object({
  id,
  projectId: id,
  number: z.number().int(),
  /** "HEL-42". Stable once assigned. */
  identifier: z.string(),
  title: z.string(),
  /** First ~240 characters of the description as plain text, for previews and search. */
  excerpt: z.string(),
  type: issueTypeSchema,
  status: issueStatusSchema,
  closedReason: closedReasonSchema.nullable(),
  priority: prioritySchema,
  severity: severitySchema.nullable(),
  reporter: actorSchema,
  assigneeId: z.string().nullable(),
  labelIds: z.array(z.string()),
  parentId: z.string().nullable(),
  duplicateOfId: z.string().nullable(),
  environment: z.string().nullable(),
  dueDate: nts,
  /** Position within a board column. Fractional, so a move writes one row. */
  sortOrder: z.number(),
  commentCount: count,
  feedbackCount: count,
  occurrenceCount: count,
  reopenedCount: count,
  latestExecutionId: z.string().nullable(),
  createdAt: ts,
  updatedAt: ts,
  resolvedAt: nts,
});
export type Issue = z.infer<typeof issueSchema>;

export const issueDetailSchema = issueSchema.extend({
  description: z.string(),
  environmentInfo: environmentInfoSchema.nullable(),
});
export type IssueDetail = z.infer<typeof issueDetailSchema>;

export const commentSchema = z.object({
  id,
  subjectType: commentSubjectSchema,
  subjectId: id,
  author: actorSchema,
  body: z.string(),
  /** Set for review comments placed on a line of a diff. */
  anchor: z
    .object({ path: z.string(), line: z.number().int(), side: z.enum(["old", "new"]), sha: z.string() })
    .nullable(),
  /** Where it was written, when that was not in HELIX. */
  externalUrl: z.string().nullable(),
  resolvedAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Comment = z.infer<typeof commentSchema>;

export const linkSchema = z.object({
  id,
  sourceType: objectTypeSchema,
  sourceId: id,
  targetType: objectTypeSchema,
  targetId: id,
  kind: linkKindSchema,
  createdAt: ts,
});
export type Link = z.infer<typeof linkSchema>;

export const activitySchema = z.object({
  id,
  subjectType: objectTypeSchema,
  subjectId: id,
  projectId: z.string().nullable(),
  actor: actorSchema,
  /** Dotted past-tense verb: "issue.created", "issue.status_changed", "execution.dispatched". */
  verb: z.string(),
  data: json,
  createdAt: ts,
});
export type Activity = z.infer<typeof activitySchema>;

export const customerSchema = z.object({
  id,
  externalId: z.string().nullable(),
  name: z.string(),
  email: z.string().nullable(),
  company: z.string().nullable(),
  plan: z.string().nullable(),
  /** Yearly value in whole currency units, when the team records it. Used to weigh feedback beyond a vote count. */
  value: z.number().nullable(),
  feedbackCount: count,
  lastSeenAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Customer = z.infer<typeof customerSchema>;

export const feedbackSchema = z.object({
  id,
  projectId: id,
  applicationId: z.string().nullable(),
  customerId: z.string().nullable(),
  source: feedbackSourceSchema,
  kind: feedbackKindSchema,
  status: feedbackStatusSchema,
  title: z.string(),
  excerpt: z.string(),
  issueId: z.string().nullable(),
  recordingId: z.string().nullable(),
  attachmentCount: count,
  errorCount: count,
  /** When the customer was last told about progress on this. */
  notifiedAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Feedback = z.infer<typeof feedbackSchema>;

export const attachmentSchema = z.object({
  id,
  /** "draft": uploaded by the person with this id, for a text that is not saved yet. Nobody else can open it. */
  subjectType: z.enum(["issue", "feedback", "comment", "document", "draft"]),
  subjectId: id,
  kind: z.enum(["screenshot", "file"]),
  filename: z.string(),
  mime: z.string(),
  size: count,
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** Same-origin, authenticated. */
  url: z.string(),
  createdAt: ts,
});
export type Attachment = z.infer<typeof attachmentSchema>;

export const feedbackDetailSchema = feedbackSchema.extend({
  body: z.string(),
  environmentInfo: environmentInfoSchema.nullable(),
  customFields: z.record(z.string(), z.union([z.string(), z.boolean()])),
  attachments: z.array(attachmentSchema),
});
export type FeedbackDetail = z.infer<typeof feedbackDetailSchema>;

export const diagnosticSchema = z.object({
  id,
  kind: diagnosticKindSchema,
  level: z.enum(["debug", "info", "warn", "error"]),
  message: z.string(),
  data: json,
  at: ts,
  /** Milliseconds from the start of the recording, when there is one. */
  offsetMs: z.number().int().nullable(),
});
export type Diagnostic = z.infer<typeof diagnosticSchema>;

export const recordingSchema = z.object({
  id,
  projectId: id,
  applicationId: id,
  customerId: z.string().nullable(),
  startedAt: ts,
  durationMs: count,
  sizeBytes: count,
  chunkCount: count,
  url: z.string().nullable(),
  environmentInfo: environmentInfoSchema.nullable(),
  expiresAt: ts,
});
export type Recording = z.infer<typeof recordingSchema>;

export const errorGroupSchema = z.object({
  id,
  projectId: id,
  applicationId: id,
  fingerprint: z.string(),
  title: z.string(),
  culprit: z.string().nullable(),
  count: count,
  firstSeenAt: ts,
  lastSeenAt: ts,
  issueId: z.string().nullable(),
  ignoredAt: nts,
});
export type ErrorGroup = z.infer<typeof errorGroupSchema>;

export const agentSchema = z.object({
  id,
  name: z.string(),
  kind: agentKindSchema,
  model: z.string().nullable(),
  /** For `command` agents: argv, with {prompt_file} and {workdir} placeholders. Never run through a shell. */
  command: z.array(z.string().max(1000)).max(50),
  instructions: z.string(),
  permissions: agentPermissionsSchema,
  limits: executionLimitsSchema,
  enabled: z.boolean(),
  createdAt: ts,
  updatedAt: ts,
});
export type Agent = z.infer<typeof agentSchema>;

export const runnerCapabilitySchema = z.object({
  kind: agentKindSchema,
  available: z.boolean(),
  version: z.string().nullable(),
  /** Why it is unavailable, or a caveat worth showing. */
  note: z.string().nullable(),
});
export const runnerSchema = z.object({
  id,
  name: z.string(),
  environment: executionEnvironmentSchema,
  online: z.boolean(),
  lastSeenAt: nts,
  version: z.string().nullable(),
  platform: z.string().nullable(),
  capabilities: z.array(runnerCapabilitySchema),
  maxConcurrency: z.number().int(),
  activeCount: count,
  createdAt: ts,
});
export type Runner = z.infer<typeof runnerSchema>;

export const executionUsageSchema = z.object({
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
  /** As reported by the agent CLI. Null when it does not report cost; never estimated. */
  costUsd: z.number().nullable(),
  turns: count.nullable(),
  toolCalls: count,
});
export type ExecutionUsage = z.infer<typeof executionUsageSchema>;

export const evidenceSummarySchema = z.record(evidenceLevelSchema, evidenceStatusSchema.nullable());
export type EvidenceSummary = z.infer<typeof evidenceSummarySchema>;

export const executionSchema = z.object({
  id,
  number: z.number().int(),
  issueId: id,
  projectId: id,
  repositoryId: id,
  agentId: id,
  runnerId: z.string().nullable(),
  environment: executionEnvironmentSchema,
  state: executionStateSchema,
  /** One line describing what is happening right now, taken from the latest real event. Null when nothing is known. */
  currentActivity: z.string().nullable(),
  failureReason: failureReasonSchema.nullable(),
  failureDetail: z.string().nullable(),
  review: reviewDecisionSchema.nullable(),
  reviewedBy: z.string().nullable(),
  reviewedAt: nts,
  baseBranch: z.string(),
  baseSha: z.string().nullable(),
  headBranch: z.string().nullable(),
  headSha: z.string().nullable(),
  filesChanged: count,
  additions: count,
  deletions: count,
  usage: executionUsageSchema,
  flags: z.array(executionFlagSchema),
  evidence: evidenceSummarySchema,
  pullRequestId: z.string().nullable(),
  /** The run this one retries or follows up on. */
  previousExecutionId: z.string().nullable(),
  createdBy: actorSchema,
  createdAt: ts,
  startedAt: nts,
  finishedAt: nts,
  updatedAt: ts,
});
export type Execution = z.infer<typeof executionSchema>;

export const executionDetailSchema = executionSchema.extend({
  instructions: z.string(),
  permissions: agentPermissionsSchema,
  limits: executionLimitsSchema,
  /** The agent's own closing message. Always shown as a claim. */
  agentSummary: z.string().nullable(),
});
export type ExecutionDetail = z.infer<typeof executionDetailSchema>;

export const EXECUTION_EVENT_KINDS = [
  "state",
  "message",
  "tool",
  "command",
  "file",
  "check",
  "log",
  "error",
  "usage",
  "review",
] as const;
export const executionEventSchema = z.object({
  seq: z.number().int(),
  kind: z.enum(EXECUTION_EVENT_KINDS),
  level: z.enum(["info", "success", "warn", "error"]),
  title: z.string(),
  /** Command output, tool input, message text. Redacted and size-capped by the runner. */
  detail: z.string().nullable(),
  data: json,
  at: ts,
});
export type ExecutionEvent = z.infer<typeof executionEventSchema>;

export const changedFileSchema = z.object({
  path: z.string(),
  oldPath: z.string().nullable(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  additions: count,
  deletions: count,
  binary: z.boolean(),
  isTest: z.boolean(),
  /** Outside the paths this execution was allowed to touch. */
  outOfScope: z.boolean(),
  /** Unified diff for this file. Null when binary or too large; `truncated` says which. */
  patch: z.string().nullable(),
  truncated: z.boolean(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

export const commitSchema = z.object({
  sha: z.string(),
  message: z.string(),
  author: z.string(),
  committedAt: ts,
});
export type Commit = z.infer<typeof commitSchema>;

export const checkResultSchema = z.object({
  name: z.string(),
  kind: z.enum(["setup", "test", "build", "lint", "browser", "regression", "external"]),
  command: z.string().nullable(),
  status: evidenceStatusSchema,
  exitCode: z.number().int().nullable(),
  durationMs: count.nullable(),
  /** Tail of the output, redacted. */
  output: z.string().nullable(),
  /** The same check on the base commit, so a failure that was already there is not blamed on the change. */
  baseline: evidenceStatusSchema.nullable(),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

export const verificationSchema = z.object({
  id,
  executionId: id,
  issueId: id,
  level: evidenceLevelSchema,
  status: evidenceStatusSchema,
  source: evidenceSourceSchema,
  actor: actorSchema,
  headSha: z.string().nullable(),
  summary: z.string(),
  checks: z.array(checkResultSchema),
  startedAt: nts,
  finishedAt: nts,
  createdAt: ts,
});
export type Verification = z.infer<typeof verificationSchema>;

export const pullRequestSchema = z.object({
  id,
  projectId: id,
  repositoryId: id,
  executionId: z.string().nullable(),
  issueId: z.string().nullable(),
  provider: repositoryProviderSchema,
  number: z.number().int(),
  title: z.string(),
  state: pullRequestStateSchema,
  url: z.string().nullable(),
  author: actorSchema,
  headBranch: z.string(),
  baseBranch: z.string(),
  headSha: z.string().nullable(),
  additions: count,
  deletions: count,
  filesChanged: count,
  checks: evidenceStatusSchema.nullable(),
  review: reviewDecisionSchema.nullable(),
  /**
   * Names of the people on GitHub whose request for changes is still open, also when it was about an earlier commit.
   * `review` is "approved" all the same when somebody approved the current commit in HELIX after they asked.
   */
  changesRequestedBy: z.array(z.string()),
  /** Set while a runner is merging a local repository. The state changes only when it reports the merge commit. */
  mergeRequestedAt: nts,
  mergedAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type PullRequest = z.infer<typeof pullRequestSchema>;

export const documentSchema = z.object({
  id,
  projectId: z.string().nullable(),
  parentId: z.string().nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  excerpt: z.string(),
  sortOrder: z.number(),
  updatedBy: actorSchema,
  archivedAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Document = z.infer<typeof documentSchema>;
/** Markdown is the stored form: agents, search, export and the editor all read the same text. */
export const documentDetailSchema = documentSchema.extend({ body: z.string(), version: z.number().int() });
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

export const viewDisplaySchema = z.object({
  layout: z.enum(["list", "board"]),
  groupBy: z.enum(["none", "status", "priority", "severity", "assignee", "project", "label"]),
  sortBy: z.enum(["priority", "updated", "created", "status", "manual", "severity", "due"]),
  sortDir: z.enum(["asc", "desc"]),
  columns: z.array(
    z.enum([
      "priority",
      "identifier",
      "status",
      "labels",
      "project",
      "assignee",
      "execution",
      "updated",
      "created",
      "severity",
      "feedback",
    ]),
  ),
  showEmptyGroups: z.boolean(),
});
export type ViewDisplay = z.infer<typeof viewDisplaySchema>;
export const DEFAULT_VIEW_DISPLAY: ViewDisplay = {
  layout: "list",
  groupBy: "status",
  sortBy: "priority",
  sortDir: "desc",
  columns: ["priority", "identifier", "status", "labels", "project", "execution", "feedback", "assignee", "updated"],
  showEmptyGroups: false,
};
export const savedViewSchema = z.object({
  id,
  name: z.string(),
  /** Search grammar, e.g. "is:open priority:urgent,high -label:wontfix". See @helix/search. */
  query: z.string(),
  display: viewDisplaySchema,
  shared: z.boolean(),
  ownerId: id,
  createdAt: ts,
  updatedAt: ts,
});
export type SavedView = z.infer<typeof savedViewSchema>;

export const notificationSchema = z.object({
  id,
  kind: z.enum([
    "mention",
    "assigned",
    "comment",
    "review_requested",
    "execution_failed",
    "execution_ready",
    "feedback",
    "status",
    "system",
  ]),
  title: z.string(),
  body: z.string(),
  subjectType: objectTypeSchema,
  subjectId: id,
  actor: actorSchema,
  readAt: nts,
  archivedAt: nts,
  snoozedUntil: nts,
  createdAt: ts,
});
export type Notification = z.infer<typeof notificationSchema>;

export const integrationSchema = z.object({
  id,
  kind: integrationKindSchema,
  name: z.string(),
  status: z.enum(["connected", "error", "disabled"]),
  /** Never contains a secret. `hasSecret` says whether one is stored. */
  config: json,
  hasSecret: z.boolean(),
  /** Plain-language list of what this connection lets HELIX do, as granted, e.g. "Open pull requests". */
  permissions: z.array(z.object({ label: z.string(), granted: z.boolean() })),
  lastCheckedAt: nts,
  lastError: z.string().nullable(),
  createdAt: ts,
  updatedAt: ts,
});
export type Integration = z.infer<typeof integrationSchema>;

export const WEBHOOK_EVENTS = [
  "issue.created",
  "issue.updated",
  "issue.resolved",
  "feedback.created",
  "execution.started",
  "execution.ready",
  "execution.failed",
  "execution.reviewed",
  "pull_request.merged",
  "error_group.created",
] as const;
export const webhookSchema = z.object({
  id,
  url: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  enabled: z.boolean(),
  lastDeliveryAt: nts,
  lastStatus: z.number().int().nullable(),
  failureCount: count,
  createdAt: ts,
});
export type Webhook = z.infer<typeof webhookSchema>;
export const webhookDeliverySchema = z.object({
  id,
  webhookId: id,
  event: z.string(),
  status: z.enum(["pending", "delivered", "failed"]),
  attempts: count,
  responseStatus: z.number().int().nullable(),
  error: z.string().nullable(),
  createdAt: ts,
  deliveredAt: nts,
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;

export const AUTOMATION_TRIGGERS = [
  "issue.created",
  "issue.status_changed",
  "issue.priority_changed",
  "feedback.created",
  "error_group.created",
  "error_group.spiked",
  "execution.ready",
  "execution.failed",
  "execution.approved",
  "pull_request.merged",
] as const;
export const automationConditionSchema = z.object({
  /** Dotted path into the trigger's payload: "issue.priority", "feedback.kind", "customer.plan". */
  field: z.string().min(1).max(100),
  op: z.enum(["is", "is_not", "in", "contains", "gt", "lt", "exists"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
});
export const automationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_status"), status: issueStatusSchema }),
  z.object({ type: z.literal("set_priority"), priority: prioritySchema }),
  z.object({ type: z.literal("assign"), userId: z.string().nullable() }),
  z.object({ type: z.literal("add_label"), labelId: z.string() }),
  z.object({ type: z.literal("add_comment"), body: z.string().min(1).max(5000) }),
  z.object({ type: z.literal("create_issue"), projectId: z.string().nullable() }),
  /** Dispatches with the agent's default permissions. Never approves or merges. */
  z.object({ type: z.literal("dispatch_agent"), agentId: z.string(), environment: executionEnvironmentSchema }),
  z.object({ type: z.literal("notify"), userIds: z.array(z.string()).max(50), message: z.string().max(500) }),
]);
export type AutomationCondition = z.infer<typeof automationConditionSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export const automationSchema = z.object({
  id,
  name: z.string(),
  projectId: z.string().nullable(),
  enabled: z.boolean(),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: z.array(automationConditionSchema),
  actions: z.array(automationActionSchema),
  runCount: count,
  lastRunAt: nts,
  createdAt: ts,
  updatedAt: ts,
});
export type Automation = z.infer<typeof automationSchema>;
export const automationRunSchema = z.object({
  id,
  automationId: id,
  status: z.enum(["succeeded", "skipped", "failed"]),
  subjectType: objectTypeSchema,
  subjectId: id,
  detail: z.string(),
  createdAt: ts,
});
export type AutomationRun = z.infer<typeof automationRunSchema>;

export const apiTokenSchema = z.object({
  id,
  name: z.string(),
  kind: z.enum(["api", "runner"]),
  scopes: z.array(z.string()),
  createdBy: z.string().nullable(),
  lastUsedAt: nts,
  expiresAt: nts,
  createdAt: ts,
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const auditEntrySchema = z.object({
  id,
  actor: actorSchema,
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ip: z.string().nullable(),
  data: json,
  createdAt: ts,
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const inviteSchema = z.object({ id, email: z.string(), role: roleSchema, expiresAt: ts, createdAt: ts });
export type Invite = z.infer<typeof inviteSchema>;

export const favoriteSchema = z.object({ type: objectTypeSchema, id: z.string() });
export const preferencesSchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
  density: z.enum(["comfortable", "compact"]),
  /** The colour that marks agent activity. */
  accent: z.enum(["blue", "violet", "teal", "amber"]),
  sidebar: z.object({ width: z.number().int().min(180).max(400), collapsed: z.boolean() }),
  favorites: z.array(favoriteSchema).max(100),
  /** commandId -> key sequence, e.g. "g i". Empty string disables it. */
  shortcuts: z.record(z.string(), z.string()),
  /** Command Center sections, in order. Anything missing is hidden. */
  dashboard: z.array(z.string()).max(30),
});
export type Preferences = z.infer<typeof preferencesSchema>;
/** What needs someone comes first, the numbers after it, and the background last. */
export const DASHBOARD_SECTIONS = [
  "reviews",
  "attention",
  "executions",
  "failures",
  "notifications",
  "metrics",
  "feedback",
  "projects",
  "resolutions",
  "flow",
  "activity",
  "repositories",
] as const;
export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  density: "comfortable",
  accent: "blue",
  sidebar: { width: 220, collapsed: false },
  favorites: [],
  shortcuts: {},
  dashboard: [...DASHBOARD_SECTIONS],
};

/**
 * A change to someone's preferences. Favorites and shortcuts are changed one by one and never sent as a whole: another
 * tab or device may have added some that this one has not seen.
 */
export const preferencesPatchSchema = preferencesSchema
  .omit({ sidebar: true, favorites: true, shortcuts: true })
  .extend({
    sidebar: preferencesSchema.shape.sidebar.partial(),
    addFavorites: preferencesSchema.shape.favorites,
    removeFavorites: preferencesSchema.shape.favorites,
    /** commandId -> key sequence, or null to go back to the command's own keys. */
    shortcuts: z.record(z.string(), z.string().nullable()),
  })
  .partial();
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;

/** The server and the browser apply a change the same way, so what is shown at once is what gets stored. */
export function patchPreferences(before: Preferences, patch: PreferencesPatch): Preferences {
  const { sidebar, addFavorites = [], removeFavorites = [], shortcuts, ...rest } = patch;
  const keyOf = (item: Preferences["favorites"][number]) => `${item.type}/${item.id}`;
  const gone = new Set([...addFavorites, ...removeFavorites].map(keyOf));
  const kept = Object.entries({ ...before.shortcuts, ...shortcuts });
  return {
    ...before,
    ...rest,
    sidebar: { ...before.sidebar, ...sidebar },
    favorites:
      gone.size > 0
        ? [...before.favorites.filter((item) => !gone.has(keyOf(item))), ...addFavorites].slice(-100)
        : before.favorites,
    shortcuts: shortcuts
      ? Object.fromEntries(kept.filter((entry): entry is [string, string] => entry[1] !== null))
      : before.shortcuts,
  };
}
