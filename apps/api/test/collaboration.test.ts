import { createId, DEFAULT_VIEW_DISPLAY, formatReference } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { write } from "../src/kernel/write.ts";
import { createComment } from "../src/services/comments.ts";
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
  const issue = (title: string, more: object = {}) =>
    owner.call("issues.create", { body: { projectId: project.id, title, ...more } });
  return { owner, projectId: project.id, issue };
};
const comment = (by: Client, issueId: string, body: string) =>
  by.call("comments.create", { body: { subjectType: "issue", subjectId: issueId, body } });
const inbox = async (client: Client) => (await client.call("sync.bootstrap")).tables.notifications;
const mention = (who: Client) => formatReference({ type: "user", id: who.userId }, "@someone");
/** Where the text of an object and its comments points. */
const mentionsFrom = async (sourceId: string) =>
  (
    await server.ctx.db
      .select()
      .from(schema.links)
      .where(and(eq(schema.links.sourceId, sourceId), eq(schema.links.kind, "mentions")))
  ).map((link) => link.targetId);

describe("comments", () => {
  it("counts, lists, indexes and records a comment", async () => {
    const { owner, projectId, issue } = await setup();
    const { id } = await issue("Checkout hangs");
    const added = await Promise.all(["First **bold**", "Second", "Third"].map((body) => comment(owner, id, body)));
    expect((await owner.call("issues.get", { params: { id } })).commentCount).toBe(3);
    const listed = await owner.call("comments.list", { query: { subjectType: "issue", subjectId: id } });
    expect(listed.map((c) => c.id).sort()).toEqual(added.map((c) => c.id).sort());
    const [entry] = await server.ctx.db
      .select()
      .from(schema.searchDocuments)
      .where(eq(schema.searchDocuments.id, added[0]?.id as string));
    expect(entry).toMatchObject({ type: "issue", parentType: "issue", parentId: id, body: "First bold" });
    const { items } = await owner.call("activity.list", { query: { projectId } });
    expect(items.filter((a) => a.verb === "comment.added")).toHaveLength(3);
  });

  it("sends the object again, so that open pages read its comments anew", async () => {
    const { owner, projectId } = await setup();
    const { id } = await owner.call("documents.create", { body: { title: "Runbook", projectId } });
    const since = (await owner.call("sync.bootstrap")).seq;
    const { id: commentId } = await owner.call("comments.create", {
      body: { subjectType: "document", subjectId: id, body: "Out of date" },
    });
    const sent = async () => (await syncChanges(owner, since)).filter((change) => change.id === id).length;
    expect(await sent()).toBe(1);
    await owner.call("comments.update", { params: { id: commentId }, body: { body: "Still out of date" } });
    expect(await sent()).toBe(2);
    await owner.call("comments.delete", { params: { id: commentId } });
    expect(await sent()).toBe(3);
  });

  it("stays inside its workspace and its capability", async () => {
    const { owner, issue } = await setup();
    const { id } = await issue("Private");
    const { id: commentId } = await comment(owner, id, "Hello");
    const stranger = await server.workspace("Other");
    expect(await status(comment(stranger, id, "Hi"))).toBe(404);
    const query = { subjectType: "issue" as const, subjectId: id };
    expect(await status(stranger.call("comments.list", { query }))).toBe(404);
    expect(await status(stranger.call("comments.delete", { params: { id: commentId } }))).toBe(404);
    expect(await status(comment(await server.member(owner, "viewer"), id, "Hi"))).toBe(403);
  });

  it("tells each person once: mentioned people about the mention, the others about the comment", async () => {
    const { owner, issue } = await setup();
    const people = await Promise.all(
      ["Assignee", "Earlier", "Mentioned", "Author"].map((name) => server.member(owner, "member", name)),
    );
    const [assignee, earlier, mentioned, author] = people as [Client, Client, Client, Client];
    const { id } = await issue("Checkout hangs", { assigneeId: assignee.userId });
    await comment(earlier, id, "I saw this too");
    const before = await Promise.all([owner, ...people].map(async (who) => (await inbox(who)).length));
    const stranger = await server.workspace("Other");
    await comment(
      author,
      id,
      `${mention(mentioned)} ${mention(assignee)} ${mention(stranger)} ${mention(author)} look`,
    );
    const kinds = await Promise.all(
      [owner, ...people].map(async (who, i) => {
        const all = await inbox(who);
        return all.slice(0, all.length - (before[i] ?? 0)).map((n) => n.kind);
      }),
    );
    expect(kinds).toEqual([["comment"], ["mention"], ["comment"], ["mention"], []]);
    expect(await inbox(stranger)).toEqual([]);
  });

  it("takes its text out of the notifications about it when it is deleted", async () => {
    const { owner, issue } = await setup();
    const reader = await server.member(owner, "member", "Reader");
    const { id } = await issue("Checkout hangs", { assigneeId: reader.userId });
    const n = schema.notifications;
    const bodies = async () =>
      (await inbox(reader)).filter((each) => each.subjectId === id && each.kind !== "assigned").map(({ body }) => body);
    const since = (await reader.call("sync.bootstrap")).seq;
    const first = await comment(owner, id, "The password is hunter2");
    const second = await comment(owner, id, `${mention(reader)} it is hunter2`);
    const old = await comment(owner, id, "Once more: hunter2");
    await comment(owner, id, "Something else");
    // One from before HELIX kept the comment with its notifications.
    await server.ctx.db.update(n).set({ commentId: null }).where(eq(n.commentId, old.id));
    expect(JSON.stringify(await syncChanges(reader, since))).toContain("hunter2");
    for (const each of [first, second, old]) await owner.call("comments.delete", { params: { id: each.id } });
    expect((await bodies()).sort()).toEqual(["", "", "", "Something else"]);
    const changes = await syncChanges(reader, since);
    expect(JSON.stringify(changes)).not.toContain("hunter2");
    expect(changes.filter((each) => each.collection === "notifications" && each.op === "upsert").length).toBe(4);
  });

  it("keeps a link as long as the description or any comment justifies it", async () => {
    const { owner, issue } = await setup();
    const [a, b, c] = [await issue("A"), await issue("B"), await issue("C")];
    const source = await issue("Source", { description: `See ${a.identifier}. \`\`\`unclosed` });
    const first = await comment(owner, source.id, `Also ${b.identifier}`);
    const second = await comment(owner, source.id, `Yes, ${b.identifier} and ${a.identifier}`);
    expect((await mentionsFrom(source.id)).sort()).toEqual([a.id, b.id].sort());

    await owner.call("comments.delete", { params: { id: first.id } });
    expect((await mentionsFrom(source.id)).sort()).toEqual([a.id, b.id].sort());
    await owner.call("issues.update", { params: { id: source.id }, body: { description: `Now ${c.identifier}` } });
    expect((await mentionsFrom(source.id)).sort()).toEqual([a.id, b.id, c.id].sort());
    await owner.call("comments.update", { params: { id: second.id }, body: { body: "Never mind" } });
    expect(await mentionsFrom(source.id)).toEqual([c.id]);
  });

  it("is edited by its author, and deleted by its author or an admin", async () => {
    const { owner, issue } = await setup();
    const [maya, sam] = [await server.member(owner, "member", "Maya"), await server.member(owner, "member", "Sam")];
    const { id: issueId } = await issue("Checkout hangs");
    const { id } = await comment(maya, issueId, "Tpyo");
    const edit = (by: Client) => by.call("comments.update", { params: { id }, body: { body: "Typo" } });
    const remove = (by: Client) => by.call("comments.delete", { params: { id } });
    expect([await status(edit(sam)), await status(edit(owner)), await status(remove(sam))]).toEqual([403, 403, 403]);
    expect((await edit(maya)).body).toBe("Typo");
    const results = await Promise.all([
      owner.raw("comments.delete", { params: { id } }),
      owner.raw("comments.delete", { params: { id } }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect((await owner.call("issues.get", { params: { id: issueId } })).commentCount).toBe(0);
    const search = await server.ctx.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.id, id));
    expect(search).toEqual([]);
  });

  it("resolves only comments placed on a line of code, by anyone who may comment", async () => {
    const { owner, projectId, issue } = await setup();
    const maya = await server.member(owner, "member", "Maya");
    const { id: issueId } = await issue("Checkout hangs");
    const plain = await comment(owner, issueId, "Hello");
    const resolve = (id: string, resolved: boolean) =>
      maya.call("comments.update", { params: { id }, body: { resolved } });
    expect(await status(resolve(plain.id, true))).toBe(400);
    const anchor = { path: "src/pay.ts", line: 3, side: "new" as const, sha: "abc" };
    const body = { subjectType: "issue" as const, subjectId: issueId, body: "Here", anchor };
    expect(await status(owner.call("comments.create", { body }))).toBe(400);

    const repository = await owner.call("repositories.create", {
      params: { id: projectId },
      body: { provider: "local", name: "shop", location: "/srv/shop", defaultBranch: "main" },
    });
    const pullRequestId = createId("pullRequest");
    await server.ctx.db.insert(schema.pullRequests).values({
      id: pullRequestId,
      workspaceId: owner.workspaceId,
      projectId,
      repositoryId: repository.id,
      provider: "local",
      number: 1,
      title: "Fix",
      state: "open",
      author: { type: "user", id: maya.userId, name: "Maya" },
      headBranch: "fix",
      baseBranch: "main",
    });
    const review = await owner.call("comments.create", {
      body: { ...body, subjectType: "pull_request", subjectId: pullRequestId },
    });
    expect((await inbox(maya)).map((n) => n.title)).toEqual(["Olive Owner commented on #1 Fix"]);
    const resolved = await resolve(review.id, true);
    expect(resolved).toMatchObject({ resolvedAt: expect.any(String), updatedAt: review.updatedAt });
    expect((await resolve(review.id, false)).resolvedAt).toBeNull();
  });

  it("can be written for someone else, such as an automation rule", async () => {
    const { owner, issue } = await setup();
    const { id } = await issue("Checkout hangs");
    const author = { type: "automation" as const, id: "aut_1", name: "Triage rule" };
    const row = await write(server.ctx, systemCaller(owner.workspaceId), (w) =>
      createComment(w, { subjectType: "issue", subjectId: id, body: "Sorted", author }),
    );
    expect(row.author).toEqual(author);
    expect((await inbox(owner)).map((n) => n.title)).toEqual(["Triage rule commented on HEL-1 Checkout hangs"]);
  });
});

describe("links", () => {
  const link = (by: Client, sourceId: string, targetId: string, kind: "relates" | "blocks" | "mentions") =>
    by.call("links.create", { body: { sourceType: "issue", sourceId, targetType: "issue", targetId, kind } });

  it("treats a relation as one fact from either side", async () => {
    const { owner, issue } = await setup();
    const [a, b] = [await issue("A"), await issue("B")];
    const forward = await link(owner, a.id, b.id, "relates");
    expect(await status(link(owner, b.id, a.id, "relates"))).toBe(409);
    for (const subjectId of [a.id, b.id]) {
      const { items } = await owner.call("activity.list", { query: { subjectType: "issue", subjectId } });
      expect(items[0]).toMatchObject({ verb: "link.added", data: { linkId: forward.id, kind: "relates" } });
    }
    await owner.call("links.delete", { params: { id: forward.id } });
    expect(await status(link(owner, b.id, a.id, "relates"))).toBe(200);
  });

  it("refuses self links, links that block both ways, and links written by hand as mentions", async () => {
    const { owner, issue } = await setup();
    const [a, b] = [await issue("A"), await issue("B", { description: "Like HEL-1" })];
    expect(await status(link(owner, a.id, a.id, "relates"))).toBe(400);
    expect(await status(link(owner, a.id, b.id, "mentions"))).toBe(400);
    const both = await Promise.all([
      owner.raw("links.create", {
        body: { sourceType: "issue", sourceId: a.id, targetType: "issue", targetId: b.id, kind: "blocks" },
      }),
      owner.raw("links.create", {
        body: { sourceType: "issue", sourceId: b.id, targetType: "issue", targetId: a.id, kind: "blocks" },
      }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const { tables } = await owner.call("sync.bootstrap");
    const fromText = tables.links.find((l) => l.kind === "mentions");
    expect(await status(owner.call("links.delete", { params: { id: fromText?.id as string } }))).toBe(400);
    expect(await mentionsFrom(b.id)).toEqual([a.id]);
  });

  it("never reaches into another workspace", async () => {
    const { owner, issue } = await setup();
    const other = await setup();
    const [mine, theirs] = [await issue("Mine"), await other.issue("Theirs")];
    expect(await status(link(owner, mine.id, theirs.id, "relates"))).toBe(404);
    const made = await link(owner, mine.id, (await issue("Second")).id, "relates");
    expect(await status(other.owner.call("links.delete", { params: { id: made.id } }))).toBe(404);
  });
});

describe("activity", () => {
  it("pages by id without gaps or repeats, for one object or a project", async () => {
    const { owner, projectId, issue } = await setup();
    const { id } = await issue("Busy");
    await issue("Other");
    for (const priority of ["low", "medium", "high", "urgent"] as const)
      await owner.call("issues.update", { params: { id }, body: { priority } });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const query = { subjectType: "issue" as const, subjectId: id, limit: 2, ...(cursor ? { cursor } : {}) };
      const page = await owner.call("activity.list", { query });
      seen.push(...page.items.map((a) => a.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(seen).toEqual([...new Set(seen)].sort().reverse());
    expect((await owner.call("activity.list", { query: { projectId } })).items).toHaveLength(7);
    expect(await status(owner.call("activity.list", { query: { subjectId: id } }))).toBe(400);
    const stranger = await server.workspace("Other");
    const theirs = await stranger.call("activity.list", { query: { subjectType: "issue", subjectId: id } });
    expect(theirs.items).toEqual([]);
  });
});

describe("saved views", () => {
  const body = { name: "Urgent", query: "priority:urgent", display: DEFAULT_VIEW_DISPLAY, shared: false };
  const views = async (who: Client) => (await syncChanges(who)).filter((c) => c.collection === "views");

  it("shows a private view to its owner alone", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "viewer", "Maya");
    const view = await maya.call("views.create", { body });
    expect((await views(maya)).map((c) => c.id)).toEqual([view.id]);
    expect(await views(owner)).toEqual([]);
    const params = { id: view.id };
    expect(await status(owner.call("views.update", { params, body: { shared: true } }))).toBe(404);
    expect(await status(owner.call("views.delete", { params }))).toBe(404);
    await maya.call("views.delete", { params });
    expect((await views(maya)).at(-1)).toMatchObject({ op: "delete", id: view.id });
    expect(await views(owner)).toEqual([]);
  });

  it("takes a shared view away from everyone else when it becomes private again", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "member", "Maya");
    const view = await maya.call("views.create", { body: { ...body, shared: true } });
    const params = { id: view.id };
    expect((await views(owner)).at(-1)).toMatchObject({ op: "upsert", id: view.id });
    expect(await status(owner.call("views.update", { params, body: { name: "Mine" } }))).toBe(403);
    await maya.call("views.update", { params, body: { shared: false, name: "Secret plans" } });
    expect((await views(owner)).at(-1)).toMatchObject({ op: "delete", id: view.id });
    expect(JSON.stringify(await views(owner))).not.toContain("Secret plans");
    // The owner's other tabs end up with the view, not without it.
    expect((await views(maya)).at(-1)).toMatchObject({ op: "upsert", data: { name: "Secret plans", shared: false } });
    expect((await owner.call("sync.bootstrap")).tables.views).toEqual([]);
  });
});

describe("notifications", () => {
  it("changes only the caller's own, and tells only the caller", async () => {
    const { owner, issue } = await setup();
    const [maya, sam] = [await server.member(owner, "member", "Maya"), await server.member(owner, "member", "Sam")];
    await issue("One", { assigneeId: maya.userId });
    await issue("Two", { assigneeId: sam.userId });
    const [mine] = await inbox(maya);
    const [theirs] = await inbox(sam);
    if (!mine || !theirs) throw new Error("notifications missing");
    const ids = [mine.id, theirs.id];
    await maya.call("notifications.update", { body: { ids, read: true } });
    const [read] = await inbox(maya);
    expect(read?.readAt).not.toBeNull();
    expect((await inbox(sam))[0]?.readAt).toBeNull();
    await maya.call("notifications.update", { body: { ids, read: true, snoozedUntil: "2030-01-01T00:00:00.000Z" } });
    expect((await inbox(maya))[0]).toMatchObject({ readAt: read?.readAt, snoozedUntil: "2030-01-01T00:00:00.000Z" });
    expect(await status(maya.call("notifications.update", { body: { ids, snoozedUntil: "later" } }))).toBe(400);
    await maya.call("notifications.update", { body: { ids, archived: true } });
    expect(await inbox(maya)).toEqual([]);
    expect((await syncChanges(sam)).map((c) => c.id)).not.toContain(mine.id);
  });
});
