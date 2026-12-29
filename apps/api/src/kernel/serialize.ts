import type * as C from "@helix/contracts";
import { EVIDENCE_LEVELS, type EvidenceStatus, type EvidenceSummary, FILE_ROUTES } from "@helix/contracts";
import type { schema } from "@helix/db";

/** Database rows to API shapes. The only place that mapping happens. */

type Row<T extends keyof typeof schema> = (typeof schema)[T] extends { $inferSelect: infer R } ? R : never;

export const iso = (date: Date) => date.toISOString();
export const isoOrNull = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export const RUNNER_ONLINE_MS = 90_000;
export const isRunnerOnline = (lastSeenAt: Date | null, now = Date.now()) =>
  lastSeenAt !== null && now - lastSeenAt.getTime() < RUNNER_ONLINE_MS;

export const toUser = (u: Row<"users">, m: Pick<Row<"memberships">, "role" | "active">): C.User => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: m.role as C.Role,
  hue: u.hue,
  active: m.active,
  createdAt: iso(u.createdAt),
});

export const toWorkspace = (w: Row<"workspaces">): C.Workspace => ({
  id: w.id,
  slug: w.slug,
  name: w.name,
  isDemo: w.isDemo,
  settings: w.settings,
  createdAt: iso(w.createdAt),
});

export const toProject = (p: Row<"projects">): C.Project => ({
  id: p.id,
  key: p.key,
  name: p.name,
  description: p.description,
  hue: p.hue,
  leadId: p.leadId,
  archivedAt: isoOrNull(p.archivedAt),
  createdAt: iso(p.createdAt),
  updatedAt: iso(p.updatedAt),
});

export const toRepository = (r: Row<"repositories">): C.Repository => ({
  id: r.id,
  projectId: r.projectId,
  provider: r.provider,
  name: r.name,
  location: r.location,
  defaultBranch: r.defaultBranch,
  config: r.config,
  createdAt: iso(r.createdAt),
  updatedAt: iso(r.updatedAt),
});

export const toApplication = (a: Row<"applications">): C.Application => ({
  id: a.id,
  projectId: a.projectId,
  name: a.name,
  environment: a.environment,
  ingestKey: a.ingestKey,
  widget: a.widget,
  lastEventAt: isoOrNull(a.lastEventAt),
  createdAt: iso(a.createdAt),
  updatedAt: iso(a.updatedAt),
});

export const toLabel = (l: Row<"labels">): C.Label => ({
  id: l.id,
  name: l.name,
  hue: l.hue,
  createdAt: iso(l.createdAt),
});

type IssueRow = Omit<Row<"issues">, "description" | "environmentInfo">;
export const toIssue = (i: IssueRow): C.Issue => ({
  id: i.id,
  projectId: i.projectId,
  number: i.number,
  identifier: i.identifier,
  title: i.title,
  excerpt: i.excerpt,
  type: i.type as C.IssueType,
  status: i.status as C.IssueStatus,
  closedReason: i.closedReason as C.ClosedReason | null,
  priority: i.priority as C.Priority,
  severity: i.severity as C.Severity | null,
  reporter: i.reporter,
  assigneeId: i.assigneeId,
  labelIds: i.labelIds,
  parentId: i.parentId,
  duplicateOfId: i.duplicateOfId,
  environment: i.environment,
  dueDate: isoOrNull(i.dueDate),
  sortOrder: i.sortOrder,
  commentCount: i.commentCount,
  feedbackCount: i.feedbackCount,
  occurrenceCount: i.occurrenceCount,
  reopenedCount: i.reopenedCount,
  latestExecutionId: i.latestExecutionId,
  createdAt: iso(i.createdAt),
  updatedAt: iso(i.updatedAt),
  resolvedAt: isoOrNull(i.resolvedAt),
});
export const toIssueDetail = (i: Row<"issues">): C.IssueDetail => ({
  ...toIssue(i),
  description: i.description,
  environmentInfo: i.environmentInfo,
});

export const toComment = (c: Row<"comments">): C.Comment => ({
  id: c.id,
  subjectType: c.subjectType as C.CommentSubject,
  subjectId: c.subjectId,
  author: c.author,
  body: c.body,
  anchor: c.anchor,
  externalUrl: c.externalUrl,
  resolvedAt: isoOrNull(c.resolvedAt),
  createdAt: iso(c.createdAt),
  updatedAt: iso(c.updatedAt),
});

