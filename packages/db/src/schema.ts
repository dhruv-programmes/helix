import type {
  Actor,
  AgentFile,
  AgentPermissions,
  AutomationAction,
  AutomationCondition,
  ChangedFile,
  CheckResult,
  Commit,
  EnvironmentInfo,
  ExecutionLimits,
  ExecutionUsage,
  Preferences,
  RepositoryConfig,
  Runner,
  SyncChange,
  ViewDisplay,
  WidgetConfig,
  Workspace,
} from "@helix/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  type ExtraConfigColumn,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/*
 * Tenancy: every tenant table carries `workspace_id`, and parents expose a unique (workspace_id, id) pair that
 * children reference as a composite foreign key. A row can therefore never point at another workspace's data,
 * even if application code has a bug. Those pairs are constraints rather than unique indexes because Drizzle creates
 * indexes after foreign keys, and the foreign keys need them to exist first.
 */

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();
/**
 * For indexes that lists read newest first. Drizzle writes a plain `.desc()` as DESC NULLS LAST, and Postgres does not use
 * that for `order by … desc`: it sorts every row instead.
 */
const newest = (column: ExtraConfigColumn) => column.desc().nullsFirst();
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/* ───────────── Identity ───────────── */

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    hue: integer("hue").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`)],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    isDemo: boolean("is_demo").notNull().default(false),
    settings: jsonb("settings").$type<Workspace["settings"]>().notNull(),
    /** Last committed sync sequence. Bumped inside each writing transaction, so commit order equals seq order. */
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
    nextExecutionNumber: integer("next_execution_number").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("workspaces_slug_uq").on(t.slug)],
);

export const memberships = pgTable(
  "memberships",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    active: boolean("active").notNull().default(true),
    preferences: jsonb("preferences").$type<Preferences>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index("memberships_user_ix").on(t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the cookie value. The value itself is never stored. */
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userAgent: text("user_agent"),
    ip: text("ip"),
    createdAt: createdAt(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [index("sessions_user_ix").on(t.userId), index("sessions_expiry_ix").on(t.expiresAt)],
);

export const invites = pgTable(
  "invites",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull(),
    invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: at("expires_at").notNull(),
    acceptedAt: at("accepted_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("invites_token_uq").on(t.tokenHash), index("invites_ws_ix").on(t.workspaceId)],
);

/**
 * Links with which somebody who forgot their password chooses a new one. A row is deleted when its link is used.
 * Without a workspace and a maker the link comes from the command on the server, which may do this for anybody.
 */
export const passwordLinks = pgTable(
  "password_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "cascade" }),
    /** Asked for on the sign-in page, by whoever typed the address, and sent to that address. */
    emailed: boolean("emailed").notNull().default(false),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("password_links_user_ix").on(t.userId)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** api: used by people's scripts and MCP clients. runner: a runner. execution: short-lived MCP access for one run. */
    kind: text("kind").$type<"api" | "runner" | "execution">().notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull(),
    executionId: text("execution_id"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    lastUsedAt: at("last_used_at"),
    expiresAt: at("expires_at"),
    revokedAt: at("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("api_tokens_hash_uq").on(t.tokenHash), index("api_tokens_ws_ix").on(t.workspaceId)],
);

/* ───────────── Projects ───────────── */

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    hue: integer("hue").notNull(),
    leadId: text("lead_id").references(() => users.id, { onDelete: "set null" }),
    nextIssueNumber: integer("next_issue_number").notNull().default(1),
    archivedAt: at("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("projects_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("projects_ws_key_uq").on(t.workspaceId, t.key),
  ],
);

export const repositories = pgTable(
  "repositories",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    provider: text("provider").$type<"github" | "local">().notNull(),
    name: text("name").notNull(),
    location: text("location").notNull(),
    defaultBranch: text("default_branch").notNull(),
    config: jsonb("config").$type<RepositoryConfig>().notNull(),
    /** When a webhook last said something useful about it, to the minute. HELIX asks more often while it is null. */
    lastEventAt: at("last_event_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("repositories_ws_id_uq").on(t.workspaceId, t.id),
    index("repositories_project_ix").on(t.workspaceId, t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const applications = pgTable(
  "applications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    environment: text("environment").notNull(),
    ingestKey: text("ingest_key").notNull(),
    widget: jsonb("widget").$type<WidgetConfig>().notNull(),
    lastEventAt: at("last_event_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("applications_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("applications_key_uq").on(t.ingestKey),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const labels = pgTable(
  "labels",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    hue: integer("hue").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("labels_ws_name_uq").on(t.workspaceId, sql`lower(${t.name})`)],
);

/* ───────────── Issues ───────────── */

export const issues = pgTable(
  "issues",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    number: integer("number").notNull(),
    identifier: text("identifier").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    excerpt: text("excerpt").notNull().default(""),
    type: text("type").notNull(),
    status: text("status").notNull(),
    closedReason: text("closed_reason"),
    priority: text("priority").notNull(),
    severity: text("severity"),
    reporter: jsonb("reporter").$type<Actor>().notNull(),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    /** Denormalised: a label edit is rare, a list read is constant. Kept consistent by the labels service. */
    labelIds: jsonb("label_ids").$type<string[]>().notNull().default([]),
    parentId: text("parent_id"),
    duplicateOfId: text("duplicate_of_id"),
    environment: text("environment"),
    environmentInfo: jsonb("environment_info").$type<EnvironmentInfo>(),
    dueDate: at("due_date"),
    sortOrder: doublePrecision("sort_order").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    feedbackCount: integer("feedback_count").notNull().default(0),
    occurrenceCount: integer("occurrence_count").notNull().default(0),
    reopenedCount: integer("reopened_count").notNull().default(0),
    latestExecutionId: text("latest_execution_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: at("resolved_at"),
  },
  (t) => [
    unique("issues_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("issues_ws_identifier_uq").on(t.workspaceId, t.identifier),
    uniqueIndex("issues_project_number_uq").on(t.projectId, t.number),
    index("issues_ws_updated_ix").on(t.workspaceId, newest(t.updatedAt)),
    index("issues_ws_status_ix").on(t.workspaceId, t.status),
    index("issues_ws_created_ix").on(t.workspaceId, t.createdAt),
    index("issues_ws_resolved_ix").on(t.workspaceId, t.resolvedAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** Every status change, so resolution time, reopen rate and historical open counts are facts, not guesses. */
export const issueTransitions = pgTable(
  "issue_transitions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text("workspace_id").notNull(),
    issueId: text("issue_id").notNull(),
    projectId: text("project_id").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [
    index("issue_transitions_ws_at_ix").on(t.workspaceId, t.at),
    index("issue_transitions_issue_ix").on(t.issueId),
    foreignKey({ columns: [t.workspaceId, t.issueId], foreignColumns: [issues.workspaceId, issues.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    author: jsonb("author").$type<Actor>().notNull(),
    body: text("body").notNull(),
    anchor: jsonb("anchor").$type<{ path: string; line: number; side: "old" | "new"; sha: string }>(),
    /** What the service it was written on calls it, such as "github:review:12". Null for one written in HELIX. */
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    /**
     * Only for one from outside, which would come back with the next refresh. The row stays without its text, so that
     * HELIX knows not to store it again. Whoever reads or counts comments leaves these out.
     */
    deletedAt: at("deleted_at"),
    resolvedAt: at("resolved_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("comments_subject_ix").on(t.workspaceId, t.subjectType, t.subjectId, t.createdAt),
    uniqueIndex("comments_external_uq").on(t.workspaceId, t.subjectId, t.externalId),
  ],
);

export const links = pgTable(
  "links",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    kind: text("kind").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("links_uq").on(t.workspaceId, t.sourceType, t.sourceId, t.targetType, t.targetId, t.kind),
    index("links_target_ix").on(t.workspaceId, t.targetType, t.targetId),
  ],
);

export const activity = pgTable(
  "activity",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    projectId: text("project_id"),
    actor: jsonb("actor").$type<Actor>().notNull(),
    verb: text("verb").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_ws_ix").on(t.workspaceId, newest(t.id)),
    index("activity_subject_ix").on(t.workspaceId, t.subjectType, t.subjectId, newest(t.id)),
    index("activity_project_ix").on(t.workspaceId, t.projectId, newest(t.id)),
    // Who did what, newest first, for searching the history. GitHub and HELIX itself have a name but no id.
    index("activity_actor_ix").on(
      t.workspaceId,
      t.verb,
      sql`lower(coalesce(${t.actor}->>'id', ${t.actor}->>'name'))`,
      newest(t.id),
    ),
  ],
);

/* ───────────── Customers, feedback, diagnostics ───────────── */

export const customers = pgTable(
  "customers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    name: text("name").notNull(),
    email: text("email"),
    company: text("company"),
    plan: text("plan"),
    value: doublePrecision("value"),
    feedbackCount: integer("feedback_count").notNull().default(0),
    lastSeenAt: at("last_seen_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("customers_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("customers_external_uq").on(t.workspaceId, t.externalId).where(sql`${t.externalId} is not null`),
    index("customers_email_ix").on(t.workspaceId, sql`lower(${t.email})`),
  ],
);

export const recordings = pgTable(
  "recordings",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    applicationId: text("application_id").notNull(),
    customerId: text("customer_id"),
    startedAt: at("started_at").notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    sizeBytes: integer("size_bytes").notNull().default(0),
    chunkCount: integer("chunk_count").notNull().default(0),
    url: text("url"),
    environmentInfo: jsonb("environment_info").$type<EnvironmentInfo>(),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("recordings_ws_id_uq").on(t.workspaceId, t.id),
    index("recordings_expiry_ix").on(t.expiresAt),
    foreignKey({
      columns: [t.workspaceId, t.applicationId],
      foreignColumns: [applications.workspaceId, applications.id],
    }).onDelete("cascade"),
  ],
);

export const recordingChunks = pgTable(
  "recording_chunks",
  {
    recordingId: text("recording_id")
      .notNull()
      .references(() => recordings.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    blobKey: text("blob_key").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
  },
  (t) => [primaryKey({ columns: [t.recordingId, t.seq] })],
);

export const feedback = pgTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    applicationId: text("application_id"),
    customerId: text("customer_id"),
    submissionId: text("submission_id"),
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("new"),
    title: text("title").notNull(),
    excerpt: text("excerpt").notNull(),
    body: text("body").notNull(),
    issueId: text("issue_id"),
    recordingId: text("recording_id"),
    environmentInfo: jsonb("environment_info").$type<EnvironmentInfo>(),
    customFields: jsonb("custom_fields").$type<Record<string, string | boolean>>().notNull().default({}),
    attachmentCount: integer("attachment_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    notifiedAt: at("notified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("feedback_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("feedback_submission_uq").on(t.applicationId, t.submissionId).where(sql`${t.submissionId} is not null`),
    index("feedback_ws_created_ix").on(t.workspaceId, newest(t.createdAt)),
    index("feedback_issue_ix").on(t.workspaceId, t.issueId),
    index("feedback_customer_ix").on(t.workspaceId, t.customerId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    kind: text("kind").$type<"screenshot" | "file">().notNull(),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    blobKey: text("blob_key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("attachments_subject_ix").on(t.workspaceId, t.subjectType, t.subjectId)],
);

export const errorGroups = pgTable(
  "error_groups",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    applicationId: text("application_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    title: text("title").notNull(),
    culprit: text("culprit"),
    count: integer("count").notNull().default(0),
    firstSeenAt: at("first_seen_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    issueId: text("issue_id"),
    ignoredAt: at("ignored_at"),
  },
  (t) => [
    unique("error_groups_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("error_groups_fingerprint_uq").on(t.applicationId, t.fingerprint),
    index("error_groups_seen_ix").on(t.workspaceId, newest(t.lastSeenAt)),
    foreignKey({
      columns: [t.workspaceId, t.applicationId],
      foreignColumns: [applications.workspaceId, applications.id],
    }).onDelete("cascade"),
  ],
);

/** Only the latest occurrences of an error are kept, so how often it happened over time is counted here, per hour. */
export const errorCounts = pgTable(
  "error_counts",
  {
    workspaceId: text("workspace_id").notNull(),
    errorGroupId: text("error_group_id").notNull(),
    hour: at("hour").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.errorGroupId, t.hour] }),
    index("error_counts_hour_ix").on(t.workspaceId, t.hour),
    foreignKey({
      columns: [t.workspaceId, t.errorGroupId],
      foreignColumns: [errorGroups.workspaceId, errorGroups.id],
    }).onDelete("cascade"),
  ],
);

export const diagnostics = pgTable(
  "diagnostics",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    applicationId: text("application_id"),
    feedbackId: text("feedback_id"),
    recordingId: text("recording_id"),
    errorGroupId: text("error_group_id"),
    kind: text("kind").notNull(),
    level: text("level").notNull(),
    message: text("message").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    at: at("at").notNull(),
    offsetMs: integer("offset_ms"),
  },
  (t) => [
    index("diagnostics_feedback_ix").on(t.workspaceId, t.feedbackId, t.at),
    index("diagnostics_recording_ix").on(t.workspaceId, t.recordingId, t.at),
    index("diagnostics_group_ix").on(t.workspaceId, t.errorGroupId, newest(t.at)),
    index("diagnostics_at_ix").on(t.at),
  ],
);

/* ───────────── Agents and executions ───────────── */

export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    model: text("model"),
    command: jsonb("command").$type<string[]>().notNull().default([]),
    instructions: text("instructions").notNull().default(""),
    permissions: jsonb("permissions").$type<AgentPermissions>().notNull(),
    limits: jsonb("limits").$type<ExecutionLimits>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("agents_ws_id_uq").on(t.workspaceId, t.id)],
);

export const runners = pgTable(
  "runners",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    tokenId: text("token_id")
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    environment: text("environment").$type<"local" | "cloud">().notNull(),
    lastSeenAt: at("last_seen_at"),
    version: text("version"),
    platform: text("platform"),
    capabilities: jsonb("capabilities").$type<Runner["capabilities"]>().notNull().default([]),
    maxConcurrency: integer("max_concurrency").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [unique("runners_ws_id_uq").on(t.workspaceId, t.id), uniqueIndex("runners_token_uq").on(t.tokenId)],
);

export const executions = pgTable(
  "executions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    number: integer("number").notNull(),
    issueId: text("issue_id").notNull(),
    projectId: text("project_id").notNull(),
    repositoryId: text("repository_id").notNull(),
    agentId: text("agent_id").notNull(),
    /** The runner asked for at dispatch. Null means any runner in the environment. */
    requestedRunnerId: text("requested_runner_id"),
    runnerId: text("runner_id"),
    environment: text("environment").$type<"local" | "cloud">().notNull(),
    state: text("state").notNull(),
    currentActivity: text("current_activity"),
    failureReason: text("failure_reason"),
    failureDetail: text("failure_detail"),
    review: text("review"),
    reviewedBy: text("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: at("reviewed_at"),
    instructions: text("instructions").notNull().default(""),
    prompt: text("prompt").notNull().default(""),
    /** The pictures and files the prompt speaks of. */
    files: jsonb("files").$type<AgentFile[]>().notNull().default([]),
    permissions: jsonb("permissions").$type<AgentPermissions>().notNull(),
    limits: jsonb("limits").$type<ExecutionLimits>().notNull(),
    baseBranch: text("base_branch").notNull(),
    baseSha: text("base_sha"),
    headBranch: text("head_branch"),
    headSha: text("head_sha"),
    sessionRef: text("session_ref"),
    filesChanged: integer("files_changed").notNull().default(0),
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    commits: jsonb("commits").$type<Commit[]>().notNull().default([]),
    usage: jsonb("usage").$type<ExecutionUsage>().notNull(),
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    /** Latest status per evidence level, copied from `verifications` in the same transaction. */
    evidence: jsonb("evidence").$type<Record<string, string | null>>().notNull().default({}),
    agentSummary: text("agent_summary"),
    pullRequestId: text("pull_request_id"),
    previousExecutionId: text("previous_execution_id"),
    createdBy: jsonb("created_by").$type<Actor>().notNull(),
    createdAt: createdAt(),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("executions_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("executions_ws_number_uq").on(t.workspaceId, t.number),
    index("executions_issue_ix").on(t.workspaceId, t.issueId),
    index("executions_ws_created_ix").on(t.workspaceId, newest(t.createdAt)),
    index("executions_state_ix").on(t.workspaceId, t.state),
    foreignKey({ columns: [t.workspaceId, t.issueId], foreignColumns: [issues.workspaceId, issues.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.workspaceId, t.repositoryId],
      foreignColumns: [repositories.workspaceId, repositories.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.workspaceId, t.agentId], foreignColumns: [agents.workspaceId, agents.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** Work a runner can claim. Separate from executions: one execution leads to several jobs (execute, verify, push, merge). */
export const runnerJobs = pgTable(
  "runner_jobs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    executionId: text("execution_id").notNull(),
    kind: text("kind").$type<"execute" | "verify" | "push" | "merge">().notNull(),
    environment: text("environment").$type<"local" | "cloud">().notNull(),
    /** Set when only one runner can do it, e.g. the commits exist only in that runner's checkout. */
    runnerId: text("runner_id"),
    /** Agent kind the runner must have. Null for verify, push and merge. */
    requiresAgent: text("requires_agent"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    state: text("state")
      .$type<"queued" | "claimed" | "succeeded" | "failed" | "canceled">()
      .notNull()
      .default("queued"),
    control: text("control").$type<"continue" | "pause" | "cancel">().notNull().default("continue"),
    attempts: integer("attempts").notNull().default(0),
    claimedBy: text("claimed_by"),
    leaseTokenHash: text("lease_token_hash"),
    leaseExpiresAt: at("lease_expires_at"),
    createdAt: createdAt(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("runner_jobs_queue_ix").on(t.workspaceId, t.state, t.environment, t.createdAt),
    index("runner_jobs_execution_ix").on(t.executionId),
    foreignKey({
      columns: [t.workspaceId, t.executionId],
      foreignColumns: [executions.workspaceId, executions.id],
    }).onDelete("cascade"),
  ],
);

export const executionEvents = pgTable(
  "execution_events",
  {
    executionId: text("execution_id")
      .notNull()
      .references(() => executions.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind").notNull(),
    level: text("level").notNull(),
    title: text("title").notNull(),
    detail: text("detail"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    at: at("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.executionId, t.seq] }), index("execution_events_at_ix").on(t.at)],
);

/** Changed files of an execution or a pull request, stored so diffs open without the runner or GitHub. */
export const changedFiles = pgTable(
  "changed_files",
  {
    ownerType: text("owner_type").$type<"execution" | "pull_request">().notNull(),
    ownerId: text("owner_id").notNull(),
    position: integer("position").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    file: jsonb("file").$type<ChangedFile>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerType, t.ownerId, t.position] })],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    executionId: text("execution_id").notNull(),
    issueId: text("issue_id").notNull(),
    level: text("level").notNull(),
    status: text("status").notNull(),
    source: text("source").notNull(),
    actor: jsonb("actor").$type<Actor>().notNull(),
    headSha: text("head_sha"),
    summary: text("summary").notNull().default(""),
    checks: jsonb("checks").$type<CheckResult[]>().notNull().default([]),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("verifications_execution_ix").on(t.workspaceId, t.executionId, t.createdAt),
    foreignKey({
      columns: [t.workspaceId, t.executionId],
      foreignColumns: [executions.workspaceId, executions.id],
    }).onDelete("cascade"),
  ],
);

export interface RemoteReviewer {
  /** GitHub's id of the person, which stays when they change their name. */
  id: string;
  name: string;
  decision: "approved" | "changes_requested" | "dismissed";
  headSha: string;
  reviewId: number;
  submittedAt: string;
}

export const pullRequests = pgTable(
  "pull_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    repositoryId: text("repository_id").notNull(),
    executionId: text("execution_id"),
    issueId: text("issue_id"),
    provider: text("provider").$type<"github" | "local">().notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    state: text("state").notNull(),
    url: text("url"),
    author: jsonb("author").$type<Actor>().notNull(),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull(),
    headSha: text("head_sha"),
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    filesChanged: integer("files_changed").notNull().default(0),
    commits: jsonb("commits").$type<Commit[]>().notNull().default([]),
    checks: text("checks"),
    review: text("review"),
    /** The latest decision of each reviewer on GitHub, whichever commit it was about. `review` is derived from them. */
    reviewers: jsonb("reviewers").$type<RemoteReviewer[]>().notNull().default([]),
    /** When HELIX last asked GitHub for all there is to know about it. */
    refreshedAt: at("refreshed_at"),
    mergeRequestedAt: at("merge_requested_at"),
    mergedAt: at("merged_at"),
    mergeSha: text("merge_sha"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("pull_requests_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("pull_requests_number_uq").on(t.repositoryId, t.number),
    index("pull_requests_issue_ix").on(t.workspaceId, t.issueId),
    foreignKey({
      columns: [t.workspaceId, t.repositoryId],
      foreignColumns: [repositories.workspaceId, repositories.id],
    }).onDelete("cascade"),
  ],
);

/* ───────────── Knowledge, views, notifications ───────────── */

export const documents = pgTable(
  "documents",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id"),
    parentId: text("parent_id"),
    title: text("title").notNull().default(""),
    icon: text("icon"),
    excerpt: text("excerpt").notNull().default(""),
    body: text("body").notNull().default(""),
    version: integer("version").notNull().default(1),
    sortOrder: doublePrecision("sort_order").notNull().default(0),
    updatedBy: jsonb("updated_by").$type<Actor>().notNull(),
    archivedAt: at("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("documents_ws_id_uq").on(t.workspaceId, t.id)],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    workspaceId: text("workspace_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    actor: jsonb("actor").$type<Actor>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.version] })],
);

export const savedViews = pgTable(
  "saved_views",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    query: text("query").notNull(),
    display: jsonb("display").$type<ViewDisplay>().notNull(),
    shared: boolean("shared").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("saved_views_ws_ix").on(t.workspaceId)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    /** The comment that `body` quotes. The quote goes when the comment is deleted. */
    commentId: text("comment_id"),
    actor: jsonb("actor").$type<Actor>().notNull(),
    readAt: at("read_at"),
    archivedAt: at("archived_at"),
    snoozedUntil: at("snoozed_until"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_user_ix").on(t.workspaceId, t.userId, newest(t.createdAt))],
);

/* ───────────── Integrations and automation ───────────── */

export const integrations = pgTable(
  "integrations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    status: text("status").$type<"connected" | "error" | "disabled">().notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** AES-256-GCM, keyed from HELIX_SECRET_KEY. */
    secretCipher: text("secret_cipher"),
    /** For GitHub: verifies inbound webhooks. Encrypted the same way. */
    webhookSecretCipher: text("webhook_secret_cipher"),
    permissions: jsonb("permissions").$type<{ label: string; granted: boolean }[]>().notNull().default([]),
    /** Whoever saved it last, and so may own what is behind it. Null for a token, or when nobody wrote it down. */
    configuredBy: text("configured_by").references(() => users.id, { onDelete: "set null" }),
    lastCheckedAt: at("last_checked_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integrations_ws_kind_uq").on(t.workspaceId, t.kind)],
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    events: jsonb("events").$type<string[]>().notNull(),
    secretCipher: text("secret_cipher").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastDeliveryAt: at("last_delivery_at"),
    lastStatus: integer("last_status"),
    failureCount: integer("failure_count").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("webhooks_ws_ix").on(t.workspaceId)],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<"pending" | "delivered" | "failed">().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    responseStatus: integer("response_status"),
    error: text("error"),
    createdAt: createdAt(),
    deliveredAt: at("delivered_at"),
  },
  (t) => [index("webhook_deliveries_hook_ix").on(t.webhookId, newest(t.createdAt))],
);

export const automations = pgTable(
  "automations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id"),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    trigger: text("trigger").notNull(),
    conditions: jsonb("conditions").$type<AutomationCondition[]>().notNull().default([]),
    actions: jsonb("actions").$type<AutomationAction[]>().notNull(),
    runCount: integer("run_count").notNull().default(0),
    lastRunAt: at("last_run_at"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("automations_trigger_ix").on(t.workspaceId, t.trigger)],
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    automationId: text("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    status: text("status").$type<"succeeded" | "skipped" | "failed">().notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    detail: text("detail").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("automation_runs_ix").on(t.automationId, newest(t.createdAt))],
);

/* ───────────── Infrastructure ───────────── */

/** The sync log. Old rows are pruned; a client further behind than the oldest row bootstraps again. */
export const syncLog = pgTable(
  "sync_log",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    changes: jsonb("changes").$type<SyncChange[]>().notNull(),
    /** When set, only this user receives the row (notifications). Others receive an empty delta, keeping seq gap-free. */
    audienceUserId: text("audience_user_id"),
    mutationId: text("mutation_id"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.seq] }), index("sync_log_created_ix").on(t.createdAt)],
);

/** Durable background work: at-least-once, with retries and backoff. Handlers must be idempotent. */
export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    workspaceId: text("workspace_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** At most one unfinished job per key. */
    dedupeKey: text("dedupe_key"),
    state: text("state").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(8),
    runAt: at("run_at").notNull().defaultNow(),
    lockedUntil: at("locked_until"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("jobs_queue_ix").on(t.state, t.runAt),
    uniqueIndex("jobs_dedupe_uq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null and ${t.state} in ('queued', 'running')`),
  ],
);

