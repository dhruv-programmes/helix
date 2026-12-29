import { createId, DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS, DEFAULT_WIDGET_CONFIG } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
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
const project = (owner: Client, key = "HEL", name = "Shop") => owner.call("projects.create", { body: { key, name } });
const audits = async (owner: Client) => (await owner.call("audit.list")).items;

describe("projects", () => {
  it("gives each key to one project per workspace, and derives a colour from the name", async () => {
    const [a, b] = [await server.workspace("A"), await server.workspace("B")];
    const first = await project(a);
    const results = await Promise.all(
      ["Two", "Three"].map((name) => a.raw("projects.create", { body: { key: "TWO", name } })),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    await expect(project(a)).rejects.toMatchObject({ status: 409, fields: { key: "Already in use" } });
    expect((await project(b)).hue).toBe(first.hue);
    for (const key of ["A", "TOOLONG", "1AB", "ab"]) expect(await status(project(a, key))).toBe(400);
  });

  it("is searchable, and refuses new content once archived", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    const [entry] = await server.ctx.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.id, id));
    expect(entry?.title).toBe("HEL Shop");
    const archived = await owner.call("projects.update", { params: { id }, body: { archived: true } });
    expect(archived.archivedAt).not.toBeNull();
    expect(await status(owner.call("applications.create", { params: { id }, body: { name: "Web" } }))).toBe(400);
    expect((await owner.call("projects.update", { params: { id }, body: { archived: false } })).archivedAt).toBeNull();
  });

  it("belongs to admins of its own workspace", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    const member = await server.member(owner, "member");
    const stranger = await server.workspace("Other");
    expect(await status(member.call("projects.update", { params: { id }, body: { name: "X" } }))).toBe(403);
    expect(await status(stranger.call("projects.update", { params: { id }, body: { name: "X" } }))).toBe(404);
    const leadId = stranger.userId;
    await expect(owner.call("projects.update", { params: { id }, body: { leadId } })).rejects.toMatchObject({
      status: 400,
      fields: { leadId: "Not an active member" },
    });
  });
});