export const toLink = (l: Row<"links">): C.Link => ({
  id: l.id,
  sourceType: l.sourceType as C.ObjectType,
  sourceId: l.sourceId,
  targetType: l.targetType as C.ObjectType,
  targetId: l.targetId,
  kind: l.kind as C.LinkKind,
  createdAt: iso(l.createdAt),
});

export const toActivity = (a: Row<"activity">): C.Activity => ({
  id: a.id,
  subjectType: a.subjectType as C.ObjectType,
  subjectId: a.subjectId,
  projectId: a.projectId,
  actor: a.actor,
  verb: a.verb,
  data: a.data,
  createdAt: iso(a.createdAt),
});

export const toCustomer = (c: Row<"customers">): C.Customer => ({
  id: c.id,
  externalId: c.externalId,
  name: c.name,
  email: c.email,
  company: c.company,
  plan: c.plan,
  value: c.value,
  feedbackCount: c.feedbackCount,
  lastSeenAt: isoOrNull(c.lastSeenAt),
  createdAt: iso(c.createdAt),
  updatedAt: iso(c.updatedAt),
});

type FeedbackRow = Omit<Row<"feedback">, "body" | "environmentInfo" | "customFields">;
export const toFeedback = (f: FeedbackRow): C.Feedback => ({
  id: f.id,
  projectId: f.projectId,
  applicationId: f.applicationId,
  customerId: f.customerId,
  source: f.source as C.FeedbackSource,
  kind: f.kind as C.FeedbackKind,
  status: f.status as C.FeedbackStatus,
  title: f.title,
  excerpt: f.excerpt,
  issueId: f.issueId,
  recordingId: f.recordingId,
  attachmentCount: f.attachmentCount,
  errorCount: f.errorCount,
  notifiedAt: isoOrNull(f.notifiedAt),
  createdAt: iso(f.createdAt),
  updatedAt: iso(f.updatedAt),
});

export const toAttachment = (a: Row<"attachments">): C.Attachment => ({
  id: a.id,
  subjectType: a.subjectType as C.Attachment["subjectType"],
  subjectId: a.subjectId,
  kind: a.kind,
  filename: a.filename,
  mime: a.mime,
  size: a.size,
  width: a.width,
  height: a.height,
  url: FILE_ROUTES.download.replace(":id", a.id),
  createdAt: iso(a.createdAt),
});

export const toDiagnostic = (d: Row<"diagnostics">): C.Diagnostic => ({
  id: d.id,
  kind: d.kind as C.DiagnosticKind,
  level: d.level as C.Diagnostic["level"],
  message: d.message,
  data: d.data,
  at: iso(d.at),
  offsetMs: d.offsetMs,
});

export const toRecording = (r: Row<"recordings">): C.Recording => ({
  id: r.id,
  projectId: r.projectId,
  applicationId: r.applicationId,
  customerId: r.customerId,
  startedAt: iso(r.startedAt),
  durationMs: r.durationMs,
  sizeBytes: r.sizeBytes,
  chunkCount: r.chunkCount,
  url: r.url,
  environmentInfo: r.environmentInfo,
  expiresAt: iso(r.expiresAt),
});

export const toErrorGroup = (g: Row<"errorGroups">): C.ErrorGroup => ({
  id: g.id,
  projectId: g.projectId,
  applicationId: g.applicationId,
  fingerprint: g.fingerprint,
  title: g.title,
  culprit: g.culprit,
  count: g.count,
  firstSeenAt: iso(g.firstSeenAt),
  lastSeenAt: iso(g.lastSeenAt),
  issueId: g.issueId,
  ignoredAt: isoOrNull(g.ignoredAt),
});

export const toAgent = (a: Row<"agents">): C.Agent => ({
  id: a.id,
  name: a.name,
  kind: a.kind as C.AgentKind,
  model: a.model,
  command: a.command,
  instructions: a.instructions,
  permissions: a.permissions,
  limits: a.limits,
  enabled: a.enabled,
  createdAt: iso(a.createdAt),
  updatedAt: iso(a.updatedAt),
});

export const toRunner = (r: Row<"runners">, activeCount: number): C.Runner => ({
  id: r.id,
  name: r.name,
  environment: r.environment,
  online: isRunnerOnline(r.lastSeenAt),
  lastSeenAt: isoOrNull(r.lastSeenAt),
  version: r.version,
  platform: r.platform,
  capabilities: r.capabilities,
  maxConcurrency: r.maxConcurrency,
  activeCount,
  createdAt: iso(r.createdAt),
});

