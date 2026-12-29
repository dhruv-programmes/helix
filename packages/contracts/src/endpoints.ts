import { z } from "zod";
import * as e from "./entities.ts";
import {
  agentKindSchema,
  closedReasonSchema,
  commentSubjectSchema,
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
  repositoryProviderSchema,
  roleSchema,
  severitySchema,
} from "./enums.ts";
import { idSchema } from "./ids.ts";
import { reviewDecisionSchema } from "./lifecycle.ts";
import { agentPermissionsSchema, type Capability, executionLimitsSchema, tokenScopeSchema } from "./permissions.ts";
import { bootstrapSchema, syncSinceSchema } from "./sync.ts";

/**
 * Every JSON endpoint, defined once. The API registers these definitions and the web client calls
 * them by name, so request and response types cannot drift apart. All paths sit under /api/v1.
 *
 * Not listed here because they are not JSON request/response: GET /sync/stream (SSE, see sync.ts),
 * file upload/download (see FILE_ROUTES), the runner protocol (runner.ts), widget ingest (ingest.ts),
 * inbound webhooks, and the MCP endpoint at /mcp.
 */
export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
/** "public": no session. "session": any signed-in member. Otherwise the capability the caller needs. */
export type EndpointAuth = "public" | "session" | Capability;

export interface EndpointDef<
  P extends z.ZodType = z.ZodType,
  Q extends z.ZodType = z.ZodType,
  B extends z.ZodType = z.ZodType,
  R extends z.ZodType = z.ZodType,
> {
  method: HttpMethod;
  path: string;
  auth: EndpointAuth;
  summary: string;
  tag: string;
  params: P;
  query: Q;
  body: B;
  response: R;
}

const none = z.object({}).strict();
const nothing = z.undefined();
const ok = z.object({ ok: z.literal(true) });
const byId = z.object({ id: z.string() });

function def<
  P extends z.ZodType = typeof none,
  Q extends z.ZodType = typeof none,
  B extends z.ZodType = typeof nothing,
  R extends z.ZodType = typeof ok,
>(
  method: HttpMethod,
  path: string,
  auth: EndpointAuth,
  summary: string,
  parts: { params?: P; query?: Q; body?: B; response?: R } = {},
): EndpointDef<P, Q, B, R> {
  return {
    method,
    path,
    auth,
    summary,
    tag: path.split("/")[1] ?? "root",
    params: (parts.params ?? none) as unknown as P,
    query: (parts.query ?? none) as unknown as Q,
    body: (parts.body ?? nothing) as unknown as B,
    response: (parts.response ?? ok) as unknown as R,
  };
}

/** Cursor pagination for long histories. */
const page = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const paged = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

/** One line. A pasted line break becomes a space. */
const title = z
  .string()
  .overwrite((text) => text.replace(/\s*[\r\n]+\s*/g, " "))
  .trim()
  .min(1)
  .max(300);
/** The longest description of an issue. */
export const MAX_MARKDOWN = 100_000;
const markdown = z.string().max(MAX_MARKDOWN);
const password = z.string().min(10, "Use at least 10 characters").max(200);

export const issueCreateSchema = z.object({
  id: idSchema("issue").optional(),
  projectId: z.string(),
  title,
  description: markdown.default(""),
  type: issueTypeSchema.default("bug"),
  status: issueStatusSchema.default("triage"),
  priority: prioritySchema.default("none"),
  severity: severitySchema.nullable().default(null),
  assigneeId: z.string().nullable().default(null),
  labelIds: z.array(z.string()).max(30).default([]),
  parentId: z.string().nullable().default(null),
  environment: z.string().max(60).nullable().default(null),
  dueDate: z.string().nullable().default(null),
  /** Attach these feedback items while creating. */
  feedbackIds: z.array(z.string()).max(100).default([]),
  /**
   * Put everything those people wrote below the description, and take the reporter and the environment from the first
   * report. Clients hold only the beginning of a long report, so the server copies it.
   */
  quoteFeedback: z.boolean().default(false),
});
export const issuePatchSchema = z
  .object({
    title,
    description: markdown,
    type: issueTypeSchema,
    status: issueStatusSchema,
    closedReason: closedReasonSchema.nullable(),
    priority: prioritySchema,
    severity: severitySchema.nullable(),
    assigneeId: z.string().nullable(),
    labelIds: z.array(z.string()).max(30),
    parentId: z.string().nullable(),
    duplicateOfId: z.string().nullable(),
    environment: z.string().max(60).nullable(),
    dueDate: z.string().nullable(),
    sortOrder: z.number(),
    projectId: z.string(),
  })
  .partial();
export type IssuePatch = z.infer<typeof issuePatchSchema>;

const workspaceSettings = e.workspaceSchema.shape.settings;
const workspaceSettingsInput = workspaceSettings
  .extend({ retention: workspaceSettings.shape.retention.partial() })
  .partial();
const sessionInfo = z.object({
  user: e.userSchema,
  workspace: e.workspaceSchema,
  preferences: e.preferencesSchema,
  workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), role: roleSchema })),
});

