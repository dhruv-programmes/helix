import {
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  type FeedbackKind,
} from "@helix/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { DOMAIN_EVENT_JOB, write } from "../src/kernel/write.ts";
import { EMAIL_JOB } from "../src/services/email.ts";
import { createFeedback, feedbackTitle } from "../src/services/feedback.ts";
import { createIssue } from "../src/services/issues.ts";
import { type Client, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

async function setup() {
  const owner = await server.workspace();
  const { workspaceId } = owner;
  const projectId = createId("project");
  await server.ctx.db.insert(schema.projects).values({ id: projectId, workspaceId, key: "HEL", name: "Shop", hue: 1 });
  return { owner, workspaceId, projectId };
}
const issueIn = (workspaceId: string, projectId: string, title: string, assigneeId: string | null = null) =>
  write(server.ctx, systemCaller(workspaceId), (w) =>
    createIssue(w, {
      projectId,
      title,
      description: "",
      type: "bug",
      status: "triage",
      priority: "none",
      severity: null,
      assigneeId,
      labelIds: [],
      parentId: null,
      environment: null,
      dueDate: null,
    }),
  );
const report = (client: Client, projectId: string, body: string, customerId: string | null = null) =>
  client.call("feedback.create", { body: { projectId, kind: "bug" as FeedbackKind, body, customerId } });
const jobsOf = (workspaceId: string, kind: string) =>
  server.ctx.db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.workspaceId, workspaceId), eq(schema.jobs.kind, kind)));
const countOn = async (issueId: string) =>
  (await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.id, issueId)))[0]?.feedbackCount;
const verbsOn = async (subjectId: string) =>
  (await server.ctx.db.select().from(schema.activity).where(eq(schema.activity.subjectId, subjectId)))
    .map((a) => a.verb)
    .sort();

/** A run with a pull request in which every text that people or agents write contains the quote. */
async function seedRun(
  workspaceId: string,
  projectId: string,
  issueId: string,
  { executionId, pullRequestId, quote }: { executionId: string; pullRequestId: string; quote: string },
) {
  const { db } = server.ctx;
  const [repositoryId, agentId] = [createId("repository"), createId("agent")];
  const actor = { type: "agent" as const, id: agentId, name: "Claude" };
  const commits = [{ sha: "a".repeat(40), message: `Fix it for ${quote}`, author: "HELIX Agent", committedAt: "" }];
  await db.insert(schema.repositories).values({
    id: repositoryId,
    workspaceId,
    projectId,
    provider: "local",
    name: "shop",
    location: "/srv/shop",
    defaultBranch: "main",
    config: DEFAULT_REPOSITORY_CONFIG,
  });
  const permissions = DEFAULT_AGENT_PERMISSIONS;
  const limits = DEFAULT_EXECUTION_LIMITS;
  await db
    .insert(schema.agents)
    .values({ id: agentId, workspaceId, name: "Claude", kind: "codex", permissions, limits });
  await db.insert(schema.executions).values({
    id: executionId,
    workspaceId,
    number: 1,
    issueId,
    projectId,
    repositoryId,
    agentId,
    environment: "local",
    state: "completed",
    permissions,
    limits,
    baseBranch: "main",
    prompt: `Fix what ${quote} reported`,
    instructions: `Ask ${quote}`,
    agentSummary: `${quote} can pay again`,
    failureDetail: quote,
    commits,
    usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    pullRequestId,
    createdBy: actor,
  });
  await db.insert(schema.executionEvents).values({
    executionId,
    seq: 0,
    workspaceId,
    kind: "log",
    level: "info",
    title: `Reading what "${quote}" wrote`,
    detail: quote,
    data: { said: `"${quote}"` },
    at: new Date(),
  });
  await db.insert(schema.verifications).values({
    id: createId("verification"),
    workspaceId,
    executionId,
    issueId,
    level: "agent_report",
    status: "passed",
    source: "agent",
    actor,
    summary: quote,
  });
  await db.insert(schema.pullRequests).values({
    id: pullRequestId,
    workspaceId,
    projectId,
    repositoryId,
    executionId,
    issueId,
    provider: "local",
    number: 1,
    title: `Let ${quote} pay`,
    body: quote,
    state: "open",
    author: actor,
    headBranch: "helix/hel-2",
    baseBranch: "main",
    commits,
  });
  await write(server.ctx, systemCaller(workspaceId), async (w) => {
    const parent = { type: "issue" as const, id: issueId };
    await w.index({ type: "execution", id: executionId, title: quote, body: quote, parent });
    await w.index({ type: "pull_request", id: pullRequestId, title: quote, body: quote, parent });
    await w.activity({ verb: "execution.failed", subject: { type: "execution", id: executionId }, data: { quote } });
  });
}