export const toEvidenceSummary = (stored: Record<string, string | null>): EvidenceSummary =>
  Object.fromEntries(
    EVIDENCE_LEVELS.map((level) => [level, (stored[level] as EvidenceStatus | undefined) ?? null]),
  ) as EvidenceSummary;

type ExecutionRow = Omit<
  Row<"executions">,
  "instructions" | "prompt" | "permissions" | "limits" | "commits" | "sessionRef" | "agentSummary" | "requestedRunnerId"
>;
export const toExecution = (x: ExecutionRow): C.Execution => ({
  id: x.id,
  number: x.number,
  issueId: x.issueId,
  projectId: x.projectId,
  repositoryId: x.repositoryId,
  agentId: x.agentId,
  runnerId: x.runnerId,
  environment: x.environment,
  state: x.state as C.ExecutionState,
  currentActivity: x.currentActivity,
  failureReason: x.failureReason as C.FailureReason | null,
  failureDetail: x.failureDetail,
  review: x.review as C.ReviewDecision | null,
  reviewedBy: x.reviewedBy,
  reviewedAt: isoOrNull(x.reviewedAt),
  baseBranch: x.baseBranch,
  baseSha: x.baseSha,
  headBranch: x.headBranch,
  headSha: x.headSha,
  filesChanged: x.filesChanged,
  additions: x.additions,
  deletions: x.deletions,
  usage: x.usage,
  flags: x.flags as C.ExecutionFlag[],
  evidence: toEvidenceSummary(x.evidence),
  pullRequestId: x.pullRequestId,
  previousExecutionId: x.previousExecutionId,
  createdBy: x.createdBy,
  createdAt: iso(x.createdAt),
  startedAt: isoOrNull(x.startedAt),
  finishedAt: isoOrNull(x.finishedAt),
  updatedAt: iso(x.updatedAt),
});
export const toExecutionDetail = (x: Row<"executions">): C.ExecutionDetail => ({
  ...toExecution(x),
  instructions: x.instructions,
  permissions: x.permissions,
  limits: x.limits,
  agentSummary: x.agentSummary,
});

export const toExecutionEvent = (e: Row<"executionEvents">): C.ExecutionEvent => ({
  seq: e.seq,
  kind: e.kind as C.ExecutionEvent["kind"],
  level: e.level as C.ExecutionEvent["level"],
  title: e.title,
  detail: e.detail,
  data: e.data,
  at: iso(e.at),
});

export const toVerification = (v: Row<"verifications">): C.Verification => ({
  id: v.id,
  executionId: v.executionId,
  issueId: v.issueId,
  level: v.level as C.EvidenceLevel,
  status: v.status as C.EvidenceStatus,
  source: v.source as C.EvidenceSource,
  actor: v.actor,
  headSha: v.headSha,
  summary: v.summary,
  checks: v.checks,
  startedAt: isoOrNull(v.startedAt),
  finishedAt: isoOrNull(v.finishedAt),
  createdAt: iso(v.createdAt),
});

export const toPullRequest = (p: Omit<Row<"pullRequests">, "body" | "commits">): C.PullRequest => ({
  id: p.id,
  projectId: p.projectId,
  repositoryId: p.repositoryId,
  executionId: p.executionId,
  issueId: p.issueId,
  provider: p.provider,
  number: p.number,
  title: p.title,
  state: p.state as C.PullRequestState,
  url: p.url,
  author: p.author,
  headBranch: p.headBranch,
  baseBranch: p.baseBranch,
  headSha: p.headSha,
  additions: p.additions,
  deletions: p.deletions,
  filesChanged: p.filesChanged,
  checks: p.checks as C.EvidenceStatus | null,
  review: p.review as C.ReviewDecision | null,
  changesRequestedBy: p.reviewers.filter((each) => each.decision === "changes_requested").map((each) => each.name),
  mergeRequestedAt: isoOrNull(p.mergeRequestedAt),
  mergedAt: isoOrNull(p.mergedAt),
  createdAt: iso(p.createdAt),
  updatedAt: iso(p.updatedAt),
});