const agentInput = z.object({
  name: z.string().trim().min(1).max(80),
  kind: agentKindSchema,
  model: z.string().trim().max(120).nullable(),
  command: z.array(z.string().max(1000)).max(50),
  instructions: z.string().max(20_000),
  permissions: agentPermissionsSchema,
  limits: executionLimitsSchema,
  enabled: z.boolean(),
});
const projectInput = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9]{1,5}$/, "2 to 6 capital letters or digits, starting with a letter"),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  hue: z.number().int().min(0).max(359),
  leadId: z.string().nullable(),
});
const repositoryInput = z.object({
  provider: repositoryProviderSchema,
  name: z.string().trim().min(1).max(200),
  location: z.string().trim().min(1).max(500),
  defaultBranch: z.string().trim().min(1).max(200),
  config: e.repositoryConfigSchema,
});
const automationInput = z.object({
  name: z.string().trim().min(1).max(120),
  projectId: z.string().nullable(),
  enabled: z.boolean(),
  trigger: z.enum(e.AUTOMATION_TRIGGERS),
  conditions: z.array(e.automationConditionSchema).max(20),
  actions: z.array(e.automationActionSchema).min(1).max(10),
});
const customerInput = z.object({
  externalId: z.string().max(200).nullable(),
  name: z.string().trim().min(1).max(200),
  email: z.email().max(320).nullable(),
  company: z.string().max(200).nullable(),
  plan: z.string().max(80).nullable(),
  value: z.number().min(0).nullable(),
});
const documentInput = z.object({
  projectId: z.string().nullable(),
  parentId: z.string().nullable(),
  title: z.string().max(300),
  icon: z.string().max(40).nullable(),
  body: z.string().max(500_000),
  sortOrder: z.number(),
});

/** One hit from the server: content the client does not hold in memory (bodies, comments, files, commits, logs). */
export const searchHitSchema = z.object({
  type: objectTypeSchema,
  id: z.string(),
  title: z.string(),
  /** Plain text around the match. `ranges` are [start, end) offsets into it. */
  snippet: z.string(),
  ranges: z.array(z.tuple([z.number().int(), z.number().int()])),
  /** Where opening the hit leads when the object lives inside another one, e.g. a file in an execution. */
  parent: z.object({ type: objectTypeSchema, id: z.string() }).nullable(),
  score: z.number(),
});
export type SearchHit = z.infer<typeof searchHitSchema>;
/** One entry of the history, with the name of what it is about, which the client may not hold in memory. */
export const activityHitSchema = e.activitySchema.extend({ subjectTitle: z.string() });
export type ActivityHit = z.infer<typeof activityHitSchema>;

export const analyticsSchema = z.object({
  range: z.object({ from: z.string(), to: z.string(), bucket: z.enum(["day", "week"]) }),
  /** `previous` is the equal-length period before `from`. Null when there is no data to compare with. */
  metrics: z.array(
    z.object({
      id: z.enum([
        "opened",
        "resolved",
        "median_resolution_hours",
        "reopened",
        "executions",
        "execution_success_rate",
        "verification_failure_rate",
        "pull_requests_merged",
        "feedback",
      ]),
      value: z.number().nullable(),
      previous: z.number().nullable(),
      series: z.array(z.number().nullable()),
      /** How many records the value is based on, so small samples are visible as such. */
      sample: z.number().int(),
      previousSample: z.number().int(),
    }),
  ),
  labels: z.array(z.string()),
  issueFlow: z.array(z.object({ opened: z.number().int(), resolved: z.number().int(), open: z.number().int() })),
  severity: z.array(
    z.object({ severity: severitySchema.nullable(), open: z.number().int(), resolved: z.number().int() }),
  ),
  resolutionHours: z.array(z.object({ p50: z.number().nullable(), p90: z.number().nullable() })),
  executions: z.array(
    z.object({
      approved: z.number().int(),
      rejected: z.number().int(),
      failed: z.number().int(),
      canceled: z.number().int(),
      waiting: z.number().int(),
    }),
  ),
  agents: z.array(
    z.object({
      agentId: z.string(),
      runs: z.number().int(),
      approved: z.number().int(),
      failed: z.number().int(),
      /** Runs where the agent reported success but HELIX's checks failed. */
      unverifiedClaims: z.number().int(),
      medianMinutes: z.number().nullable(),
      costUsd: z.number().nullable(),
      additions: z.number().int(),
      deletions: z.number().int(),
    }),
  ),
  recurring: z.array(
    z.object({ errorGroupId: z.string(), count: z.number().int(), series: z.array(z.number().int()) }),
  ),
  failureReasons: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  projects: z.array(
    z.object({
      projectId: z.string(),
      open: z.number().int(),
      critical: z.number().int(),
      opened: z.number().int(),
      resolved: z.number().int(),
      reopened: z.number().int(),
      /** good | watch | poor, plus the facts it was derived from. Never a bare score. */
      health: z.enum(["good", "watch", "poor"]),
      reasons: z.array(z.string()),
      activity: z.array(z.number().int()),
    }),
  ),
});
export type Analytics = z.infer<typeof analyticsSchema>;