describe("feedback", () => {
  it("makes a title from the first sentence or line", () => {
    expect(feedbackTitle("The checkout hangs. I tried twice.")).toBe("The checkout hangs");
    expect(feedbackTitle("Hi. The checkout hangs")).toBe("Hi. The checkout hangs");
    expect(feedbackTitle("Export v2.1 fails\nmore detail")).toBe("Export v2.1 fails");
    const long = feedbackTitle(`${"word ".repeat(60)}`);
    expect(long.length).toBeLessThanOrEqual(90);
    expect(long.endsWith("…")).toBe(true);
  });

  it("stores the text, counts it for the customer, and tells clients and rules", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const maya = await owner.call("customers.create", { body: { name: "Maya", email: "maya@shop.test", plan: "pro" } });
    const body = "Payment page is blank.\n\nIt happens every morning.";
    const created = await report(owner, projectId, body, maya.id);
    expect(created).toMatchObject({ title: "Payment page is blank", body, status: "new", source: "manual" });

    const changes = await syncChanges(owner);
    const customer = changes.findLast((c) => c.collection === "customers")?.data;
    expect(customer).toMatchObject({ id: maya.id, feedbackCount: 1, lastSeenAt: created.createdAt });
    const [event] = await jobsOf(workspaceId, DOMAIN_EVENT_JOB);
    expect(event?.payload).toMatchObject({
      name: "feedback.created",
      payload: { feedback: { id: created.id }, customer: { plan: "pro", feedbackCount: 1 } },
    });
  });

  it("refuses viewers, and ids from another workspace", async () => {
    const { owner, projectId } = await setup();
    const other = await setup();
    const viewer = await server.member(owner, "viewer");
    const stranger = await other.owner.call("customers.create", { body: { name: "Stranger" } });
    const mine = await report(owner, projectId, "Something is wrong here");
    const theirIssue = await issueIn(other.workspaceId, other.projectId, "Theirs");

    await expect(report(viewer, projectId, "Something is wrong")).rejects.toMatchObject({ status: 403 });
    await expect(report(owner, other.projectId, "Something is wrong")).rejects.toMatchObject({ status: 404 });
    await expect(report(owner, projectId, "Something is wrong", stranger.id)).rejects.toMatchObject({ status: 404 });
    await expect(other.owner.call("feedback.get", { params: { id: mine.id } })).rejects.toMatchObject({ status: 404 });
    await expect(other.owner.call("feedback.context", { params: { id: mine.id } })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      other.owner.call("feedback.update", { params: { id: mine.id }, body: { kind: "feature" } }),
    ).rejects.toMatchObject({ status: 404 });
    for (const patch of [{ issueId: theirIssue.id }, { customerId: stranger.id }, { projectId: other.projectId }])
      await expect(owner.call("feedback.update", { params: { id: mine.id }, body: patch })).rejects.toMatchObject({
        status: 404,
      });
    expect(await owner.call("feedback.get", { params: { id: mine.id } })).toMatchObject({
      status: "new",
      issueId: null,
      customerId: null,
    });
  });

  it("answers a repeated id with a conflict instead of a second item", async () => {
    const { owner, projectId } = await setup();
    const body = { id: createId("feedback"), projectId, kind: "bug" as const, body: "Something is wrong here" };
    await owner.call("feedback.create", { body });
    await expect(owner.call("feedback.create", { body })).rejects.toMatchObject({ status: 409 });
  });
});

