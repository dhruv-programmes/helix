import {
  type AutomationAction,
  type AutomationCondition,
  type BodyOf,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  DEFAULT_WIDGET_CONFIG,
} from "@helix/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { type DomainEvent, write } from "../src/kernel/write.ts";
import { conditionHolds } from "../src/services/automation-engine.ts";
import { createFeedback } from "../src/services/feedback.ts";
import { type Client, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
let db: TestServer["ctx"]["db"];
beforeAll(async () => {
  server = await testServer();
  db = server.ctx.db;
}, 60_000);
afterAll(() => server.close());

const addProject = (client: Client, key = "HEL") =>
  client.call("projects.create", { body: { key, name: `Shop ${key}` } });
const report = (client: Client, projectId: string, extra: Partial<BodyOf<"issues.create">> = {}) =>
  client.call("issues.create", { body: { projectId, title: "Checkout hangs", ...extra } as never });
const addRule = (client: Client, body: Partial<BodyOf<"automations.create">> & { actions: AutomationAction[] }) =>
  client.call("automations.create", {
    body: { name: "Rule", projectId: null, enabled: true, trigger: "issue.created", conditions: [], ...body },
  });
const runsOf = (client: Client, id: string) => client.call("automations.runs", { params: { id } });
const issueNow = (client: Client, id: string) => client.call("issues.get", { params: { id } });
const emit = async (client: Client, event: DomainEvent) => {
  await write(server.ctx, systemCaller(client.workspaceId), (w) => w.event(event));
  await server.drain();
};
const say = async (client: Client, projectId: string, customerId: string | null = null) => {
  const row = await write(server.ctx, systemCaller(client.workspaceId), (w) =>
    createFeedback(w, { projectId, customerId, source: "widget", kind: "bug", body: "The checkout never finishes" }),
  );
  await server.drain();
  return row;
};

describe("conditions", () => {
  const facts = {
    issue: { priority: "high", labelIds: ["lbl_a", "lbl_b"], title: "Checkout hangs", assigneeId: null, count: 12 },
    from: "todo",
  };
  it.each<[string, AutomationCondition["op"], unknown, boolean]>([
    ["issue.priority", "is", "high", true],
    ["issue.priority", "is", "low", false],
    ["issue.priority", "is_not", "low", true],
    ["from", "is", "todo", true],
    ["issue.priority", "in", ["urgent", "high"], true],
    ["issue.priority", "in", ["low"], false],
    ["issue.labelIds", "is", "lbl_b", true],
    ["issue.labelIds", "is_not", "lbl_b", false],
    ["issue.labelIds", "contains", "lbl_a", true],
    ["issue.labelIds", "contains", "lbl", false],
    ["issue.title", "contains", "CHECKOUT", true],
    ["issue.count", "gt", 10, true],
    ["issue.count", "gt", "12", false],
    ["issue.count", "lt", 13, true],
    ["issue.title", "gt", 1, false],
    ["issue.assigneeId", "is", null, true],
    ["issue.assigneeId", "exists", true, false],
    ["issue.assigneeId", "exists", false, true],
    ["issue.priority", "exists", true, true],
    // A field that is not there matches nothing, not even "is not".
    ["issue.nothing", "is_not", "x", false],
    ["issue.nothing", "exists", true, false],
    ["issue.nothing", "exists", false, true],
    ["issue.nothing.deeper", "lt", 5, false],
    ["issue.constructor", "exists", true, false],
    ["__proto__.polluted", "exists", false, true],
  ])("%s %s %j is %s", (field, op, value, expected) => {
    expect(conditionHolds({ field, op, value } as AutomationCondition, facts)).toBe(expected);
  });
});

describe("running rules", () => {
  it("applies every action to the issue, as the rule, and records the run", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    const project = await addProject(owner);
    const label = await owner.call("labels.create", { body: { name: "Payments", hue: 10 } });
    const rule = await addRule(owner, {
      name: "Payments first",
      projectId: project.id,
      conditions: [{ field: "issue.title", op: "contains", value: "checkout" }],
      actions: [
        { type: "set_priority", priority: "urgent" },
        { type: "add_label", labelId: label.id },
        { type: "assign", userId: member.userId },
        { type: "add_comment", body: "Looking into it" },
        { type: "notify", userIds: [owner.userId], message: "A checkout problem" },
      ],
    });
    const other = await addProject(owner, "OPS");
    const issue = await report(owner, project.id);
    const elsewhere = await report(owner, other.id);
    const different = await report(owner, project.id, { title: "Typo" });
    await server.drain();

    expect(await issueNow(owner, issue.id)).toMatchObject({
      priority: "urgent",
      labelIds: [label.id],
      assigneeId: member.userId,
      commentCount: 1,
    });
    expect(await issueNow(owner, elsewhere.id)).toMatchObject({ priority: "none" });
    expect(await issueNow(owner, different.id)).toMatchObject({ priority: "none" });
    expect(await runsOf(owner, rule.id)).toMatchObject([
      { status: "succeeded", subjectType: "issue", subjectId: issue.id, detail: expect.stringContaining("Commented") },
    ]);
    const [comment] = await db.select().from(schema.comments).where(eq(schema.comments.subjectId, issue.id));
    expect(comment?.author).toEqual({ type: "automation", id: rule.id, name: "Payments first" });
    const latest = (await syncChanges(owner)).filter((change) => change.collection === "automations").at(-1);
    expect(latest).toMatchObject({ id: rule.id, data: { runCount: 1 } });
  });

  it("turns feedback into an issue first, whatever the order of the actions", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const customerId = createId("customer");
    await db
      .insert(schema.customers)
      .values({ id: customerId, workspaceId: owner.workspaceId, name: "Ann", plan: "pro" });
    const rule = await addRule(owner, {
      trigger: "feedback.created",
      conditions: [{ field: "customer.plan", op: "is", value: "pro" }],
      actions: [
        { type: "set_priority", priority: "high" },
        { type: "create_issue", projectId: null },
      ],
    });
    await say(owner, project.id);
    const feedback = await say(owner, project.id, customerId);
    const issues = await db.select().from(schema.issues).where(eq(schema.issues.workspaceId, owner.workspaceId));
    expect(issues).toMatchObject([{ priority: "high", type: "bug", feedbackCount: 1 }]);
    const [linked] = await db.select().from(schema.feedback).where(eq(schema.feedback.id, feedback.id));
    expect(linked).toMatchObject({ issueId: issues[0]?.id, status: "linked" });
    expect(await runsOf(owner, rule.id)).toMatchObject([{ status: "succeeded" }]);
  });

  it("turns an error into an issue in the chosen project", async () => {
    const owner = await server.workspace();
    const [project, target] = [await addProject(owner), await addProject(owner, "OPS")];
    const shared = { workspaceId: owner.workspaceId, projectId: project.id };
    const applicationId = createId("application");
    await db.insert(schema.applications).values({
      ...shared,
      id: applicationId,
      name: "Web",
      environment: "production",
      ingestKey: createId("application"),
      widget: DEFAULT_WIDGET_CONFIG,
    });
    const id = createId("errorGroup");
    await db
      .insert(schema.errorGroups)
      .values({ ...shared, id, applicationId, fingerprint: "f", title: "TypeError: x is undefined", count: 3 });
    await addRule(owner, { trigger: "error_group.created", actions: [{ type: "create_issue", projectId: target.id }] });
    await emit(owner, {
      name: "error_group.created",
      subject: { type: "error_group", id },
      projectId: project.id,
      payload: {},
    });
    const issues = await db.select().from(schema.issues).where(eq(schema.issues.workspaceId, owner.workspaceId));
    expect(issues).toMatchObject([{ projectId: target.id, identifier: "OPS-1", occurrenceCount: 3 }]);
    const [group] = await db.select().from(schema.errorGroups).where(eq(schema.errorGroups.id, id));
    expect(group?.issueId).toBe(issues[0]?.id);
  });

  it("undoes everything when one action fails, says why, and lets other rules run", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const label = await owner.call("labels.create", { body: { name: "Gone", hue: 1 } });
    const broken = await addRule(owner, {
      actions: [
        { type: "set_priority", priority: "urgent" },
        { type: "add_label", labelId: label.id },
      ],
    });
    const fine = await addRule(owner, { actions: [{ type: "set_status", status: "todo" }] });
    await db.delete(schema.labels).where(eq(schema.labels.id, label.id));
    const issue = await report(owner, project.id);
    await server.drain();

    expect(await issueNow(owner, issue.id)).toMatchObject({ priority: "none", status: "todo", labelIds: [] });
    expect(await runsOf(owner, broken.id)).toMatchObject([
      { status: "failed", detail: "Nothing was changed. One of the labels no longer exists" },
    ]);
    expect(await runsOf(owner, fine.id)).toMatchObject([{ status: "succeeded" }]);
    const failed = and(eq(schema.jobs.workspaceId, owner.workspaceId), eq(schema.jobs.state, "queued"));
    expect(await db.select().from(schema.jobs).where(failed)).toEqual([]);
  });

  it("tries again when the fault was not the rule's, and does not repeat the rules that ran", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const unlucky = await addRule(owner, { actions: [{ type: "set_priority", priority: "urgent" }] });
    const fine = await addRule(owner, { actions: [{ type: "add_comment", body: "Hello" }] });
    const issue = await report(owner, project.id);
    // Stands in for a database that has a bad moment: only this rule's run cannot be written.
    await db.execute(
      sql.raw(`create function unlucky() returns trigger language plpgsql as $$
      begin if new.automation_id = '${unlucky.id}' then raise exception 'busy'; end if; return new; end $$`),
    );
    await db.execute(
      sql`create trigger unlucky before insert on automation_runs for each row execute function unlucky()`,
    );
    try {
      await server.drain().catch(() => {});
    } finally {
      await db.execute(sql`drop trigger unlucky on automation_runs`);
      await db.execute(sql`drop function unlucky`);
    }
    expect(await runsOf(owner, unlucky.id)).toEqual([]);
    expect(await runsOf(owner, fine.id)).toMatchObject([{ status: "succeeded" }]);
    await db
      .update(schema.jobs)
      .set({ runAt: new Date(0) })
      .where(eq(schema.jobs.state, "queued"));
    await server.drain();
    expect(await runsOf(owner, unlucky.id)).toMatchObject([{ status: "succeeded" }]);
    expect(await runsOf(owner, fine.id)).toHaveLength(1);
    expect(await issueNow(owner, issue.id)).toMatchObject({ priority: "urgent", commentCount: 1 });
  });

  it("runs once per event, even when the event is processed again", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const rule = await addRule(owner, { actions: [{ type: "add_comment", body: "Hello" }] });
    const issue = await report(owner, project.id);
    await server.drain();
    await db
      .update(schema.jobs)
      .set({ state: "queued", runAt: new Date(0) })
      .where(and(eq(schema.jobs.workspaceId, owner.workspaceId), eq(schema.jobs.kind, "domain_event")));
    await server.drain();
    expect(await runsOf(owner, rule.id)).toHaveLength(1);
    expect(await issueNow(owner, issue.id)).toMatchObject({ commentCount: 1 });
  });

  it("stops rules that keep setting each other off", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const rule = (to: string, status: "todo" | "backlog") =>
      addRule(owner, {
        trigger: "issue.status_changed",
        conditions: [{ field: "to", op: "is", value: to }],
        actions: [{ type: "set_status", status }],
      });
    const [back, forth] = [await rule("todo", "backlog"), await rule("backlog", "todo")];
    const issue = await report(owner, project.id);
    await owner.call("issues.update", { params: { id: issue.id }, body: { status: "todo" } });
    await server.drain();
    const runs = [...(await runsOf(owner, back.id)), ...(await runsOf(owner, forth.id))];
    expect(runs.map((run) => run.status).sort()).toEqual(["skipped", "succeeded", "succeeded", "succeeded"]);
    expect(runs.find((run) => run.status === "skipped")?.detail).toContain("set each other off");
  });

  it("treats an approving review as the approval trigger", async () => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const issue = await report(owner, project.id);
    const rule = await addRule(owner, {
      trigger: "execution.approved",
      actions: [{ type: "set_status", status: "resolved" }],
    });
    const about = { subject: { type: "issue" as const, id: issue.id }, projectId: project.id };
    await emit(owner, { ...about, name: "execution.reviewed", payload: { decision: "rejected" } });
    expect(await runsOf(owner, rule.id)).toEqual([]);
    await emit(owner, { ...about, name: "execution.reviewed", payload: { execution: { review: "approved" } } });
    expect(await runsOf(owner, rule.id)).toMatchObject([{ status: "succeeded" }]);
  });
});