export const endpoints = {
  /* ── Session ── */
  "auth.status": def("GET", "/auth/status", "public", "Whether this HELIX has been set up", {
    response: z.object({ needsSetup: z.boolean(), signedIn: z.boolean() }),
  }),
  "auth.setup": def("POST", "/auth/setup", "public", "Create the first workspace and owner", {
    body: z.object({
      workspaceName: z.string().trim().min(1).max(80),
      name: z.string().trim().min(1).max(80),
      email: z.email("Enter your email address, such as name@example.com"),
      password,
      setupToken: z.string().optional(),
    }),
    response: sessionInfo,
  }),
  "auth.login": def("POST", "/auth/login", "public", "Sign in", {
    body: z.object({
      email: z.email("Enter the email address you sign in with"),
      password: z.string().min(1, "Enter your password").max(200),
    }),
    response: sessionInfo,
  }),
  "auth.logout": def("POST", "/auth/logout", "session", "Sign out"),
  "auth.session": def("GET", "/auth/session", "session", "The signed-in user and workspace", { response: sessionInfo }),
  "auth.switch": def("POST", "/auth/switch", "session", "Switch workspace", {
    body: z.object({ workspaceId: z.string() }),
    response: sessionInfo,
  }),
  "auth.password": def("POST", "/auth/password", "session", "Change your password", {
    body: z.object({ current: z.string(), next: password }),
  }),
  "auth.profile": def("PATCH", "/auth/profile", "session", "Change your name, or the email you sign in with", {
    body: z.object({
      name: z.string().trim().min(1).max(80).optional(),
      email: z.email().max(200).optional(),
      /** Your current password. Needed to change the email. */
      password: z.string().max(200).optional(),
    }),
    response: e.userSchema,
  }),
  "auth.sessions": def("GET", "/auth/sessions", "session", "The browsers you are signed in with", {
    response: z.array(
      z.object({
        id: z.string(),
        workspaceName: z.string(),
        userAgent: z.string().nullable(),
        ip: z.string().nullable(),
        createdAt: z.string(),
        lastSeenAt: z.string(),
        isCurrent: z.boolean(),
      }),
    ),
  }),
  "auth.endSession": def("DELETE", "/auth/sessions/:id", "session", "Sign one of your browsers out", { params: byId }),
  "auth.invite": def("GET", "/auth/invites/:token", "public", "Look up an invitation", {
    params: z.object({ token: z.string() }),
    response: z.object({ email: z.string(), workspaceName: z.string(), existingUser: z.boolean() }),
  }),
  "auth.accept": def("POST", "/auth/invites/:token", "public", "Accept an invitation", {
    params: z.object({ token: z.string() }),
    body: z.object({ name: z.string().trim().min(1).max(80), password }),
    response: sessionInfo,
  }),
  "auth.forgot": def("POST", "/auth/forgot", "public", "Ask for a link to choose a new password", {
    body: z.object({ email: z.email("Enter the email address you sign in with") }),
    /** The same for every address, known or not. */
    response: z.object({ ok: z.literal(true) }),
  }),
  "auth.passwordLink": def("GET", "/auth/password-links/:token", "public", "Look up a link to choose a new password", {
    params: z.object({ token: z.string() }),
    /** For password managers, which need to know the account. */
    response: z.object({ email: z.string() }),
  }),
  "auth.resetPassword": def("POST", "/auth/password-links/:token", "public", "Choose a new password and sign in", {
    params: z.object({ token: z.string() }),
    body: z.object({ password }),
    response: sessionInfo,
  }),

  /* ── Sync ── */
  "sync.bootstrap": def("GET", "/sync/bootstrap", "workspace.read", "Full in-memory snapshot", {
    response: bootstrapSchema,
  }),
  "sync.since": def("GET", "/sync", "workspace.read", "Changes after a sequence number", {
    query: z.object({ since: z.coerce.number().int().nonnegative() }),
    response: syncSinceSchema,
  }),
  "preferences.update": def("PATCH", "/preferences", "session", "Update your preferences", {
    body: e.preferencesPatchSchema,
    response: e.preferencesSchema,
  }),

  /* ── Search ── */
  "search.query": def("GET", "/search", "workspace.read", "Search content that is not held in memory", {
    query: z.object({
      q: z.string().trim().min(1).max(300),
      types: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(50).default(20),
    }),
    response: z.object({
      hits: z.array(searchHitSchema),
      /** What happened, newest first, when the query names a person or an action: "maya approved". Not with `types`. */
      activity: z.array(activityHitSchema),
      semantic: z.boolean(),
    }),
  }),

  /* ── Workspace, members, tokens ── */
  /** For someone who owns a workspace on this installation. The session moves to the new one, which starts empty. */
  "workspaces.create": def("POST", "/workspaces", "session", "Create another workspace and switch to it", {
    body: z.object({ name: z.string().trim().min(1).max(80) }),
    response: sessionInfo,
  }),
  "workspace.update": def("PATCH", "/workspace", "workspace.manage", "Update workspace settings", {
    /** Only what is sent changes, so two people can change different settings at the same time. */
    body: z.object({ name: z.string().trim().min(1).max(80), settings: workspaceSettingsInput }).partial(),
    response: e.workspaceSchema,
  }),
  "members.update": def("PATCH", "/members/:id", "members.manage", "Change a member's role or access", {
    params: byId,
    body: z.object({ role: roleSchema, active: z.boolean() }).partial(),
    response: e.userSchema,
  }),
  "members.passwordLink": def(
    "POST",
    "/members/:id/password-link",
    "members.manage",
    "Create a link with which a member who forgot their password chooses a new one",
    /** `url` is returned once. HELIX keeps only a hash of it. */
    { params: byId, response: z.object({ url: z.string(), expiresAt: z.string() }) },
  ),
  "invites.list": def("GET", "/invites", "members.manage", "Pending invitations", {
    response: z.array(e.inviteSchema),
  }),
  "invites.create": def("POST", "/invites", "members.manage", "Invite someone", {
    body: z.object({ email: z.email(), role: roleSchema.exclude(["owner"]) }),
    /** `url` is returned once so it can be shared when email is not configured. */
    response: z.object({ invite: e.inviteSchema, url: z.string(), emailed: z.boolean() }),
  }),
  "invites.revoke": def("DELETE", "/invites/:id", "members.manage", "Revoke an invitation", { params: byId }),
  "tokens.list": def("GET", "/tokens", "integrations.manage", "API and runner tokens", {
    response: z.array(e.apiTokenSchema),
  }),
  "tokens.create": def("POST", "/tokens", "integrations.manage", "Create an API token", {
    body: z.object({
      name: z.string().trim().min(1).max(80),
      scopes: z.array(tokenScopeSchema).min(1),
      expiresInDays: z.number().int().min(1).max(3650).nullable(),
    }),
    response: z.object({ token: e.apiTokenSchema, secret: z.string() }),
  }),
  "tokens.revoke": def("DELETE", "/tokens/:id", "integrations.manage", "Revoke a token", { params: byId }),
  "audit.list": def("GET", "/audit", "audit.read", "Audit log", { query: page, response: paged(e.auditEntrySchema) }),

  /* ── Projects, repositories, applications, labels ── */
  "projects.create": def("POST", "/projects", "projects.manage", "Create a project", {
    body: projectInput.partial({ description: true, hue: true, leadId: true }),
    response: e.projectSchema,
  }),
  "projects.update": def("PATCH", "/projects/:id", "projects.manage", "Update a project", {
    params: byId,
    body: projectInput.omit({ key: true }).extend({ archived: z.boolean() }).partial(),
    response: e.projectSchema,
  }),
  "repositories.create": def("POST", "/projects/:id/repositories", "projects.manage", "Link a repository", {
    params: byId,
    body: repositoryInput.partial({ config: true }),
    response: e.repositorySchema,
  }),
  "repositories.update": def("PATCH", "/repositories/:id", "projects.manage", "Update a repository", {
    params: byId,
    body: repositoryInput.omit({ provider: true }).partial(),
    response: e.repositorySchema,
  }),
  "repositories.delete": def("DELETE", "/repositories/:id", "projects.manage", "Unlink a repository", { params: byId }),
  "applications.create": def("POST", "/projects/:id/applications", "projects.manage", "Connect an application", {
    params: byId,
    body: z.object({
      name: z.string().trim().min(1).max(80),
      environment: z.string().trim().min(1).max(60).default("production"),
    }),
    response: e.applicationSchema,
  }),
  "applications.update": def("PATCH", "/applications/:id", "projects.manage", "Update an application", {
    params: byId,
    body: z
      .object({
        name: z.string().trim().min(1).max(80),
        environment: z.string().trim().min(1).max(60),
        widget: e.widgetConfigSchema,
        rotateKey: z.literal(true),
      })
      .partial(),
    response: e.applicationSchema,
  }),
  "applications.delete": def("DELETE", "/applications/:id", "projects.manage", "Disconnect an application", {
    params: byId,
  }),
  "labels.create": def("POST", "/labels", "issues.write", "Create a label", {
    body: z.object({
      id: idSchema("label").optional(),
      name: z.string().trim().min(1).max(40),
      hue: z.number().int().min(0).max(359),
    }),
    response: e.labelSchema,
  }),
  "labels.update": def("PATCH", "/labels/:id", "issues.write", "Update a label", {
    params: byId,
    body: z.object({ name: z.string().trim().min(1).max(40), hue: z.number().int().min(0).max(359) }).partial(),
    response: e.labelSchema,
  }),
  "labels.delete": def("DELETE", "/labels/:id", "issues.write", "Delete a label", { params: byId }),

  /* ── Issues ── */
  "issues.create": def("POST", "/issues", "issues.write", "Create an issue", {
    body: issueCreateSchema,
    response: e.issueDetailSchema,
  }),
  "issues.get": def(
    "GET",
    "/issues/:id",
    "workspace.read",
    "Issue with its description. Accepts an id or an identifier such as HEL-42",
    { params: byId, response: e.issueDetailSchema },
  ),
  "issues.update": def("PATCH", "/issues/:id", "issues.write", "Update an issue", {
    params: byId,
    body: issuePatchSchema.extend({
      /**
       * The description a new one was written from. Give it to be refused, instead of replacing what someone else wrote
       * in the meantime.
       */
      basedOn: markdown.optional(),
    }),
    response: e.issueDetailSchema,
  }),
  "issues.bulk": def("POST", "/issues/bulk", "issues.write", "Change many issues in one transaction", {
    body: z.object({
      ids: z.array(z.string()).min(1).max(500),
      patch: issuePatchSchema.omit({ title: true, description: true, labelIds: true, sortOrder: true }).optional(),
      addLabelIds: z.array(z.string()).max(30).optional(),
      removeLabelIds: z.array(z.string()).max(30).optional(),
    }),
    response: z.object({ updated: z.number().int() }),
  }),
  "issues.delete": def("DELETE", "/issues/:id", "projects.manage", "Permanently delete an issue", { params: byId }),
  "issues.context": def(
    "GET",
    "/issues/:id/context",
    "workspace.read",
    "Everything captured about an issue: attachments, diagnostics, recordings",
    {
      params: byId,
      response: z.object({
        attachments: z.array(e.attachmentSchema),
        diagnostics: z.array(e.diagnosticSchema),
        recordings: z.array(e.recordingSchema),
      }),
    },
  ),
  "issues.similar": def("GET", "/issues/similar", "workspace.read", "Issues that look like the given text", {
    query: z.object({
      text: z.string().min(3).max(2000),
      projectId: z.string().optional(),
      excludeId: z.string().optional(),
    }),
    response: z.array(z.object({ issueId: z.string(), score: z.number(), reason: z.string() })),
  }),

  /* ── Comments, links, activity ── */
  "comments.list": def("GET", "/comments", "workspace.read", "Comments on an object, oldest first", {
    query: z.object({ subjectType: commentSubjectSchema, subjectId: z.string() }),
    response: z.array(e.commentSchema),
  }),
  "comments.create": def("POST", "/comments", "issues.write", "Add a comment", {
    body: z.object({
      id: idSchema("comment").optional(),
      subjectType: commentSubjectSchema,
      subjectId: z.string(),
      body: z.string().trim().min(1).max(50_000),
      anchor: e.commentSchema.shape.anchor.default(null),
    }),
    response: e.commentSchema,
  }),
  "comments.update": def("PATCH", "/comments/:id", "issues.write", "Edit your comment, or resolve a review thread", {
    params: byId,
    body: z.object({ body: z.string().trim().min(1).max(50_000), resolved: z.boolean() }).partial(),
    response: e.commentSchema,
  }),
  "comments.delete": def("DELETE", "/comments/:id", "issues.write", "Delete your comment", { params: byId }),
  "links.create": def("POST", "/links", "issues.write", "Relate two objects", {
    body: z.object({
      id: idSchema("link").optional(),
      sourceType: objectTypeSchema,
      sourceId: z.string(),
      targetType: objectTypeSchema,
      targetId: z.string(),
      kind: linkKindSchema,
    }),
    response: e.linkSchema,
  }),
  "links.delete": def("DELETE", "/links/:id", "issues.write", "Remove a relation", { params: byId }),
  "activity.list": def("GET", "/activity", "workspace.read", "Activity, newest first. Filter by object or project", {
    query: page.extend({
      subjectType: objectTypeSchema.optional(),
      subjectId: z.string().optional(),
      projectId: z.string().optional(),
    }),
    response: paged(e.activitySchema),
  }),

  /* ── Feedback and customers ── */
  "feedback.create": def("POST", "/feedback", "feedback.write", "Record feedback by hand", {
    body: z.object({
      id: idSchema("feedback").optional(),
      projectId: z.string(),
      kind: feedbackKindSchema,
      body: z.string().trim().min(1).max(20_000),
      customerId: z.string().nullable().default(null),
      /** How it arrived, when a person passes on something they received. */
      source: feedbackSourceSchema.extract(["manual", "email"]).optional(),
      /** Drafts of the caller, see FILE_ROUTES. */
      attachmentIds: z.array(z.string()).max(20).default([]),
    }),
    response: e.feedbackDetailSchema,
  }),
  "feedback.get": def("GET", "/feedback/:id", "workspace.read", "Feedback with everything captured", {
    params: byId,
    response: e.feedbackDetailSchema,
  }),
  "feedback.context": def(
    "GET",
    "/feedback/:id/context",
    "workspace.read",
    "Diagnostics and recording captured with feedback",
    {
      params: byId,
      response: z.object({ diagnostics: z.array(e.diagnosticSchema), recording: e.recordingSchema.nullable() }),
    },
  ),
  "feedback.update": def("PATCH", "/feedback/:id", "feedback.write", "Link, dismiss or correct feedback", {
    params: byId,
    body: z
      .object({
        status: feedbackStatusSchema,
        kind: feedbackKindSchema,
        issueId: z.string().nullable(),
        customerId: z.string().nullable(),
        projectId: z.string(),
      })
      .partial(),
    response: e.feedbackDetailSchema,
  }),
  "feedback.convert": def(
    "POST",
    "/feedback/:id/convert",
    "issues.write",
    "Create an issue from feedback, carrying its context over",
    {
      params: byId,
      body: z.object({ title: title.optional(), priority: prioritySchema.optional() }),
      response: e.issueDetailSchema,
    },
  ),
  "feedback.similar": def(
    "GET",
    "/feedback/:id/similar",
    "workspace.read",
    "Feedback and issues that describe the same problem",
    {
      params: byId,
      response: z.object({
        feedback: z.array(z.object({ feedbackId: z.string(), score: z.number(), reason: z.string() })),
        issues: z.array(z.object({ issueId: z.string(), score: z.number(), reason: z.string() })),
      }),
    },
  ),
  "feedback.notify": def(
    "POST",
    "/feedback/notify",
    "feedback.write",
    "Tell customers about progress on what they reported. Sends email only when an email integration is connected",
    {
      body: z.object({
        feedbackIds: z.array(z.string()).min(1).max(200),
        message: z.string().trim().min(1).max(5000),
        /** "elsewhere" records that a person already told them, by phone or from their own mailbox. Nothing is sent. */
        delivery: z.enum(["email", "elsewhere"]).default("email"),
      }),
      response: z.object({
        sent: z.number().int(),
        skipped: z.array(z.object({ feedbackId: z.string(), reason: z.string() })),
      }),
    },
  ),
  "customers.create": def("POST", "/customers", "feedback.write", "Add a customer", {
    body: customerInput.partial({ externalId: true, email: true, company: true, plan: true, value: true }),
    response: e.customerSchema,
  }),
  "customers.update": def("PATCH", "/customers/:id", "feedback.write", "Update a customer", {
    params: byId,
    body: customerInput.partial(),
    response: e.customerSchema,
  }),
  "customers.delete": def("DELETE", "/customers/:id", "projects.manage", "Erase a customer and their personal data", {
    params: byId,
  }),

  /* ── Diagnostics ── */
  "errorGroups.get": def("GET", "/error-groups/:id", "workspace.read", "An error with recent occurrences", {
    params: byId,
    response: z.object({
      group: e.errorGroupSchema,
      occurrences: z.array(e.diagnosticSchema),
      daily: z.array(z.object({ day: z.string(), count: z.number().int() })),
    }),
  }),
  "errorGroups.update": def("PATCH", "/error-groups/:id", "issues.write", "Ignore an error or link it to an issue", {
    params: byId,
    body: z.object({ ignored: z.boolean(), issueId: z.string().nullable() }).partial(),
    response: e.errorGroupSchema,
  }),
  "errorGroups.convert": def("POST", "/error-groups/:id/convert", "issues.write", "Create an issue from an error", {
    params: byId,
    response: e.issueDetailSchema,
  }),
  "recordings.get": def("GET", "/recordings/:id", "workspace.read", "Recording metadata, timeline and chunk list", {
    params: byId,
    response: z.object({
      recording: e.recordingSchema,
      diagnostics: z.array(e.diagnosticSchema),
      /** Fetch each url for a gzip-compressed JSON array of rrweb events. */
      chunks: z.array(
        z.object({ seq: z.number().int(), url: z.string(), startMs: z.number().int(), endMs: z.number().int() }),
      ),
      feedbackIds: z.array(z.string()),
    }),
  }),
  "recordings.delete": def("DELETE", "/recordings/:id", "projects.manage", "Permanently delete a recording", {
    params: byId,
  }),

  /* ── Agents, runners, executions ── */
  "agents.create": def("POST", "/agents", "agents.manage", "Add an agent", {
    body: agentInput,
    response: e.agentSchema,
  }),
  "agents.update": def("PATCH", "/agents/:id", "agents.manage", "Update an agent", {
    params: byId,
    body: agentInput.omit({ kind: true }).partial(),
    response: e.agentSchema,
  }),
  "agents.delete": def("DELETE", "/agents/:id", "agents.manage", "Remove an agent", { params: byId }),
  "runners.create": def("POST", "/runners", "agents.manage", "Register a runner. The secret is shown once", {
    body: z.object({ name: z.string().trim().min(1).max(80), environment: executionEnvironmentSchema }),
    response: z.object({ runner: e.runnerSchema, secret: z.string() }),
  }),
  "runners.delete": def("DELETE", "/runners/:id", "agents.manage", "Remove a runner and revoke its token", {
    params: byId,
  }),
  "executions.dispatch": def(
    "POST",
    "/executions",
    "executions.dispatch",
    "Resolve now: send an agent to work on an issue",
    {
      body: z.object({
        id: idSchema("execution").optional(),
        issueId: z.string(),
        repositoryId: z.string(),
        agentId: z.string(),
        environment: executionEnvironmentSchema,
        runnerId: z.string().nullable().default(null),
        instructions: z.string().max(20_000).default(""),
        baseBranch: z.string().max(200).optional(),
        permissions: agentPermissionsSchema,
        limits: executionLimitsSchema,
        previousExecutionId: z.string().nullable().default(null),
        /** Begin at the base branch, although the earlier run left work to go on from. */
        startOver: z.boolean().default(false),
        /** Go on from the nearest earlier run that has work, also when a run in between had started over. */
        goOn: z.boolean().optional(),
      }),
      response: e.executionDetailSchema,
    },
  ),
  "executions.preview": def(
    "POST",
    "/executions/preview",
    "executions.dispatch",
    "The exact brief an agent would receive",
    {
      body: z.object({
        issueId: z.string(),
        repositoryId: z.string(),
        agentId: z.string(),
        instructions: z.string().max(20_000).default(""),
        permissions: agentPermissionsSchema,
        /** Left out: the repository's default branch, the agent's own limits, any runner, no earlier run. */
        baseBranch: z.string().max(200).optional(),
        limits: executionLimitsSchema.optional(),
        environment: executionEnvironmentSchema.optional(),
        runnerId: z.string().nullable().optional(),
        previousExecutionId: z.string().nullable().optional(),
        startOver: z.boolean().optional(),
      }),
      response: z.object({ prompt: z.string(), warnings: z.array(z.string()) }),
    },
  ),
  "executions.get": def(
    "GET",
    "/executions/:id",
    "workspace.read",
    "Execution with instructions, permissions and evidence",
    {
      params: byId,
      response: z.object({
        execution: e.executionDetailSchema,
        verifications: z.array(e.verificationSchema),
        commits: z.array(e.commitSchema),
      }),
    },
  ),
  "executions.brief": def(
    "GET",
    "/executions/:id/brief",
    "workspace.read",
    "Word for word what the agent was told when the run was created",
    { params: byId, response: z.object({ prompt: z.string() }) },
  ),
  "executions.events": def("GET", "/executions/:id/events", "workspace.read", "Recorded events, in order", {
    params: byId,
    query: z.object({
      after: z.coerce.number().int().default(-1),
      limit: z.coerce.number().int().min(1).max(2000).default(500),
    }),
    response: z.object({ events: z.array(e.executionEventSchema), hasMore: z.boolean() }),
  }),
  "executions.files": def("GET", "/executions/:id/files", "workspace.read", "Changed files with diffs", {
    params: byId,
    response: z.array(e.changedFileSchema),
  }),
  "executions.control": def("POST", "/executions/:id/control", "executions.dispatch", "Pause, resume or cancel", {
    params: byId,
    body: z.object({ action: z.enum(["pause", "resume", "cancel"]) }),
    response: e.executionDetailSchema,
  }),
  "executions.reverify": def(
    "POST",
    "/executions/:id/verify",
    "executions.dispatch",
    "Run the checks in a clean checkout again",
    { params: byId, response: e.executionDetailSchema },
  ),
  "executions.review": def(
    "POST",
    "/executions/:id/review",
    "executions.review",
    "Approve, reject or ask for changes on an exact commit",
    {
      params: byId,
      body: z.object({
        decision: reviewDecisionSchema,
        /** The commit the reviewer looked at. Rejected if the proposal has moved since. */
        headSha: z.string(),
        note: z.string().max(10_000).default(""),
        /** Required to approve while HELIX's checks are failing or missing. Recorded in the audit log. */
        overrideFailingChecks: z.boolean().default(false),
        /** With changes_requested: send the agent back in with the review comments. */
        redispatch: z.boolean().default(false),
      }),
      response: z.object({ execution: e.executionDetailSchema, followUpId: z.string().nullable() }),
    },
  ),
  "executions.deliver": def(
    "POST",
    "/executions/:id/deliver",
    "executions.review",
    "Push an approved commit and open a pull request for it, also when its agent was not allowed to",
    {
      params: byId,
      body: z.object({
        /** The approved commit the person is looking at. Nothing else is ever pushed. */
        headSha: z.string(),
        draft: z.boolean().default(false),
      }),
      response: e.executionDetailSchema,
    },
  ),
  "executions.evidence": def(
    "POST",
    "/executions/:id/evidence",
    "executions.review",
    "Record deployment or confirm the resolution",
    {
      params: byId,
      body: z.object({
        level: z.enum(["deployment", "confirmed_resolution"]),
        status: z.enum(["passed", "failed"]),
        summary: z.string().trim().min(1).max(2000),
      }),
      response: e.verificationSchema,
    },
  ),

  /* ── Pull requests ── */
  "pullRequests.get": def("GET", "/pull-requests/:id", "workspace.read", "Pull request with files and commits", {
    params: byId,
    response: z.object({
      pullRequest: e.pullRequestSchema,
      body: z.string(),
      files: z.array(e.changedFileSchema),
      commits: z.array(e.commitSchema),
    }),
  }),
  "pullRequests.open": def(
    "POST",
    "/executions/:id/pull-request",
    "executions.review",
    "Open a pull request for a reviewed execution",
    { params: byId, body: z.object({ draft: z.boolean().default(false) }), response: e.pullRequestSchema },
  ),
  "pullRequests.merge": def("POST", "/pull-requests/:id/merge", "executions.review", "Merge an approved pull request", {
    params: byId,
    body: z.object({ method: z.enum(["merge", "squash"]).default("squash"), headSha: z.string() }),
    response: e.pullRequestSchema,
  }),
  "pullRequests.ready": def(
    "POST",
    "/pull-requests/:id/ready",
    "executions.review",
    "Mark a draft in a local repository as ready to merge",
    { params: byId, response: e.pullRequestSchema },
  ),
  "pullRequests.sync": def("POST", "/pull-requests/:id/sync", "workspace.read", "Refresh from GitHub", {
    params: byId,
    response: e.pullRequestSchema,
  }),

  /* ── Documents ── */
  "documents.create": def("POST", "/documents", "documents.write", "Create a document", {
    body: documentInput.partial().extend({ id: idSchema("document").optional() }),
    response: e.documentDetailSchema,
  }),
  "documents.get": def("GET", "/documents/:id", "workspace.read", "Document with its body", {
    params: byId,
    response: e.documentDetailSchema,
  }),
  "documents.update": def(
    "PATCH",
    "/documents/:id",
    "documents.write",
    "Update a document. Send the version you edited to avoid overwriting someone else",
    {
      params: byId,
      body: documentInput.partial().extend({ version: z.number().int().optional(), archived: z.boolean().optional() }),
      response: e.documentDetailSchema,
    },
  ),
  "documents.versions": def("GET", "/documents/:id/versions", "workspace.read", "Earlier versions", {
    params: byId,
    response: z.array(
      z.object({
        version: z.number().int(),
        title: z.string(),
        body: z.string(),
        actor: e.actorSchema,
        createdAt: z.string(),
      }),
    ),
  }),

  /* ── Views, notifications ── */
  "views.create": def("POST", "/views", "session", "Save a view", {
    body: z.object({
      id: idSchema("view").optional(),
      name: z.string().trim().min(1).max(80),
      query: z.string().max(1000),
      display: e.viewDisplaySchema,
      shared: z.boolean(),
    }),
    response: e.savedViewSchema,
  }),
  "views.update": def("PATCH", "/views/:id", "session", "Update a view you own", {
    params: byId,
    body: z
      .object({
        name: z.string().trim().min(1).max(80),
        query: z.string().max(1000),
        display: e.viewDisplaySchema,
        shared: z.boolean(),
      })
      .partial(),
    response: e.savedViewSchema,
  }),
  "views.delete": def("DELETE", "/views/:id", "session", "Delete a view you own", { params: byId }),
  "notifications.update": def("PATCH", "/notifications", "session", "Mark, archive or snooze notifications", {
    body: z.object({
      ids: z.array(z.string()).min(1).max(500),
      read: z.boolean().optional(),
      archived: z.boolean().optional(),
      snoozedUntil: z.string().nullable().optional(),
    }),
  }),

  /* ── Integrations, webhooks, automations ── */
  "integrations.save": def(
    "PUT",
    "/integrations/:kind",
    "integrations.manage",
    "Connect or reconfigure an integration. Checks the credentials before saving",
    {
      params: z.object({ kind: integrationKindSchema }),
      body: z.object({
        name: z.string().max(80).optional(),
        config: z.record(z.string(), z.unknown()),
        secret: z.string().max(5000).optional(),
      }),
      /** `webhookSecret` is what GitHub signs with. It is sent once, when HELIX made it up, and never again. */
      response: e.integrationSchema.extend({ webhookSecret: z.string().nullable() }),
    },
  ),
  "integrations.check": def(
    "POST",
    "/integrations/:kind/check",
    "integrations.manage",
    "Test the connection and refresh its permissions",
    { params: z.object({ kind: integrationKindSchema }), response: e.integrationSchema },
  ),
  "integrations.delete": def(
    "DELETE",
    "/integrations/:kind",
    "integrations.manage",
    "Disconnect and delete the stored credential",
    { params: z.object({ kind: integrationKindSchema }) },
  ),
  "integrations.githubRepos": def(
    "GET",
    "/integrations/github/repositories",
    "projects.manage",
    "Repositories the GitHub credential can see",
    {
      response: z.array(
        z.object({
          name: z.string(),
          location: z.string(),
          defaultBranch: z.string(),
          private: z.boolean(),
          canPush: z.boolean(),
        }),
      ),
    },
  ),
  "webhooks.list": def("GET", "/webhooks", "integrations.manage", "Outgoing webhooks", {
    response: z.array(e.webhookSchema),
  }),
  "webhooks.create": def(
    "POST",
    "/webhooks",
    "integrations.manage",
    "Add a webhook. The signing secret is shown once",
    {
      body: z.object({ url: z.url().max(1000), events: z.array(z.enum(e.WEBHOOK_EVENTS)).min(1) }),
      response: z.object({ webhook: e.webhookSchema, secret: z.string() }),
    },
  ),
  "webhooks.update": def("PATCH", "/webhooks/:id", "integrations.manage", "Update a webhook", {
    params: byId,
    body: z
      .object({ url: z.url().max(1000), events: z.array(z.enum(e.WEBHOOK_EVENTS)).min(1), enabled: z.boolean() })
      .partial(),
    response: e.webhookSchema,
  }),
  "webhooks.delete": def("DELETE", "/webhooks/:id", "integrations.manage", "Delete a webhook", { params: byId }),
  "webhooks.deliveries": def("GET", "/webhooks/:id/deliveries", "integrations.manage", "Recent deliveries", {
    params: byId,
    response: z.array(e.webhookDeliverySchema),
  }),
  "webhooks.test": def("POST", "/webhooks/:id/test", "integrations.manage", "Send a test event", {
    params: byId,
    response: e.webhookDeliverySchema,
  }),
  "automations.create": def("POST", "/automations", "automations.manage", "Create a rule", {
    body: automationInput,
    response: e.automationSchema,
  }),
  "automations.update": def("PATCH", "/automations/:id", "automations.manage", "Update a rule", {
    params: byId,
    body: automationInput.partial(),
    response: e.automationSchema,
  }),
  "automations.delete": def("DELETE", "/automations/:id", "automations.manage", "Delete a rule", { params: byId }),
  "automations.runs": def("GET", "/automations/:id/runs", "workspace.read", "What a rule did", {
    params: byId,
    response: z.array(e.automationRunSchema),
  }),

  /* ── Analytics and assistant ── */
  "analytics.get": def("GET", "/analytics", "workspace.read", "Aggregated metrics", {
    query: z.object({ range: z.enum(["7d", "30d", "90d", "365d"]).default("30d"), projectId: z.string().optional() }),
    response: analyticsSchema,
  }),
  "assistant.ask": def(
    "POST",
    "/assistant/ask",
    "workspace.read",
    "Ask about an issue or execution. Uses the connected AI provider; without one, answers from recorded facts",
    {
      body: z.object({
        question: z.string().trim().min(1).max(2000),
        subjectType: z.enum(["issue", "execution", "pull_request"]),
        subjectId: z.string(),
      }),
      response: z.object({ answer: z.string(), source: z.enum(["ai", "facts"]), model: z.string().nullable() }),
    },
  ),

  /* ── System ── */
  "files.discard": def("DELETE", "/files/:id", "session", "Delete a file you uploaded and have not used yet", {
    params: byId,
    response: ok,
  }),

  "system.health": def("GET", "/system/health", "public", "Liveness and dependency status. 503 without the database", {
    response: z.object({
      status: z.enum(["ok", "degraded"]),
      database: z.boolean(),
      storage: z.boolean(),
      /** Null for somebody who is not signed in: strangers need not know which version to attack. */
      details: z.object({ version: z.string(), jobsPending: z.number().int(), uptimeSeconds: z.number() }).nullable(),
    }),
  }),
  "system.export": def("POST", "/system/export", "workspace.manage", "Export the workspace as JSON", {
    response: z.object({ url: z.string() }),
  }),
} as const;