export const toDocument = (d: Omit<Row<"documents">, "body">): C.Document => ({
  id: d.id,
  projectId: d.projectId,
  parentId: d.parentId,
  title: d.title,
  icon: d.icon,
  excerpt: d.excerpt,
  sortOrder: d.sortOrder,
  updatedBy: d.updatedBy,
  archivedAt: isoOrNull(d.archivedAt),
  createdAt: iso(d.createdAt),
  updatedAt: iso(d.updatedAt),
});
export const toDocumentDetail = (d: Row<"documents">): C.DocumentDetail => ({
  ...toDocument(d),
  body: d.body,
  version: d.version,
});

export const toView = (v: Row<"savedViews">): C.SavedView => ({
  id: v.id,
  name: v.name,
  query: v.query,
  display: v.display,
  shared: v.shared,
  ownerId: v.ownerId,
  createdAt: iso(v.createdAt),
  updatedAt: iso(v.updatedAt),
});

export const toNotification = (n: Row<"notifications">): C.Notification => ({
  id: n.id,
  kind: n.kind as C.Notification["kind"],
  title: n.title,
  body: n.body,
  subjectType: n.subjectType as C.ObjectType,
  subjectId: n.subjectId,
  actor: n.actor,
  readAt: isoOrNull(n.readAt),
  archivedAt: isoOrNull(n.archivedAt),
  snoozedUntil: isoOrNull(n.snoozedUntil),
  createdAt: iso(n.createdAt),
});

export const toIntegration = (i: Row<"integrations">): C.Integration => ({
  id: i.id,
  kind: i.kind as C.IntegrationKind,
  name: i.name,
  status: i.status,
  config: i.config,
  hasSecret: i.secretCipher !== null,
  permissions: i.permissions,
  lastCheckedAt: isoOrNull(i.lastCheckedAt),
  lastError: i.lastError,
  createdAt: iso(i.createdAt),
  updatedAt: iso(i.updatedAt),
});

export const toWebhook = (w: Row<"webhooks">): C.Webhook => ({
  id: w.id,
  url: w.url,
  events: w.events as C.Webhook["events"],
  enabled: w.enabled,
  lastDeliveryAt: isoOrNull(w.lastDeliveryAt),
  lastStatus: w.lastStatus,
  failureCount: w.failureCount,
  createdAt: iso(w.createdAt),
});
export const toWebhookDelivery = (d: Row<"webhookDeliveries">): C.WebhookDelivery => ({
  id: d.id,
  webhookId: d.webhookId,
  event: d.event,
  status: d.status,
  attempts: d.attempts,
  responseStatus: d.responseStatus,
  error: d.error,
  createdAt: iso(d.createdAt),
  deliveredAt: isoOrNull(d.deliveredAt),
});

export const toAutomation = (a: Row<"automations">): C.Automation => ({
  id: a.id,
  name: a.name,
  projectId: a.projectId,
  enabled: a.enabled,
  trigger: a.trigger as C.Automation["trigger"],
  conditions: a.conditions,
  actions: a.actions,
  runCount: a.runCount,
  lastRunAt: isoOrNull(a.lastRunAt),
  createdAt: iso(a.createdAt),
  updatedAt: iso(a.updatedAt),
});
export const toAutomationRun = (r: Row<"automationRuns">): C.AutomationRun => ({
  id: r.id,
  automationId: r.automationId,
  status: r.status,
  subjectType: r.subjectType as C.ObjectType,
  subjectId: r.subjectId,
  detail: r.detail,
  createdAt: iso(r.createdAt),
});

export const toApiToken = (t: Row<"apiTokens">): C.ApiToken => ({
  id: t.id,
  name: t.name,
  kind: t.kind === "runner" ? "runner" : "api",
  scopes: t.scopes,
  createdBy: t.createdBy,
  lastUsedAt: isoOrNull(t.lastUsedAt),
  expiresAt: isoOrNull(t.expiresAt),
  createdAt: iso(t.createdAt),
});

export const toAuditEntry = (a: Row<"auditLog">): C.AuditEntry => ({
  id: a.id,
  actor: a.actor,
  action: a.action,
  targetType: a.targetType,
  targetId: a.targetId,
  ip: a.ip,
  data: a.data,
  createdAt: iso(a.createdAt),
});

export const toInvite = (i: Row<"invites">): C.Invite => ({
  id: i.id,
  email: i.email,
  role: i.role as C.Role,
  expiresAt: iso(i.expiresAt),
  createdAt: iso(i.createdAt),
});
