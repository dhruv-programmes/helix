import { createId, DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS, formatReference } from "@helix/contracts";
import { and, eq, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const status = async (work: Promise<unknown>) =>
  work.then(
    () => 200,
    (error: { status: number }) => error.status,
  );
const setup = async () => {
  const owner = await server.workspace();
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  return { owner, projectId: project.id };
};
const create = (by: Client, projectId: string, title = "Checkout hangs", more: object = {}) =>
  by.call("issues.create", { body: { projectId, title, ...more } });
const get = (by: Client, id: string) => by.call("issues.get", { params: { id } });
const update = (by: Client, id: string, body: object) => by.call("issues.update", { params: { id }, body });
const inbox = async (client: Client) => (await client.call("sync.bootstrap")).tables.notifications;

/** Feedback, as the widget would have stored it. */
async function insertFeedback(
  owner: Client,
  projectId: string,
  more: Partial<typeof schema.feedback.$inferInsert> = {},
) {
  const id = createId("feedback");
  await server.ctx.db.insert(schema.feedback).values({
    id,
    workspaceId: owner.workspaceId,
    projectId,
    source: "widget",
    kind: "bug",
    title: "Broken",
    excerpt: "Broken",
    body: "Broken",
    ...more,
  });
  return id;
}

describe("reading and creating", () => {
  it("finds an issue by id or identifier, in its own workspace only", async () => {
    const { owner, projectId } = await setup();
    const issue = await create(owner, projectId, "Checkout hangs", { description: "Since **Monday**" });
    expect(issue).toMatchObject({ identifier: "HEL-1", description: "Since **Monday**", excerpt: "Since Monday" });
    expect((await get(owner, "hel-1")).id).toBe(issue.id);
    const other = await setup();
    expect(await status(get(other.owner, issue.id))).toBe(404);
    expect(await status(get(other.owner, "HEL-1"))).toBe(404);
    expect(await status(create(other.owner, projectId))).toBe(404);
    const viewer = await server.member(owner, "viewer");
    expect((await get(viewer, issue.id)).id).toBe(issue.id);
    expect(await status(create(viewer, projectId))).toBe(403);
  });

  it("answers a repeated create with a conflict, and spends no number on it", async () => {
    const { owner, projectId } = await setup();
    const id = createId("issue");
    await create(owner, projectId, "Once", { id });
    expect(await status(create(owner, projectId, "Twice", { id }))).toBe(409);
    expect((await create(owner, projectId, "Next")).identifier).toBe("HEL-2");
  });

  it("takes feedback along, or creates nothing when some of it is not here", async () => {
    const { owner, projectId } = await setup();
    const feedbackIds = [await insertFeedback(owner, projectId), await insertFeedback(owner, projectId)];
    const issue = await create(owner, projectId, "Broken", { feedbackIds: [...feedbackIds, feedbackIds[0]] });
    expect(issue.feedbackCount).toBe(2);
    const linked = await server.ctx.db.select().from(schema.feedback).where(eq(schema.feedback.issueId, issue.id));
    expect(linked.map((f) => [f.id, f.status]).sort()).toEqual(feedbackIds.map((id) => [id, "linked"]).sort());
    const other = await setup();
    const foreign = await insertFeedback(other.owner, other.projectId);
    expect(await status(create(owner, projectId, "Theirs", { feedbackIds: [foreign] }))).toBe(404);
    expect(await status(get(owner, "HEL-2"))).toBe(404);
  });

  it("copies every word of the reports it is made from, and who and where from the first of them", async () => {
    const { owner, projectId } = await setup();
    const { id: customerId } = await owner.call("customers.create", { body: { name: "Ada", email: "ada@shop.test" } });
    const long = `${"The total is wrong. ".repeat(60)}\nIt was 12.50 at the end.`;
    const unknown = { release: null, browser: null, os: null, device: null, viewport: null, locale: null };
    const environmentInfo = { ...unknown, url: "https://shop.test/cart", environment: "production" };
    const first = await insertFeedback(owner, projectId, { body: long, customerId, environmentInfo });
    const second = await insertFeedback(owner, projectId, { body: "Same here", environmentInfo: null });
    const issue = await create(owner, projectId, "Wrong total", {
      description: "Seen since Monday",
      feedbackIds: [first, second],
      quoteFeedback: true,
    });
    expect(issue.description).toMatch(/^Seen since Monday\n\nCustomers reported:\n\n> The total is wrong\./);
    expect(issue.description).toContain("> It was 12.50 at the end.\n\n> Same here");
    expect(issue).toMatchObject({
      environment: "production",
      environmentInfo,
      reporter: { type: "customer", id: customerId, name: "Ada" },
      feedbackCount: 2,
    });
    // Whoever writes the description themselves gets exactly that.
    const third = await insertFeedback(owner, projectId, { body: "Another" });
    const own = await create(owner, projectId, "Own words", { description: "Mine", feedbackIds: [third] });
    expect([own.description, own.reporter.type]).toEqual(["Mine", "user"]);

    const other = await setup();
    const foreign = await insertFeedback(other.owner, other.projectId, { body: "Not yours" });
    const theirs = create(owner, projectId, "Theirs", { feedbackIds: [foreign], quoteFeedback: true });
    expect(await status(theirs)).toBe(404);
  });

  it("does not replace a description someone else wrote in the meantime", async () => {
    const { owner, projectId } = await setup();
    const { id } = await create(owner, projectId, "Text", { description: "First" });
    const mine = { description: "First, by me", basedOn: "First" };
    expect((await update(owner, id, mine)).description).toBe("First, by me");
    // The same request again, because its answer was lost.
    expect(await status(update(owner, id, mine))).toBe(200);
    await expect(update(owner, id, { description: "First, by you", basedOn: "First" })).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
    expect((await get(owner, id)).description).toBe("First, by me");
    // Agents and scripts that do not say what they started from work as before.
    expect((await update(owner, id, { description: "New" })).description).toBe("New");
  });

  it("does not make a description longer than it can be edited", async () => {
    const { owner, projectId } = await setup();
    const feedbackIds = [];
    for (let i = 0; i < 7; i++) feedbackIds.push(await insertFeedback(owner, projectId, { body: "x".repeat(18_000) }));
    const issue = await create(owner, projectId, "Long", { feedbackIds, quoteFeedback: true });
    expect(issue.description.length).toBeLessThanOrEqual(100_000);
    expect(issue.description).toMatch(/The text of 2 more reports did not fit\.$/);
    expect(issue.feedbackCount).toBe(7);
  });

  it("explains a due date or label that makes no sense", async () => {
    const { owner, projectId } = await setup();
    await expect(create(owner, projectId, "A", { dueDate: "soon" })).rejects.toMatchObject({
      status: 400,
      fields: { dueDate: "Not a date" },
    });
    const other = await server.workspace("Other");
    const label = await other.call("labels.create", { body: { name: "Theirs", hue: 1 } });
    expect(await status(create(owner, projectId, "A", { labelIds: [label.id] }))).toBe(400);
  });
});

describe("updating", () => {
  it("keeps an earlier identifier working after a move, in links too", async () => {
    const { owner, projectId } = await setup();
    const other = await owner.call("projects.create", { body: { key: "WEB", name: "Web" } });
    const issue = await create(owner, projectId);
    expect((await update(owner, issue.id, { projectId: other.id })).identifier).toBe("WEB-1");
    expect((await get(owner, "HEL-1")).id).toBe(issue.id);
    const mention = await create(owner, projectId, "Mention", { description: "See HEL-1, not UTF-8 or HEL-900" });
    const links = await server.ctx.db.select().from(schema.links).where(eq(schema.links.sourceId, mention.id));
    expect(links.map((l) => l.targetId)).toEqual([issue.id]);
    await owner.call("projects.update", { params: { id: projectId }, body: { archived: true } });
    expect(await status(update(owner, issue.id, { projectId }))).toBe(400);
  });

  it("gives a reason to closed issues and to no others", async () => {
    const { owner, projectId } = await setup();
    const { id } = await create(owner, projectId);
    expect((await update(owner, id, { closedReason: "not_a_bug" })).closedReason).toBeNull();
    expect((await update(owner, id, { status: "closed" })).closedReason).toBe("wont_fix");
    expect((await update(owner, id, { closedReason: "not_a_bug" })).closedReason).toBe("not_a_bug");
    expect((await update(owner, id, { status: "resolved" })).closedReason).toBeNull();
  });

  it("does not record an update that changes nothing", async () => {
    const { owner, projectId } = await setup();
    const issue = await create(owner, projectId, "Same", { priority: "high" });
    await server.drain();
    const again = await update(owner, issue.id, { priority: "high", title: "Same" });
    expect(again.updatedAt).toBe(issue.updatedAt);
    const { items } = await owner.call("activity.list", { query: { subjectType: "issue", subjectId: issue.id } });
    expect(items.map((a) => a.verb)).toEqual(["issue.created"]);
    // The client still hears back, so it can drop its optimistic copy.
    expect((await syncChanges(owner)).at(-1)).toMatchObject({ id: issue.id });
  });

  it("notifies people the first time a description mentions them", async () => {
    const { owner, projectId } = await setup();
    const [maya, sam] = [await server.member(owner, "member", "Maya"), await server.member(owner, "member", "Sam")];
    const at = (who: Client) => formatReference({ type: "user", id: who.userId }, "@someone");
    const issue = await create(owner, projectId, "A", { description: `Ask ${at(maya)}` });
    await update(owner, issue.id, { description: `Ask ${at(maya)} or ${at(sam)}` });
    expect((await inbox(maya)).map((n) => n.kind)).toEqual(["mention"]);
    expect((await inbox(sam)).map((n) => n.kind)).toEqual(["mention"]);
    expect(await inbox(owner)).toEqual([]);
  });
});

describe("bulk changes", () => {
  it("changes every issue, or none when one is not here", async () => {
    const { owner, projectId } = await setup();
    const [keep, add, drop] = await Promise.all(
      ["Keep", "Add", "Drop"].map((name) => owner.call("labels.create", { body: { name, hue: 1 } })),
    );
    if (!keep || !add || !drop) throw new Error("labels missing");
    const issues = await Promise.all(
      ["One", "Two", "Three"].map((title) => create(owner, projectId, title, { labelIds: [keep.id, drop.id] })),
    );
    const ids = issues.map((issue) => issue.id);
    const stranger = await setup();
    const foreign = await create(stranger.owner, stranger.projectId);
    const patch = { priority: "urgent" as const, status: "todo" as const };
    const change = { patch, addLabelIds: [add.id], removeLabelIds: [drop.id] };
    expect(await status(owner.call("issues.bulk", { body: { ids: [...ids, foreign.id], ...change } }))).toBe(404);
    expect((await get(owner, ids[0] as string)).priority).toBe("none");
    // Repeated ids count once.
    const result = await owner.call("issues.bulk", { body: { ids: [...ids, ids[0] as string], ...change } });
    expect(result).toEqual({ updated: 3 });
    for (const id of ids)
      expect(await get(owner, id)).toMatchObject({ priority: "urgent", status: "todo", labelIds: [keep.id, add.id] });
  });

  it("lets overlapping bulk changes in opposite order both finish", async () => {
    const { owner, projectId } = await setup();
    const ids = (await Promise.all(["One", "Two", "Three"].map((t) => create(owner, projectId, t)))).map((i) => i.id);
    const results = await Promise.all([
      owner.raw("issues.bulk", { body: { ids, patch: { priority: "high" } } }),
      owner.raw("issues.bulk", { body: { ids: ids.toReversed(), patch: { type: "task" } } }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    for (const id of ids) expect(await get(owner, id)).toMatchObject({ priority: "high", type: "task" });
  });
});

describe("deleting", () => {
  it("removes everything that belonged to the issue, and frees what only pointed at it", async () => {
    const { owner, projectId } = await setup();
    const maya = await server.member(owner, "member", "Maya");
    const issue = await create(owner, projectId, "Doomed", { assigneeId: maya.userId });
    const child = await create(owner, projectId, "Child", { parentId: issue.id, description: `Part of HEL-1` });
    const comment = await owner.call("comments.create", {
      body: { subjectType: "issue", subjectId: issue.id, body: `Compare ${child.identifier}` },
    });
    const feedbackId = await insertFeedback(owner, projectId, { issueId: issue.id, status: "linked" });
    const { db, storage } = server.ctx;
    const workspaceId = owner.workspaceId;
    const files = [
      { subjectType: "issue", subjectId: issue.id, blobKey: `${workspaceId}/files/a` },
      { subjectType: "comment", subjectId: comment.id, blobKey: `${workspaceId}/files/b` },
      { subjectType: "feedback", subjectId: feedbackId, blobKey: `${workspaceId}/files/c` },
    ];
    for (const file of files) {
      await storage.put(file.blobKey, Buffer.from("x"), "text/plain");
      await db.insert(schema.attachments).values({
        ...file,
        id: createId("attachment"),
        workspaceId,
        kind: "file",
        filename: "x",
        mime: "text/plain",
        size: 1,
      });
    }

    expect(await status(maya.call("issues.delete", { params: { id: issue.id } }))).toBe(403);
    const stranger = await server.workspace("Other");
    expect(await status(stranger.call("issues.delete", { params: { id: issue.id } }))).toBe(404);
    await owner.call("issues.delete", { params: { id: "HEL-1" } });
    await server.drain();

    expect(await status(get(owner, issue.id))).toBe(404);
    const [links, comments, search] = await Promise.all([
      db
        .select()
        .from(schema.links)
        .where(or(eq(schema.links.sourceId, issue.id), eq(schema.links.targetId, issue.id))),
      db.select().from(schema.comments).where(eq(schema.comments.subjectId, issue.id)),
      db
        .select()
        .from(schema.searchDocuments)
        .where(or(eq(schema.searchDocuments.id, issue.id), eq(schema.searchDocuments.parentId, issue.id))),
    ]);
    expect([links, comments, search]).toEqual([[], [], []]);
    expect(await inbox(maya)).toEqual([]);
    expect((await get(owner, child.id)).parentId).toBeNull();
    const stored = await Promise.all(files.map(async (file) => (await storage.get(file.blobKey)) !== null));
    expect(stored).toEqual([false, false, true]);
    const [left] = await db.select().from(schema.feedback).where(eq(schema.feedback.id, feedbackId));
    expect(left).toMatchObject({ issueId: null, status: "new" });
    const [entry] = (await owner.call("audit.list")).items;
    expect(entry).toMatchObject({ action: "issue.deleted", data: { identifier: "HEL-1", title: "Doomed" } });
  });

  it("waits for a working agent to be stopped", async () => {
    const { owner, projectId } = await setup();
    const issue = await create(owner, projectId);
    const { db } = server.ctx;
    const workspaceId = owner.workspaceId;
    const shape = { permissions: DEFAULT_AGENT_PERMISSIONS, limits: DEFAULT_EXECUTION_LIMITS };
    const [agentId, repositoryId, id] = [createId("agent"), createId("repository"), createId("execution")];
    await db.insert(schema.agents).values({ id: agentId, workspaceId, name: "Claude", kind: "claude_code", ...shape });
    await db.insert(schema.repositories).values({
      id: repositoryId,
      workspaceId,
      projectId,
      provider: "local",
      name: "shop",
      location: "/srv/shop",
      defaultBranch: "main",
      config: {} as never,
    });
    await db.insert(schema.executions).values({
      ...{ id, workspaceId, projectId, repositoryId, agentId, issueId: issue.id, number: 1, state: "running" },
      environment: "local",
      baseBranch: "main",
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
      createdBy: { type: "user", id: owner.userId, name: "Olive" },
      ...shape,
    });
    const remove = () => owner.call("issues.delete", { params: { id: issue.id } });
    expect(await status(remove())).toBe(409);
    await db.update(schema.executions).set({ state: "canceled" }).where(eq(schema.executions.id, id));
    await remove();
    expect((await syncChanges(owner)).filter((c) => c.op === "delete").map((c) => c.id)).toEqual(
      expect.arrayContaining([id, issue.id]),
    );
  });
});

describe("context", () => {
  it("collects what feedback and errors captured, and keeps errors when there is too much", async () => {
    const { owner, projectId } = await setup();
    const issue = await create(owner, projectId);
    const { db } = server.ctx;
    const workspaceId = owner.workspaceId;
    const application = await owner.call("applications.create", { params: { id: projectId }, body: { name: "Web" } });
    const base = { workspaceId, projectId, applicationId: application.id };
    const [recordingId, unrelated, groupId] = [createId("recording"), createId("recording"), createId("errorGroup")];
    for (const id of [recordingId, unrelated])
      await db.insert(schema.recordings).values({ ...base, id, startedAt: new Date(), expiresAt: new Date() });
    const feedbackId = await insertFeedback(owner, projectId, { issueId: issue.id, recordingId });
    await db
      .insert(schema.errorGroups)
      .values({ ...base, id: groupId, fingerprint: "f", title: "TypeError", issueId: issue.id });
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const diagnostic = { workspaceId, kind: "console", level: "info" };
    await db.insert(schema.diagnostics).values([
      ...Array.from({ length: 320 }, (_, i) => ({
        ...diagnostic,
        id: createId("diagnostic"),
        feedbackId,
        message: `log ${i}`,
        at: at(1),
      })),
      {
        ...diagnostic,
        id: createId("diagnostic"),
        errorGroupId: groupId,
        level: "error",
        message: "boom",
        at: at(500),
      },
      { ...diagnostic, id: createId("diagnostic"), message: "someone else's", at: at(1) },
    ]);
    const attachment = { workspaceId, kind: "screenshot" as const, filename: "a.png", mime: "image/png", size: 1 };
    for (const [subjectType, subjectId] of [
      ["issue", issue.id],
      ["feedback", feedbackId],
      ["feedback", createId("feedback")],
    ] as const)
      await db.insert(schema.attachments).values({
        ...attachment,
        id: createId("attachment"),
        subjectType,
        subjectId,
        blobKey: `${workspaceId}/files/x`,
      });

    const context = await owner.call("issues.context", { params: { id: issue.id } });
    expect(context.attachments.map((a) => a.subjectId).sort()).toEqual([feedbackId, issue.id].sort());
    expect(context.diagnostics).toHaveLength(300);
    expect(context.diagnostics[0]?.message).toBe("boom");
    expect(context.diagnostics.map((d) => d.message)).not.toContain("someone else's");
    expect(context.recordings.map((r) => r.id)).toEqual([recordingId]);
    const stranger = await server.workspace("Other");
    expect(await status(stranger.call("issues.context", { params: { id: issue.id } }))).toBe(404);
  });
});

describe("deleted labels", () => {
  it("cannot come back through an issue update", async () => {
    const { owner, projectId } = await setup();
    const label = await owner.call("labels.create", { body: { name: "Old", hue: 1 } });
    const issue = await create(owner, projectId, "A", { labelIds: [label.id] });
    await owner.call("labels.delete", { params: { id: label.id } });
    expect(await status(update(owner, issue.id, { labelIds: [label.id] }))).toBe(400);
    const rows = await server.ctx.db
      .select({ labelIds: schema.issues.labelIds })
      .from(schema.issues)
      .where(and(eq(schema.issues.workspaceId, owner.workspaceId), eq(schema.issues.id, issue.id)));
    expect(rows).toEqual([{ labelIds: [] }]);
  });
});