export type Endpoints = typeof endpoints;
export type EndpointName = keyof Endpoints;
export type ParamsOf<N extends EndpointName> = z.input<Endpoints[N]["params"]>;
export type QueryOf<N extends EndpointName> = z.input<Endpoints[N]["query"]>;
export type BodyOf<N extends EndpointName> = z.input<Endpoints[N]["body"]>;
export type ResponseOf<N extends EndpointName> = z.output<Endpoints[N]["response"]>;

export const API_PREFIX = "/api/v1";

/**
 * Files. Upload: POST multipart/form-data with one `file` part and query
 * ?subjectType=&subjectId=&kind=screenshot|file. Returns Attachment. Download is authenticated.
 * ?subjectType=draft needs no subjectId: the file belongs to the first text its uploader saves that names it (files.ts).
 */
export const FILE_ROUTES = {
  upload: `${API_PREFIX}/files`,
  download: `${API_PREFIX}/files/:id`,
  recordingChunk: `${API_PREFIX}/recordings/:id/chunks/:seq`,
} as const;

/**
 * Every error response. `fields` maps input paths to messages for inline form errors. A create refused with `conflict`
 * and a message for `id` was stored before: the id its client made exists.
 */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum([
      "bad_request",
      "unauthorized",
      "forbidden",
      "not_found",
      "conflict",
      "stale",
      "workspace_changed",
      "too_large",
      "rate_limited",
      "unavailable",
      "internal",
    ]),
    message: z.string(),
    fields: z.record(z.string(), z.string()).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = ApiError["error"]["code"];