describe("repositories", () => {
  const base = { name: "shop", defaultBranch: "main" };
  const link = (owner: Client, id: string, provider: "github" | "local", location: string) =>
    owner.call("repositories.create", { params: { id }, body: { ...base, provider, location } });

  it("accepts absolute local paths of any system, and nothing relative", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    for (const path of ["/srv/shop", "C:\\code\\shop", "c:/code/shop", "\\\\nas\\code\\shop"])
      expect(await link(owner, id, "local", path)).toMatchObject({ name: "shop", location: path });
    for (const quoted of ['"C:\\my code\\shop"', "'C:\\my code\\shop'", ' "C:\\my code\\shop" '])
      expect(await link(owner, id, "local", quoted)).toMatchObject({ location: "C:\\my code\\shop" });
    for (const path of ["shop", "./shop", "C:shop", "~/shop", "https://github.com/acme/shop"])
      await expect(link(owner, id, "local", path)).rejects.toMatchObject({
        status: 400,
        fields: { location: expect.any(String) },
      });
  });

  it("stores one form of a GitHub address, and never credentials or another host", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    for (const address of ["acme/shop", "https://github.com/acme/shop", "https://www.github.com/acme/shop.git/"])
      expect(await link(owner, id, "github", address)).toMatchObject({
        name: "acme/shop",
        location: "https://github.com/acme/shop.git",
      });
    const bad = [
      "shop",
      "acme/shop/tree/main",
      "acme/..",
      "-acme/shop",
      "http://github.com/acme/shop",
      "https://token@github.com/acme/shop",
      "https://github.com.evil.example/acme/shop",
      "git@github.com:acme/shop.git",
    ];
    for (const address of bad)
      expect([address, await status(link(owner, id, "github", address))]).toEqual([address, 400]);

    await server.ctx.db.insert(schema.integrations).values({
      id: createId("integration"),
      workspaceId: owner.workspaceId,
      kind: "github",
      name: "GitHub",
      status: "connected",
      config: { apiUrl: "https://git.acme.test/api/v3" },
    });
    expect((await link(owner, id, "github", "https://git.acme.test/acme/shop")).location).toBe(
      "https://git.acme.test/acme/shop.git",
    );
  });

  it("refuses a branch name git could read as an option", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    for (const defaultBranch of ["--upload-pack=x", "a b", "a..b", "main.lock"])
      expect(
        await status(
          owner.call("repositories.create", {
            params: { id },
            body: { ...base, provider: "local", location: "/srv/shop", defaultBranch },
          }),
        ),
      ).toBe(400);
  });

  it("lets only admins change commands, and records the change", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    const repository = await link(owner, id, "local", "/srv/shop");
    expect(repository.config).toMatchObject({ testCommand: null, commandTimeoutMinutes: 15 });
    const config = { ...repository.config, testCommand: "pnpm test", protectedPaths: ["infra/**"] };
    const update = (by: Client) => by.call("repositories.update", { params: { id: repository.id }, body: { config } });
    expect(await status(update(await server.member(owner, "member")))).toBe(403);
    expect(await status(update(await server.workspace("Other")))).toBe(404);
    expect((await update(owner)).config).toEqual(config);
    const [entry] = await audits(owner);
    expect(entry).toMatchObject({
      action: "repository.updated",
      data: { changes: { config: { from: { testCommand: null }, to: { testCommand: "pnpm test" } } } },
    });
  });

  it("takes its runs along when unlinked, but not while an agent is working", async () => {
    const owner = await server.workspace();
    const { id: projectId } = await project(owner);
    const repository = await link(owner, projectId, "local", "/srv/shop");
    const issue = await owner.call("issues.create", { body: { projectId, title: "Broken" } });
    const { db } = server.ctx;
    const workspaceId = owner.workspaceId;
    const agentId = createId("agent");
    const shape = { permissions: DEFAULT_AGENT_PERMISSIONS, limits: DEFAULT_EXECUTION_LIMITS };
    await db.insert(schema.agents).values({ id: agentId, workspaceId, name: "Claude", kind: "claude_code", ...shape });
    const id = createId("execution");
    await db.insert(schema.executions).values({
      id,
      workspaceId,
      number: 1,
      issueId: issue.id,
      projectId,
      repositoryId: repository.id,
      agentId,
      environment: "local",
      state: "running",
      baseBranch: "main",
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
      createdBy: { type: "user", id: owner.userId, name: "Olive" },
      ...shape,
    });
    await db.update(schema.issues).set({ latestExecutionId: id }).where(eq(schema.issues.id, issue.id));
    await owner.call("comments.create", { body: { subjectType: "execution", subjectId: id, body: "Looks good" } });
    const unlink = () => owner.call("repositories.delete", { params: { id: repository.id } });
    expect(await status(unlink())).toBe(409);
    await db.update(schema.executions).set({ state: "completed" }).where(eq(schema.executions.id, id));
    await unlink();
    expect(await db.select().from(schema.executions).where(eq(schema.executions.id, id))).toEqual([]);
    expect(await db.select().from(schema.comments).where(eq(schema.comments.subjectId, id))).toEqual([]);
    expect((await owner.call("issues.get", { params: { id: issue.id } })).latestExecutionId).toBeNull();
    const removed = (await syncChanges(owner)).filter((c) => c.op === "delete").map((c) => c.id);
    expect(removed).toEqual(expect.arrayContaining([id, repository.id]));
  });
});