describe("linking", () => {
  it("keeps status, counts, activity and the assignee informed as feedback moves", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const dev = await server.member(owner, "member");
    const first = await issueIn(workspaceId, projectId, "First", dev.userId);
    const second = await issueIn(workspaceId, projectId, "Second");
    const item = await report(owner, projectId, "Checkout does nothing at all");
    const update = (body: object) => owner.call("feedback.update", { params: { id: item.id }, body });

    expect(await update({ issueId: first.id })).toMatchObject({ status: "linked", issueId: first.id });
    expect(await countOn(first.id)).toBe(1);
    expect(await verbsOn(first.id)).toContain("issue.feedback_linked");
    const inbox = await server.ctx.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, dev.userId), eq(schema.notifications.kind, "feedback")));
    expect(inbox).toHaveLength(1);

    await update({ issueId: second.id });
    expect([await countOn(first.id), await countOn(second.id)]).toEqual([0, 1]);
    expect(await verbsOn(first.id)).toContain("issue.feedback_unlinked");
    expect((await verbsOn(item.id)).filter((verb) => verb === "feedback.linked")).toHaveLength(2);

    expect(await update({ issueId: null })).toMatchObject({ status: "new", issueId: null });
    expect(await countOn(second.id)).toBe(0);
  });

  it("dismisses only feedback without an issue, and calls nothing linked without one", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const issue = await issueIn(workspaceId, projectId, "First");
    const item = await report(owner, projectId, "Checkout does nothing at all");
    const update = (body: object) => owner.call("feedback.update", { params: { id: item.id }, body });

    await expect(update({ status: "linked" })).rejects.toMatchObject({ status: 400 });
    expect(await update({ status: "dismissed" })).toMatchObject({ status: "dismissed" });
    expect(await update({ status: "new" })).toMatchObject({ status: "new" });
    await update({ issueId: issue.id });
    await expect(update({ status: "dismissed" })).rejects.toMatchObject({ status: 400 });
    expect(await update({ status: "dismissed", issueId: null })).toMatchObject({ status: "dismissed", issueId: null });
    expect(await countOn(issue.id)).toBe(0);
  });

  it("counts correctly when many items move in opposite directions at once", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const [a, b] = [await issueIn(workspaceId, projectId, "A"), await issueIn(workspaceId, projectId, "B")];
    const items = [];
    for (let i = 0; i < 6; i++) items.push(await report(owner, projectId, `Report number ${i} about checkout`));
    const link = (id: string, issueId: string) => owner.call("feedback.update", { params: { id }, body: { issueId } });
    await Promise.all(items.map((item, i) => link(item.id, i % 2 ? a.id : b.id)));
    await Promise.all(items.map((item, i) => link(item.id, i % 2 ? b.id : a.id)));
    expect([await countOn(a.id), await countOn(b.id)]).toEqual([3, 3]);
  });

  it("turns feedback into one issue that quotes it, even when two people convert it together", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const maya = await owner.call("customers.create", { body: { name: "Maya", email: "maya@shop.test" } });
    const environmentInfo = { ...EMPTY_ENVIRONMENT, environment: "staging", browser: "Firefox 140" };
    const item = await write(server.ctx, systemCaller(workspaceId), (w) =>
      createFeedback(w, {
        projectId,
        customerId: maya.id,
        source: "widget",
        kind: "feature",
        body: "Please add dark mode.\n# Not a heading",
        environmentInfo,
      }),
    );
    const convert = () => owner.raw("feedback.convert", { params: { id: item.id }, body: { priority: "high" } });
    const answers = await Promise.all([convert(), convert()]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);

    const issue = answers.find((a) => a.statusCode === 200)?.json();
    expect(issue).toMatchObject({
      title: "Please add dark mode",
      type: "feature",
      priority: "high",
      environment: "staging",
      environmentInfo,
      feedbackCount: 1,
      reporter: { type: "customer", id: maya.id, name: "Maya" },
    });
    expect(issue.description).toContain("> Please add dark mode.\n> # Not a heading");
    expect(await owner.call("feedback.get", { params: { id: item.id } })).toMatchObject({
      status: "linked",
      issueId: issue.id,
    });
  });
});