describe("starting agents", () => {
  const setUp = async (repositories = 1) => {
    const owner = await server.workspace();
    const project = await addProject(owner);
    const { workspaceId } = owner;
    const agentId = createId("agent");
    await db.insert(schema.agents).values({
      id: agentId,
      workspaceId,
      name: "Claude",
      kind: "claude_code",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
    });
    for (let n = 0; n < repositories; n++)
      await db.insert(schema.repositories).values({
        id: createId("repository"),
        workspaceId,
        projectId: project.id,
        provider: "github",
        name: `acme/shop-${n}`,
        location: `https://github.com/acme/shop-${n}.git`,
        defaultBranch: "main",
        config: DEFAULT_REPOSITORY_CONFIG,
      });
    const actions: AutomationAction[] = [{ type: "dispatch_agent", agentId, environment: "local" }];
    return { owner, project, actions };
  };
  const executions = (client: Client) =>
    db.select().from(schema.executions).where(eq(schema.executions.workspaceId, client.workspaceId));

  it("starts the agent with its own permissions, in the project's repository", async () => {
    const { owner, project, actions } = await setUp();
    const rule = await addRule(owner, { actions });
    const issue = await report(owner, project.id);
    await server.drain();
    expect(await executions(owner)).toMatchObject([
      {
        issueId: issue.id,
        state: "queued",
        permissions: DEFAULT_AGENT_PERMISSIONS,
        limits: DEFAULT_EXECUTION_LIMITS,
        createdBy: { type: "automation", id: rule.id },
      },
    ]);
  });

  it.each([0, 2])("does not guess when the project has %i repositories", async (repositories) => {
    const { owner, project, actions } = await setUp(repositories);
    const rule = await addRule(owner, { actions });
    await report(owner, project.id);
    await server.drain();
    expect(await executions(owner)).toEqual([]);
    expect(await runsOf(owner, rule.id)).toMatchObject([
      { status: "skipped", detail: expect.stringMatching(/no repository|several repositories/) },
    ]);
  });

  it("does not restart a failing agent forever, or while one is working", async () => {
    const { owner, project, actions } = await setUp();
    const rule = await addRule(owner, { trigger: "execution.failed", actions });
    const issue = await report(owner, project.id);
    const failed = {
      name: "execution.failed",
      subject: { type: "issue" as const, id: issue.id },
      projectId: project.id,
    };
    const all = eq(schema.executions.issueId, issue.id);
    for (let round = 0; round < 4; round++) {
      await emit(owner, { ...failed, payload: {} });
      if (round === 0) await emit(owner, { ...failed, payload: {} });
      await db.update(schema.executions).set({ state: "failed" }).where(all);
    }
    expect(await executions(owner)).toHaveLength(3);
    const details = (await runsOf(owner, rule.id)).flatMap((run) => (run.status === "skipped" ? run.detail : []));
    expect(details).toHaveLength(2);
    expect(details.join()).toMatch(/already started 3 runs.*already working on/);
  });

  it("does not start an agent again when the last one only asked a question", async () => {
    const { owner, project, actions } = await setUp();
    await addRule(owner, { trigger: "execution.failed", actions });
    const issue = await report(owner, project.id);
    const failed = {
      name: "execution.failed",
      subject: { type: "issue" as const, id: issue.id },
      projectId: project.id,
    };
    await emit(owner, { ...failed, payload: { execution: { state: "failed", failureReason: "needs_answer" } } });
    expect(await executions(owner)).toEqual([]);
    await emit(owner, { ...failed, payload: { execution: { state: "failed", failureReason: "timeout" } } });
    expect(await executions(owner)).toHaveLength(1);
  });

  it("refuses once the rule's author may no longer start agents, until someone who may saves it", async () => {
    const { owner, project, actions } = await setUp();
    const admin = await server.member(owner, "admin");
    const rule = await addRule(admin, { actions });
    const membership = and(
      eq(schema.memberships.workspaceId, owner.workspaceId),
      eq(schema.memberships.userId, admin.userId),
    );
    await db.update(schema.memberships).set({ role: "viewer" }).where(membership);
    await report(owner, project.id);
    await server.drain();
    expect(await executions(owner)).toEqual([]);
    expect(await runsOf(owner, rule.id)).toMatchObject([
      { status: "failed", detail: expect.stringContaining("can no longer start agents") },
    ]);

    await owner.call("automations.update", { params: { id: rule.id }, body: { actions } });
    await report(owner, project.id);
    await server.drain();
    expect(await executions(owner)).toHaveLength(1);
  });
});

