import { formatReference } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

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
const create = (by: Client, body: object = {}) => by.call("documents.create", { body });
const update = (by: Client, id: string, body: object) => by.call("documents.update", { params: { id }, body });
const get = (by: Client, id: string) => by.call("documents.get", { params: { id } });
const versions = (by: Client, id: string) => by.call("documents.versions", { params: { id } });
/** Moves what was recorded about a document into the past, as if the last edit were that long ago. */
const age = (id: string, minutes: number) =>
  server.ctx.db
    .update(schema.activity)
    .set({ createdAt: new Date(Date.now() - minutes * 60_000) })
    .where(and(eq(schema.activity.subjectType, "document"), eq(schema.activity.subjectId, id)));

describe("history", () => {
  it("keeps one version per person and sitting, while every change still counts", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "member", "Maya");
    const { id } = await create(owner, { title: "Plan", body: "one" });
    await update(owner, id, { body: "two" });
    expect((await update(owner, id, { body: "three" })).version).toBe(3);
    expect(await versions(owner, id)).toEqual([]);

    await update(maya, id, { body: "four" });
    await update(maya, id, { body: "five" });
    expect(await versions(owner, id)).toMatchObject([{ version: 3, body: "three", actor: { name: "Olive Owner" } }]);

    await age(id, 6);
    const latest = await update(maya, id, { title: "The plan" });
    expect(latest).toMatchObject({ version: 6, title: "The plan", body: "five", updatedBy: { name: "Maya" } });
    expect((await versions(owner, id)).map((v) => [v.version, v.title, v.body])).toEqual([
      [5, "Plan", "five"],
      [3, "Plan", "three"],
    ]);
  });

  it("does not count a move or an icon as an edit", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "member", "Maya");
    const { id } = await create(owner, { title: "Plan", body: "one" });
    const moved = await update(maya, id, { icon: "book", sortOrder: 5, body: "one" });
    expect(moved).toMatchObject({ version: 1, icon: "book", sortOrder: 5, updatedBy: { name: "Olive Owner" } });
    expect(await versions(owner, id)).toEqual([]);
  });

  it("refuses to overwrite a change the editor has not seen", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "member", "Maya");
    const { id, version } = await create(owner, { title: "Plan", body: "one" });
    const results = await Promise.all([
      owner.raw("documents.update", { params: { id }, body: { body: "mine", version } }),
      maya.raw("documents.update", { params: { id }, body: { body: "hers", version } }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const refused = results.find((r) => r.statusCode === 409)?.json();
    expect(refused.error).toMatchObject({ code: "stale", message: expect.stringContaining("changed this document") });
    // Without a version, the caller has asked to overwrite.
    expect(await status(update(maya, id, { body: "forced" }))).toBe(200);
  });

  it("keeps what was there when much of it disappears at once", async () => {
    const owner = await server.workspace();
    const text = "A long account of how parcels are packed. ".repeat(10);
    const { id } = await create(owner, { title: "Plan", body: text });
    await update(owner, id, { body: `${text} And more.` });
    expect(await versions(owner, id)).toEqual([]);
    await update(owner, id, { body: "x" });
    expect(await versions(owner, id)).toMatchObject([{ version: 2, body: `${text} And more.` }]);
  });
});