const EMPTY_ENVIRONMENT = {
  environment: null,
  release: null,
  url: null,
  browser: null,
  os: null,
  device: null,
  viewport: null,
  locale: null,
};

describe("telling customers", () => {
  it("sends one mail per customer and says why the rest were left out", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const other = await setup();
    const maya = await owner.call("customers.create", { body: { name: "Maya", email: "maya@shop.test" } });
    const silent = await owner.call("customers.create", { body: { name: "No address" } });
    const [one, two, three, anonymous, theirs] = [
      await report(owner, projectId, "The first report by Maya", maya.id),
      await report(owner, projectId, "The second report by Maya", maya.id),
      await report(owner, projectId, "A report without address", silent.id),
      await report(owner, projectId, "A report without customer"),
      await report(other.owner, other.projectId, "In another workspace"),
    ];
    const feedbackIds = [one.id, one.id, two.id, three.id, anonymous.id, theirs.id];
    const notify = () => owner.call("feedback.notify", { body: { feedbackIds, message: "Fixed in today's release." } });

    const before = await notify();
    expect(before.sent).toBe(0);
    expect(before.skipped.find((s) => s.feedbackId === one.id)?.reason).toContain("Connect an email integration");
    expect(await jobsOf(workspaceId, EMAIL_JOB)).toHaveLength(0);

    await server.ctx.db.insert(schema.integrations).values({
      id: createId("integration"),
      workspaceId,
      kind: "email",
      name: "Mail",
      status: "connected",
      config: { host: "mail.test", port: 25, secure: false, from: "team@shop.test" },
    });
    const after = await notify();
    expect(after.sent).toBe(1);
    expect(after.skipped.map((s) => s.feedbackId).sort()).toEqual([three.id, anonymous.id, theirs.id].sort());
    const mails = await jobsOf(workspaceId, EMAIL_JOB);
    expect(mails.map((mail) => mail.payload.to)).toEqual(["maya@shop.test"]);
    expect(mails[0]?.payload.text).toContain("Fixed in today's release.");
    // An address given to the widget is unverified, so mail never carries what the sender wrote.
    expect(JSON.stringify(mails[0]?.payload)).not.toContain("first report");
    const notified = await Promise.all(
      [one, two, three].map((item) => owner.call("feedback.get", { params: { id: item.id } })),
    );
    expect(notified.map((item) => item.notifiedAt !== null)).toEqual([true, true, false]);

    // Someone called the customer who has no address. That is recorded, and no mail goes out.
    const called = await owner.call("feedback.notify", {
      body: { feedbackIds: [three.id, theirs.id], message: "Called them.", delivery: "elsewhere" },
    });
    expect(called).toMatchObject({ sent: 0, skipped: [{ feedbackId: theirs.id }] });
    expect(await jobsOf(workspaceId, EMAIL_JOB)).toHaveLength(1);
    expect((await owner.call("feedback.get", { params: { id: three.id } })).notifiedAt).not.toBeNull();
  });
});