describe("saving rules", () => {
  it("refuses things that do not exist in this workspace", async () => {
    const [owner, stranger] = [await server.workspace(), await server.workspace("Other")];
    const theirs = {
      project: await addProject(stranger),
      label: await stranger.call("labels.create", { body: { name: "Theirs", hue: 1 } }),
    };
    const save = (body: Partial<BodyOf<"automations.create">>) =>
      owner.raw("automations.create", {
        body: {
          name: "Rule",
          projectId: null,
          enabled: true,
          trigger: "issue.created",
          conditions: [],
          actions: [{ type: "set_status", status: "todo" }],
          ...body,
        },
      });
    const refused: [Partial<BodyOf<"automations.create">>, string][] = [
      [{ projectId: theirs.project.id }, "projectId"],
      [{ actions: [{ type: "add_label", labelId: theirs.label.id }] }, "actions.0.labelId"],
      [{ actions: [{ type: "assign", userId: stranger.userId }] }, "actions.0.userId"],
      [{ actions: [{ type: "notify", userIds: [owner.userId, stranger.userId], message: "x" }] }, "actions.0.userIds"],
      [
        { actions: [{ type: "dispatch_agent", agentId: createId("agent"), environment: "local" }] },
        "actions.0.agentId",
      ],
      [{ actions: [{ type: "create_issue", projectId: null }] }, "actions.0.type"],
      [{ conditions: [{ field: "issue.priority", op: "in", value: "high" }] }, "conditions.0.value"],
      [{ conditions: [{ field: "count", op: "gt", value: "many" }] }, "conditions.0.value"],
    ];
    for (const [body, field] of refused) {
      const response = await save(body);
      expect(response.statusCode, field).toBe(400);
      expect(response.json().error.fields).toHaveProperty([field]);
    }
    expect((await save({})).statusCode).toBe(200);
  });

  it("lets a rule with a missing label be turned off, but not on", async () => {
    const owner = await server.workspace();
    const label = await owner.call("labels.create", { body: { name: "Gone", hue: 1 } });
    const { id } = await addRule(owner, { actions: [{ type: "add_label", labelId: label.id }] });
    await db.delete(schema.labels).where(eq(schema.labels.id, label.id));
    const update = (enabled: boolean) => owner.raw("automations.update", { params: { id }, body: { enabled } });
    expect((await update(false)).json()).toMatchObject({ enabled: false });
    expect((await update(true)).statusCode).toBe(400);
  });

  it("belongs to the admins of one workspace", async () => {
    const owner = await server.workspace();
    const actions: AutomationAction[] = [{ type: "set_status", status: "todo" }];
    const rule = await addRule(owner, { actions });
    const [member, stranger] = [await server.member(owner, "member"), await server.workspace("Other")];
    const params = { id: rule.id };
    expect((await member.raw("automations.update", { params, body: { enabled: false } })).statusCode).toBe(403);
    expect((await stranger.raw("automations.update", { params, body: { enabled: false } })).statusCode).toBe(404);
    expect((await stranger.raw("automations.delete", { params })).statusCode).toBe(404);
    expect((await stranger.raw("automations.runs", { params })).statusCode).toBe(404);
    expect(await runsOf(owner, rule.id)).toEqual([]);
  });

  it("does not let a token save a rule that does more than the token may", async () => {
    const owner = await server.workspace();
    const { secret } = await owner.call("tokens.create", {
      body: { name: "Rules", scopes: ["automations.manage"], expiresInDays: null },
    });
    const response = await server.anonymous.raw(
      "automations.create",
      {
        body: {
          name: "Rule",
          projectId: null,
          enabled: true,
          trigger: "issue.created",
          conditions: [],
          actions: [{ type: "set_status", status: "resolved" }],
        },
      },
      { authorization: `Bearer ${secret}` },
    );
    expect(response.statusCode).toBe(403);
  });
});