/** One row per searchable object, for content clients do not hold in memory. */
export const searchDocuments = pgTable(
  "search_documents",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    id: text("id").notNull(),
    parentType: text("parent_type"),
    parentId: text("parent_id"),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    tsv: tsvector("tsv")
      .notNull()
      .generatedAlwaysAs(
        sql`setweight(to_tsvector('simple', left(title, 1000)), 'A') || setweight(to_tsvector('english', left(body, 200000)), 'B')`,
      ),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.type, t.id] }),
    index("search_documents_tsv_ix").using("gin", t.tsv),
    index("search_documents_title_trgm_ix").using("gin", sql`${t.title} gin_trgm_ops`),
    index("search_documents_body_trgm_ix").using("gin", sql`left(${t.body}, 2000) gin_trgm_ops`),
    index("search_documents_parent_ix").on(t.workspaceId, t.parentType, t.parentId),
    // The hash in "<owner id>/<hash>". Compared byte by byte, so that the start of one is enough to find it.
    index("search_documents_commit_ix")
      .on(t.workspaceId, sql`(split_part(${t.id}, '/', 2)) COLLATE "C"`)
      .where(sql`${t.type} = 'commit'`),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actor: jsonb("actor").$type<Actor>().notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    ip: text("ip"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_ws_ix").on(t.workspaceId, newest(t.id))],
);