describe("nesting", () => {
  it("takes what is nested along to another project", async () => {
    const owner = await server.workspace();
    const project = await owner.call("projects.create", { body: { key: "PAR", name: "Parcels" } });
    const a = await create(owner, { title: "A" });
    const b = await create(owner, { title: "B", parentId: a.id });
    const c = await create(owner, { title: "C", parentId: b.id });
    await update(owner, a.id, { projectId: project.id });
    for (const { id } of [b, c])
      expect((await owner.call("documents.get", { params: { id } })).projectId).toBe(project.id);
  });
  it("never forms a loop", async () => {
    const owner = await server.workspace();
    const a = await create(owner, { title: "A" });
    const b = await create(owner, { title: "B", parentId: a.id });
    const c = await create(owner, { title: "C", parentId: b.id });
    for (const parentId of [a.id, b.id, c.id]) expect(await status(update(owner, a.id, { parentId }))).toBe(400);
    expect((await update(owner, c.id, { parentId: a.id })).parentId).toBe(a.id);
    const [x, y] = [await create(owner, { title: "X" }), await create(owner, { title: "Y" })];
    const crossed = await Promise.all([
      owner.raw("documents.update", { params: { id: x.id }, body: { parentId: y.id } }),
      owner.raw("documents.update", { params: { id: y.id }, body: { parentId: x.id } }),
    ]);
    expect(crossed.map((r) => r.statusCode).sort()).toEqual([200, 400]);
  });

  it("archives and restores children with their parent, but not what was archived before", async () => {
    const owner = await server.workspace();
    const parent = await create(owner, { title: "Parent" });
    const child = await create(owner, { title: "Child", parentId: parent.id });
    const other = await create(owner, { title: "Other", parentId: parent.id });
    const earlier = await create(owner, { title: "Earlier", parentId: child.id });
    await update(owner, earlier.id, { archived: true });
    await server.ctx.db
      .update(schema.documents)
      .set({ archivedAt: new Date(0) })
      .where(eq(schema.documents.id, earlier.id));
    const found = async () =>
      (await server.ctx.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.id, child.id))).length;
    expect(await found()).toBe(1);

    await update(owner, parent.id, { archived: true });
    expect((await get(owner, child.id)).archivedAt).not.toBeNull();
    expect(await found()).toBe(0);
    expect(await status(update(owner, child.id, { archived: false }))).toBe(400);
    expect(await status(create(owner, { title: "New", parentId: parent.id }))).toBe(400);
    // Moving it out at the same time restores the child alone.
    expect(await update(owner, other.id, { archived: false, parentId: null })).toMatchObject({ archivedAt: null });
    expect((await get(owner, child.id)).archivedAt).not.toBeNull();
    await update(owner, parent.id, { archived: false });
    expect((await get(owner, child.id)).archivedAt).toBeNull();
    expect((await get(owner, earlier.id)).archivedAt).not.toBeNull();
    expect(await found()).toBe(1);
  });
});

describe("content", () => {
  it("links what it refers to, together with its comments, and notifies people once", async () => {
    const owner = await server.workspace();
    const maya = await server.member(owner, "member", "Maya");
    const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
    const issue = (title: string) => owner.call("issues.create", { body: { projectId: project.id, title } });
    const [a, b] = [await issue("A"), await issue("B")];
    const at = formatReference({ type: "user", id: maya.userId }, "@Maya");
    const doc = await create(owner, { title: "Plan", projectId: project.id, body: `# Plan\n${at} see HEL-1` });
    expect(doc.excerpt).toBe("Plan @Maya see HEL-1");
    const body = { subjectType: "document" as const, subjectId: doc.id, body: "And HEL-2" };
    await owner.call("comments.create", { body });
    await update(owner, doc.id, { body: `${at} nothing now` });
    const links = await server.ctx.db.select().from(schema.links).where(eq(schema.links.sourceId, doc.id));
    expect(links.map((l) => l.targetId)).toEqual([b.id]);
    expect(links.map((l) => l.targetId)).not.toContain(a.id);
    expect((await maya.call("sync.bootstrap")).tables.notifications.map((n) => n.kind)).toEqual(["mention"]);
    const [entry] = await server.ctx.db
      .select()
      .from(schema.searchDocuments)
      .where(eq(schema.searchDocuments.id, doc.id));
    expect(entry).toMatchObject({ title: "Plan", body: "@Maya nothing now" });
  });

  it("belongs to one workspace and needs the right to write", async () => {
    const owner = await server.workspace();
    const { id } = await create(owner, { title: "Plan" });
    const stranger = await server.workspace("Other");
    const theirs = await create(stranger, { title: "Theirs" });
    expect(await status(get(stranger, id))).toBe(404);
    expect(await status(versions(stranger, id))).toBe(404);
    expect(await status(update(stranger, id, { title: "X" }))).toBe(404);
    expect(await status(update(owner, id, { parentId: theirs.id }))).toBe(404);
    const viewer = await server.member(owner, "viewer");
    expect((await get(viewer, id)).title).toBe("Plan");
    expect(await status(update(viewer, id, { title: "X" }))).toBe(403);
  });
});