describe("applications", () => {
  it("gets a public key that can be replaced, and a validated widget", async () => {
    const owner = await server.workspace();
    const { id } = await project(owner);
    const application = await owner.call("applications.create", { params: { id }, body: { name: "Web" } });
    expect(application).toMatchObject({ environment: "production", widget: DEFAULT_WIDGET_CONFIG });
    expect(application.ingestKey).toMatch(/^hlx_pub_/);
    const params = { id: application.id };
    const rotated = await owner.call("applications.update", { params, body: { rotateKey: true } });
    expect(rotated.ingestKey).toMatch(/^hlx_pub_/);
    expect(rotated.ingestKey).not.toBe(application.ingestKey);
    const [entry] = await audits(owner);
    expect(entry?.action).toBe("application.key_rotated");
    expect(JSON.stringify(entry)).not.toContain(rotated.ingestKey);
    const widget = { ...DEFAULT_WIDGET_CONFIG, accent: "red" };
    expect(await status(owner.call("applications.update", { params, body: { widget } }))).toBe(400);
    const stranger = await server.workspace("Other");
    expect(await status(stranger.call("applications.update", { params, body: { rotateKey: true } }))).toBe(404);
  });

  it("takes recordings and errors along when disconnected, but keeps feedback", async () => {
    const owner = await server.workspace();
    const { id: projectId } = await project(owner);
    const { id: applicationId } = await owner.call("applications.create", {
      params: { id: projectId },
      body: { name: "Web" },
    });
    const base = { workspaceId: owner.workspaceId, projectId, applicationId };
    const { db, storage } = server.ctx;
    const [recordingId, feedbackId, errorId] = [createId("recording"), createId("feedback"), createId("errorGroup")];
    const key = `${owner.workspaceId}/recordings/chunk-0`;
    await storage.put(key, Buffer.from("chunk"), "application/gzip");
    await db
      .insert(schema.recordings)
      .values({ ...base, id: recordingId, startedAt: new Date(), expiresAt: new Date() });
    await db
      .insert(schema.recordingChunks)
      .values({ recordingId, seq: 0, blobKey: key, startMs: 0, endMs: 1, sizeBytes: 5 });
    await db.insert(schema.errorGroups).values({ ...base, id: errorId, fingerprint: "f", title: "TypeError" });
    const text = { title: "Broken", excerpt: "Broken", body: "Broken" };
    await db
      .insert(schema.feedback)
      .values({ ...base, ...text, id: feedbackId, recordingId, source: "widget", kind: "bug" });
    const diagnostic = { ...base, kind: "console", level: "error", at: new Date() };
    await db.insert(schema.diagnostics).values([
      { ...diagnostic, id: createId("diagnostic"), message: "with feedback", feedbackId, recordingId },
      { ...diagnostic, id: createId("diagnostic"), message: "alone", errorGroupId: errorId },
    ]);

    await owner.call("applications.delete", { params: { id: applicationId } });
    await server.drain();
    expect(await storage.get(key)).toBeNull();
    const [left] = await db.select().from(schema.feedback).where(eq(schema.feedback.id, feedbackId));
    expect(left).toMatchObject({ applicationId: null, recordingId: null, body: "Broken" });
    const kept = await db.select().from(schema.diagnostics).where(eq(schema.diagnostics.workspaceId, base.workspaceId));
    expect(kept.map((d) => d.message)).toEqual(["with feedback"]);
    const removed = (await syncChanges(owner)).filter((c) => c.op === "delete").map((c) => c.id);
    expect(removed).toEqual(expect.arrayContaining([applicationId, errorId]));
  });
});

describe("labels", () => {
  it("has unique names whatever the case", async () => {
    const owner = await server.workspace();
    const label = (name: string) => owner.call("labels.create", { body: { name, hue: 1 } });
    const checkout = await label("Checkout");
    await expect(label("checkout")).rejects.toMatchObject({ status: 409, fields: { name: "Already in use" } });
    const billing = await label("Billing");
    const rename = (id: string, name: string) => owner.call("labels.update", { params: { id }, body: { name } });
    expect(await status(rename(billing.id, "CHECKOUT"))).toBe(409);
    expect((await rename(checkout.id, "CHECKOUT")).name).toBe("CHECKOUT");
    const other = await server.workspace("Other");
    await other.call("labels.create", { body: { name: "Checkout", hue: 1 } });
    expect(await status(other.call("labels.delete", { params: { id: checkout.id } }))).toBe(404);
  });

  it("leaves every issue when deleted", async () => {
    const owner = await server.workspace();
    const { id: projectId } = await project(owner);
    const [a, b] = [
      await owner.call("labels.create", { body: { name: "A", hue: 1 } }),
      await owner.call("labels.create", { body: { name: "B", hue: 2 } }),
    ];
    const both = await owner.call("issues.create", { body: { projectId, title: "Both", labelIds: [a.id, b.id] } });
    const none = await owner.call("issues.create", { body: { projectId, title: "None" } });
    const { seq } = await owner.call("sync.bootstrap");
    await owner.call("labels.delete", { params: { id: a.id } });
    expect((await owner.call("issues.get", { params: { id: both.id } })).labelIds).toEqual([b.id]);
    const changes = await syncChanges(owner, seq);
    expect(changes).toContainEqual(expect.objectContaining({ collection: "labels", op: "delete", id: a.id }));
    expect(changes).toContainEqual(
      expect.objectContaining({ id: both.id, data: expect.objectContaining({ labelIds: [b.id] }) }),
    );
    expect(changes.map((c) => c.id)).not.toContain(none.id);
    const rows = await server.ctx.db
      .select()
      .from(schema.labels)
      .where(and(eq(schema.labels.workspaceId, owner.workspaceId)));
    expect(rows.map((l) => l.name)).toEqual(["B"]);
  });
});
