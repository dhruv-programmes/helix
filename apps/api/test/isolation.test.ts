import {
  can,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_VIEW_DISPLAY,
  type EndpointName,
  endpoints,
  FILE_ROUTES,
} from "@helix/contracts";
import { eq, getTableColumns, is } from "drizzle-orm";
import { type AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { seedDemo } from "../src/cli/demo/index.ts";
import { sha256 } from "../src/kernel/crypto.ts";
import { type Client, ORIGIN, schema, type TestServer, testServer } from "./helpers.ts";

/**
 * Two companies on one server. The outsider owns their own workspace, so every capability check passes, and tries every
 * endpoint with ids that belong to the other company. The attempts are derived from the contract: an endpoint added
 * later is either covered or fails here.
 */
let server: TestServer;
let outsider: Client;
let companyId = "";
/** One id of every kind that belongs to the company. */
const theirs: Record<string, string> = {};
/** The same kinds, owned by the outsider. */
const own: Record<string, string> = {};
/** Every id the company has. */
let companyIds = new Set<string>();

const NAMES = Object.keys(endpoints) as EndpointName[];
const PATH_KIND: Record<string, string> = {
  auth: "session",
  members: "user",
  invites: "invite",
  tokens: "token",
  projects: "project",
  repositories: "repository",
  applications: "application",
  labels: "label",
  issues: "issue",
  comments: "comment",
  links: "link",
  feedback: "feedback",
  customers: "customer",
  "error-groups": "errorGroup",
  recordings: "recording",
  agents: "agent",
  runners: "runner",
  executions: "execution",
  "pull-requests": "pullRequest",
  documents: "document",
  views: "view",
  webhooks: "webhook",
  automations: "automation",
  files: "file",
};
const FIELD_KIND: Record<string, string> = {
  projectId: "project",
  repositoryId: "repository",
  agentId: "agent",
  runnerId: "runner",
  issueId: "issue",
  issueIds: "issue",
  duplicateOfId: "issue",
  excludeId: "issue",
  feedbackIds: "feedback",
  customerId: "customer",
  assigneeId: "user",
  leadId: "user",
  labelIds: "label",
  addLabelIds: "label",
  removeLabelIds: "label",
  previousExecutionId: "execution",
  subjectId: "issue",
  sourceId: "issue",
  targetId: "issue",
  attachmentIds: "file",
};
/** `parentId` and `ids` mean something else on each endpoint. */
const fieldKind = (name: EndpointName, field: string) => {
  if (field === "parentId") return name.startsWith("documents.") ? "document" : "issue";
  if (field === "ids") return name.startsWith("notifications.") ? "notification" : "issue";
  return FIELD_KIND[field];
};
/** Names of its own making, not references: ids a client may choose, and what other systems call a customer. */
const NOT_A_REFERENCE = new Set(["id", "externalId", "workspaceId"]);

const TABLES = Object.values(schema).filter(
  (value) => is(value, PgTable) && "workspaceId" in getTableColumns(value),
) as unknown as PgTable[];
const rowsOf = (table: PgTable, workspaceId: string) =>
  server.ctx.db
    .select()
    .from(table)
    .where(eq((getTableColumns(table) as Record<string, AnyPgColumn>).workspaceId as AnyPgColumn, workspaceId));
/** A fingerprint of everything the company has. */
const fingerprint = async () => {
  const all = await Promise.all(
    TABLES.map(async (table) => (await rowsOf(table, companyId)).map((row) => JSON.stringify(row)).sort()),
  );
  return sha256(JSON.stringify(all));
};

/** A valid body for every endpoint that needs one, made of the outsider's own things. */
const bodies = (): Partial<Record<EndpointName, Record<string, unknown>>> => {
  const run = {
    issueId: own.issue,
    repositoryId: own.repository,
    agentId: own.agent,
    permissions: DEFAULT_AGENT_PERMISSIONS,
  };
  const rule = {
    name: "Rule",
    projectId: null,
    enabled: true,
    trigger: "issue.created",
    conditions: [],
    actions: [{ type: "issue.add_label", labelId: own.label }],
  };
  return {
    "repositories.create": { provider: "local", name: "r", location: "/srv/r", defaultBranch: "main" },
    "applications.create": { name: "Web" },
    "issues.create": { projectId: own.project, title: "Mine" },
    "issues.bulk": { ids: [own.issue], patch: { title: "Changed" } },
    "comments.create": { subjectType: "issue", subjectId: own.issue, body: "Hello" },
    "comments.update": { body: "Changed" },
    "links.create": {
      sourceType: "issue",
      sourceId: own.issue,
      targetType: "issue",
      targetId: own.otherIssue,
      kind: "relates",
    },
    "feedback.create": { projectId: own.project, kind: "bug", body: "Broken" },
    "feedback.notify": { feedbackIds: [own.feedback], message: "Fixed" },
    "executions.dispatch": { ...run, environment: "local", limits: DEFAULT_EXECUTION_LIMITS },
    "executions.preview": run,
    "executions.control": { action: "cancel" },
    "executions.review": { decision: "approved", headSha: "a".repeat(40), note: "" },
    "executions.deliver": { headSha: "a".repeat(40) },
    "executions.evidence": { level: "deployment", status: "passed", summary: "Live" },
    "pullRequests.merge": { headSha: "a".repeat(40) },
    "projects.create": { key: "OTH", name: "Another" },
    "views.create": { name: "View", query: "", display: DEFAULT_VIEW_DISPLAY, shared: true },
    "notifications.update": { ids: [own.issue], read: true },
    "automations.create": rule,
    "assistant.ask": { question: "What happened?", subjectType: "issue", subjectId: own.issue },
  };
};
const queries: Partial<Record<EndpointName, Record<string, unknown>>> = {
  "issues.similar": { text: "Checkout button" },
  "comments.list": { subjectType: "issue" },
  "activity.list": { subjectType: "issue" },
};

const fieldsOf = (type: z.ZodType) => {
  const json = z.toJSONSchema(type, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, { type?: string }>;
  };
  return Object.entries(json.properties ?? {});
};
const references = (type: z.ZodType) =>
  fieldsOf(type).filter(([field]) => /(?:Id|Ids|^ids)$/.test(field) && !NOT_A_REFERENCE.has(field));

/** What came back may repeat the ids that were sent, and must hold no other id of the company. */
function leaked(text: string, sent: string): string[] {
  return [...new Set(text.match(/\b[a-z]{3}_[0-9a-z]{22}\b/g) ?? [])].filter(
    (id) => companyIds.has(id) && !sent.includes(id),
  );
}

beforeAll(async () => {
  server = await testServer();
  companyId = (await seedDemo(server.ctx, { forceNewWorkspace: true })).workspaceId;
  const insider = await server.member({ workspaceId: companyId } as Client, "owner");
  await insider.call("webhooks.create", { body: { url: "https://hooks.example.test/x", events: ["issue.created"] } });
  await insider.call("invites.create", { body: { email: "new@example.test", role: "member" } });
  await insider.call("tokens.create", { body: { name: "Script", scopes: ["workspace.read"], expiresInDays: null } });
  const first = async (table: PgTable) => (await rowsOf(table, companyId))[0]?.id as string;
  const s = schema;
  const kinds = {
    invite: s.invites,
    token: s.apiTokens,
    project: s.projects,
    repository: s.repositories,
    application: s.applications,
    label: s.labels,
    issue: s.issues,
    comment: s.comments,
    link: s.links,
    feedback: s.feedback,
    customer: s.customers,
    errorGroup: s.errorGroups,
    recording: s.recordings,
    agent: s.agents,
    runner: s.runners,
    execution: s.executions,
    pullRequest: s.pullRequests,
    document: s.documents,
    view: s.savedViews,
    webhook: s.webhooks,
    automation: s.automations,
    notification: s.notifications,
  };
  for (const [kind, table] of Object.entries(kinds)) theirs[kind] = await first(table);
  theirs.user = insider.userId;
  // What the server calls a session: the start of its hash.
  theirs.session = String((await rowsOf(s.sessions, companyId))[0]?.tokenHash).slice(0, 24);
  // Uploaded by the insider for a text they are still writing.
  theirs.file = createId("attachment");
  await server.ctx.db.insert(s.attachments).values({
    id: theirs.file,
    workspaceId: companyId,
    subjectType: "draft",
    subjectId: insider.userId,
    kind: "file",
    filename: "plan.txt",
    mime: "text/plain",
    size: 4,
    blobKey: `${companyId}/files/${theirs.file}/data`,
  });
  companyIds = new Set([companyId, insider.userId]);
  for (const table of TABLES)
    for (const row of await rowsOf(table, companyId)) if (typeof row.id === "string") companyIds.add(row.id);

  outsider = await server.workspace("Other company");
  const project = await outsider.call("projects.create", { body: { key: "OWN", name: "Mine" } });
  const issue = (title: string) => outsider.call("issues.create", { body: { projectId: project.id, title } });
  const repository = await outsider.call("repositories.create", {
    params: { id: project.id },
    body: { provider: "local", name: "mine", location: "/srv/mine", defaultBranch: "main" },
  });
  const agent = await outsider.call("agents.create", {
    body: {
      name: "Claude",
      kind: "claude_code",
      model: null,
      command: [],
      instructions: "",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      enabled: true,
    },
  });
  const report = await outsider.call("feedback.create", { body: { projectId: project.id, kind: "bug", body: "Slow" } });
  Object.assign(own, {
    project: project.id,
    issue: (await issue("Checkout button is slow")).id,
    otherIssue: (await issue("Another one")).id,
    repository: repository.id,
    agent: agent.id,
    feedback: report.id,
    label: (await outsider.call("labels.create", { body: { name: "mine", hue: 10 } })).id,
    document: (await outsider.call("documents.create", { body: { title: "Mine" } })).id,
    user: outsider.userId,
    customer: (await outsider.call("customers.create", { body: { name: "Mine" } })).id,
  });
  expect(Object.entries(theirs).filter(([, id]) => !id)).toEqual([]);
}, 120_000);
afterAll(() => server.close());

describe("another company's ids", () => {
  it("are not found on any address, and nothing of theirs changes", async () => {
    const before = await fingerprint();
    const answers: string[] = [];
    for (const name of NAMES) {
      const { path } = endpoints[name];
      if (!path.includes(":id")) continue;
      const kind = PATH_KIND[path.split("/")[1] ?? ""];
      expect(kind, `${name} is not covered: say in PATH_KIND what its id is`).toBeDefined();
      const id = theirs[kind as string] as string;
      const response = await outsider.raw(name, { params: { id }, query: queries[name], body: bodies()[name] ?? {} });
      expect(leaked(response.body, id), name).toEqual([]);
      if (response.statusCode !== 404) answers.push(`${name}: ${response.statusCode} ${response.body.slice(0, 200)}`);
    }
    expect(answers).toEqual([]);
    expect(await fingerprint()).toBe(before);
  }, 120_000);

  it("are refused in every field that refers to something, and nothing of theirs changes", async () => {
    const before = await fingerprint();
    const accepted: string[] = [];
    let tried = 0;
    for (const name of NAMES) {
      const def = endpoints[name];
      for (const part of ["body", "query"] as const)
        for (const [field, { type }] of references(def[part])) {
          const kind = fieldKind(name, field);
          expect(kind, `${name} is not covered: say in FIELD_KIND what ${field} refers to`).toBeDefined();
          const id = theirs[kind as string] as string;
          const mine = own[PATH_KIND[def.path.split("/")[1] ?? ""] ?? ""];
          if (def.path.includes(":id") && !mine) {
            // The outsider has none of these to edit. Creating one with the same field is covered above or below.
            continue;
          }
          const value = field.endsWith("Ids") || field === "ids" || type === "array" ? [id] : id;
          const base = part === "body" ? bodies()[name] : queries[name];
          const response = await outsider.raw(name, {
            params: { id: mine },
            query: queries[name],
            body: bodies()[name],
            [part]: { ...base, [field]: value },
          });
          tried++;
          expect(leaked(response.body, id), `${name} ${field}`).toEqual([]);
          expect(response.statusCode, `${name} ${field} ${response.body}`).toBeLessThan(500);
          if (response.statusCode < 400) accepted.push(`${name} ${field}`);
        }
    }
    expect(tried).toBeGreaterThan(35);
    // These narrow down what the caller may see anyway, so a foreign id selects nothing.
    expect(accepted).toEqual([
      "issues.bulk removeLabelIds",
      "issues.similar projectId",
      "issues.similar excludeId",
      "activity.list subjectId",
      "feedback.notify feedbackIds",
      "notifications.update ids",
    ]);
    expect(await fingerprint()).toBe(before);
  }, 120_000);

  it("cannot be hidden inside an automation or a mention", async () => {
    const before = await fingerprint();
    const actions = [
      { type: "assign", userId: theirs.user },
      { type: "add_label", labelId: theirs.label },
      { type: "create_issue", projectId: theirs.project },
      { type: "dispatch_agent", agentId: theirs.agent, environment: "local" },
      { type: "notify", userIds: [theirs.user], message: "Hello" },
    ];
    for (const action of actions) {
      const body = { ...bodies()["automations.create"], actions: [action] };
      const response = await outsider.raw("automations.create", { body });
      expect(response.statusCode, `${action.type} ${response.body}`).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    }
    const mention = `[@someone](helix:user/${theirs.user}) and [HEL-1](helix:issue/${theirs.issue})`;
    await outsider.call("comments.create", {
      body: { subjectType: "issue", subjectId: own.otherIssue as string, body: mention },
    });
    const links = await server.ctx.db
      .select()
      .from(schema.links)
      .where(eq(schema.links.sourceId, own.otherIssue as string));
    expect(links.filter((link) => companyIds.has(link.targetId))).toEqual([]);
    expect(await fingerprint()).toBe(before);
  });

  it("never appear in a list, a search or a snapshot", async () => {
    const lists = NAMES.filter((name) => endpoints[name].method === "GET" && !endpoints[name].path.includes(":"));
    const query: Partial<Record<EndpointName, Record<string, unknown>>> = {
      "sync.since": { since: 0 },
      "search.query": { q: "checkout" },
      "issues.similar": { text: "Pay button does nothing" },
      "comments.list": { subjectType: "issue", subjectId: own.issue },
    };
    for (const name of lists) {
      const response = await outsider.raw(name, { query: query[name] });
      if (name !== "integrations.githubRepos") expect(response.statusCode, `${name} ${response.body}`).toBe(200);
      expect(leaked(response.body, ""), name).toEqual([]);
    }
  }, 60_000);

  it("open no file and no recording", async () => {
    const [chunk] = await server.ctx.db
      .select()
      .from(schema.recordingChunks)
      .where(eq(schema.recordingChunks.recordingId, theirs.recording as string));
    expect(chunk).toBeDefined();
    const get = (url: string) =>
      server.app.inject({ method: "GET", url, headers: { origin: ORIGIN, ...outsider.headers } });
    const part = FILE_ROUTES.recordingChunk.replace(":id", theirs.recording as string).replace(":seq", "0");
    expect((await get(part)).statusCode).toBe(404);
    for (const file of await rowsOf(schema.attachments, companyId))
      expect((await get(FILE_ROUTES.download.replace(":id", file.id as string))).statusCode).toBe(404);
  });
});

describe("every endpoint", () => {
  it("asks who is calling, and what they may do", async () => {
    const viewer = await server.member(outsider, "viewer");
    const id = "iss_0000000000000000000000";
    for (const name of NAMES) {
      const { auth } = endpoints[name];
      if (auth === "public") continue;
      const params = { id, kind: "github" };
      expect((await server.anonymous.raw(name, { params, body: {} })).statusCode, name).toBe(401);
      if (auth !== "session" && !can("viewer", auth))
        expect((await viewer.raw(name, { params, body: {} })).statusCode, name).toBe(403);
    }
  }, 60_000);
});