describe("customers", () => {
  it("moves counts with the feedback, and keeps addresses and ids unique", async () => {
    const { owner, projectId } = await setup();
    const maya = await owner.call("customers.create", { body: { name: "Maya", email: "maya@shop.test" } });
    const noor = await owner.call("customers.create", { body: { name: "Noor", externalId: "u-2" } });
    const item = await report(owner, projectId, "Something is wrong here", maya.id);
    await owner.call("feedback.update", { params: { id: item.id }, body: { customerId: noor.id } });
    const rows = await server.ctx.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.workspaceId, owner.workspaceId));
    expect(new Map(rows.map((row) => [row.name, row.feedbackCount]))).toEqual(
      new Map([
        ["Maya", 0],
        ["Noor", 1],
      ]),
    );

    await expect(
      owner.call("customers.create", { body: { name: "Copy", email: "MAYA@shop.test" } }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      owner.call("customers.update", { params: { id: maya.id }, body: { externalId: "u-2" } }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await owner.call("customers.update", { params: { id: maya.id }, body: { email: "maya@shop.test", value: 900 } }),
    ).toMatchObject({ value: 900 });
  });

  it("lets only admins of the same workspace erase a customer", async () => {
    const { owner } = await setup();
    const other = await setup();
    const member = await server.member(owner, "member");
    const maya = await owner.call("customers.create", { body: { name: "Maya" } });
    await expect(member.call("customers.delete", { params: { id: maya.id } })).rejects.toMatchObject({ status: 403 });
    await expect(other.owner.call("customers.delete", { params: { id: maya.id } })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("erases a customer whose id is also a JSON key or value", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const { db } = server.ctx;
    for (const externalId of ["title", "200", "true", 'a "quoted" id']) {
      const customer = await owner.call("customers.create", { body: { name: "Null", externalId } });
      const item = await write(server.ctx, systemCaller(workspaceId), (w) =>
        createFeedback(w, { projectId, customerId: customer.id, source: "widget", kind: "bug", body: "Broken" }),
      );
      const data = {
        title: `It says ${externalId}!`,
        code: 200,
        ok: true,
        none: null,
        list: [externalId, 1.5, {}, []],
      };
      await db.update(schema.activity).set({ data }).where(eq(schema.activity.subjectId, item.id));
      await owner.call("customers.delete", { params: { id: customer.id } });
      const [after] = await db.select().from(schema.activity).where(eq(schema.activity.subjectId, item.id));
      expect(after?.data).toEqual({ ...data, title: "It says [removed]!", list: ["[removed]", 1.5, {}, []] });
    }
  });

  it("erases a customer from every table and keeps what they reported as plain text", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const { db } = server.ctx;
    const [email, name] = ["zephyrine@private.test", "Zephyrine Quill"];
    const customer = await owner.call("customers.create", { body: { name, email, externalId: "acct-77812" } });
    const applicationId = createId("application");
    const recordingId = createId("recording");
    const context = { ...EMPTY_ENVIRONMENT, url: "https://shop.test/people/zephyrine@private.test" };
    await db.insert(schema.applications).values({
      id: applicationId,
      workspaceId,
      projectId,
      name: "Shop",
      environment: "production",
      ingestKey: applicationId,
      widget: {} as never,
    });
    await db.insert(schema.recordings).values({
      id: recordingId,
      workspaceId,
      projectId,
      applicationId,
      customerId: customer.id,
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 1000_000),
      environmentInfo: context,
    });
    const blobKey = `${workspaceId}/recordings/${recordingId}/0.json.gz`;
    await server.ctx.storage.put(blobKey, Buffer.from("x"), "application/gzip");
    await db
      .insert(schema.recordingChunks)
      .values({ recordingId, seq: 0, blobKey, startMs: 0, endMs: 1, sizeBytes: 1 });
    const item = await write(server.ctx, systemCaller(workspaceId), (w) =>
      createFeedback(w, {
        projectId,
        applicationId,
        customerId: customer.id,
        source: "widget",
        kind: "bug",
        body: `Write to ${email} or other.person@home.test about the empty cart.\nThanks, ${name}`,
        environmentInfo: context,
        customFields: { phone: "+49 30 1234" },
        recordingId,
      }),
    );
    await db.insert(schema.diagnostics).values({
      id: createId("diagnostic"),
      workspaceId,
      feedbackId: item.id,
      recordingId,
      kind: "console",
      level: "info",
      message: `signed in as ${email}`,
      at: new Date(),
    });
    const issue = await owner.call("feedback.convert", { params: { id: item.id }, body: {} });
    // A person wrote this one down, and only the report behind it names the customer.
    const written = await owner.call("issues.create", {
      body: { projectId, title: `${name} cannot pay`, description: `Reply to ${email}` },
    });
    const second = await write(server.ctx, systemCaller(workspaceId), (w) =>
      createFeedback(w, {
        projectId,
        applicationId,
        customerId: customer.id,
        source: "widget",
        kind: "bug",
        body: "Paying fails.",
      }),
    );
    await owner.call("feedback.update", { params: { id: second.id }, body: { issueId: written.id } });
    await owner.call("comments.create", {
      body: { subjectType: "issue", subjectId: written.id, body: `${name} called again, account acct-77812` },
    });
    const [executionId, pullRequestId] = [createId("execution"), createId("pullRequest")];
    await seedRun(workspaceId, projectId, written.id, { executionId, pullRequestId, quote: `${name} <${email}>` });
    // Copies of a title elsewhere: another issue's history, a notification, and what is left of a deleted issue.
    const other = await owner.call("issues.create", { body: { projectId, title: "Checkout" } });
    await owner.call("links.create", {
      body: { kind: "relates", sourceType: "issue", sourceId: other.id, targetType: "issue", targetId: written.id },
    });
    const helper = await server.member(owner, "member");
    await owner.call("issues.update", { params: { id: written.id }, body: { assigneeId: helper.userId } });
    const doomed = await owner.call("issues.create", { body: { projectId, title: `Call ${name}` } });
    await owner.call("feedback.update", { params: { id: second.id }, body: { issueId: doomed.id } });
    await owner.call("feedback.update", { params: { id: second.id }, body: { issueId: written.id } });
    await owner.call("issues.delete", { params: { id: doomed.id } });
    const [pullRequest] = await db.select().from(schema.pullRequests).where(eq(schema.pullRequests.id, pullRequestId));
    await db.insert(schema.pullRequests).values({
      ...(pullRequest as NonNullable<typeof pullRequest>),
      id: createId("pullRequest"),
      number: 2,
      issueId: null,
      executionId: null,
    });

    await owner.call("customers.delete", { params: { id: customer.id } });
    await server.drain();

    const kept = await owner.call("feedback.get", { params: { id: item.id } });
    expect(kept).toMatchObject({ customerId: null, recordingId: null, environmentInfo: null, customFields: {} });
    expect(kept.body).toContain("about the empty cart");
    const after = await db.select().from(schema.issues).where(eq(schema.issues.id, issue.id));
    expect(after[0]?.reporter).toEqual({ type: "customer", id: null, name: "Deleted customer" });
    expect(await owner.call("issues.get", { params: { id: written.id } })).toMatchObject({
      title: "[removed] cannot pay",
      reporter: { type: "user" },
    });
    const synced = (await syncChanges(owner)).filter(({ id }) => id === executionId || id === pullRequestId);
    expect(new Set(synced.map(({ collection }) => collection))).toEqual(new Set(["executions", "pullRequests"]));
    expect(await server.ctx.storage.get(blobKey)).toBeNull();
    expect((await syncChanges(owner)).at(-1)).toBeDefined();

    const tables = await server.ctx.handle.rows<{ name: string }>(
      sql`select table_name as name from information_schema.tables where table_schema = 'public'`,
    );
    expect(tables.length).toBeGreaterThan(30);
    const left: string[] = [];
    for (const { name: table } of tables) {
      const [found] = await server.ctx.handle.rows<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table)} t where t::text ~* 'zephyrine|acct-77812|other\\.person'`,
      );
      if (found?.n !== 0) left.push(`${table} ${found?.n}`);
    }
    expect(left).toEqual([]);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.workspaceId, workspaceId));
    expect(audit.map((entry) => [entry.action, entry.targetId])).toEqual(
      expect.arrayContaining([
        ["customer.erased", customer.id],
        ["issue.deleted", doomed.id],
      ]),
    );
    const told = await db.select().from(schema.notifications).where(eq(schema.notifications.userId, helper.userId));
    expect(told.map((row) => `${row.title} ${row.body}`).join()).toContain("[removed] cannot pay");
    // Whoever catches up after a while still hears that the deleted issue is gone.
    expect(await syncChanges(owner)).toContainEqual(expect.objectContaining({ op: "delete", id: doomed.id }));
  });
});
