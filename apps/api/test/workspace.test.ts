import { createId, DEFAULT_WORKSPACE_SETTINGS } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/kernel/crypto.ts";
import { DELETE_BLOBS_JOB } from "../src/services/images.ts";
import { applyRetention } from "../src/services/workspace-retention.ts";
import {
  Client,
  type Mailbox,
  ORIGIN,
  openMailbox,
  PASSWORD,
  schema,
  syncChanges,
  type TestServer,
  testServer,
} from "./helpers.ts";

let server: TestServer;
let mailbox: Mailbox;
beforeAll(async () => {
  server = await testServer({ ALLOW_PRIVATE_NETWORK: "true" });
  mailbox = await openMailbox();
}, 60_000);
afterAll(async () => {
  await server.close();
  await new Promise((done) => mailbox.server.close(done));
});

const status = async (work: Promise<unknown>) =>
  work.then(
    () => 200,
    (error: { status: number }) => error.status,
  );
const audits = async (owner: Client) => (await owner.call("audit.list")).items;
const download = (client: Client, url: string) =>
  server.app.inject({ method: "GET", url, headers: { origin: ORIGIN, ...client.headers } });
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3600_000);

/** A project with an application, and one recording with a stored chunk. */
async function withRecording(owner: Client, createdAt: Date) {
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  const application = await owner.call("applications.create", { params: { id: project.id }, body: { name: "Web" } });
  const base = { workspaceId: owner.workspaceId, projectId: project.id, applicationId: application.id };
  const id = createId("recording");
  const key = `${owner.workspaceId}/recordings/${id}-0`;
  await server.ctx.storage.put(key, Buffer.from("chunk"), "application/gzip");
  await server.ctx.db
    .insert(schema.recordings)
    .values({ ...base, id, startedAt: createdAt, createdAt, expiresAt: new Date(createdAt.getTime() + 30 * 864e5) });
  await server.ctx.db
    .insert(schema.recordingChunks)
    .values({ recordingId: id, seq: 0, blobKey: key, startMs: 0, endMs: 1, sizeBytes: 5 });
  return { ...base, recordingId: id, key };
}

describe("settings", () => {
  it("lets only the owner change them, and records what changed", async () => {
    const owner = await server.workspace();
    const admin = await server.member(owner, "admin");
    const settings = { ...DEFAULT_WORKSPACE_SETTINGS, syncIssueStatus: true };
    expect(await status(admin.call("workspace.update", { body: { settings } }))).toBe(403);
    const updated = await owner.call("workspace.update", { body: { name: "Umbrella", settings } });
    expect(updated).toMatchObject({ name: "Umbrella", settings: { syncIssueStatus: true } });
    await owner.call("workspace.update", { body: { name: "Umbrella" } });
    const entries = await audits(owner);
    expect(entries.map((e) => e.action)).toEqual(["workspace.updated"]);
    expect(entries[0]?.data).toMatchObject({ changes: { name: { from: "Acme", to: "Umbrella" } } });
  });

  it("changes only what is sent, and tells everyone", async () => {
    const owner = await server.workspace();
    await owner.call("workspace.update", { body: { settings: { syncIssueStatus: true } } });
    await owner.call("workspace.update", { body: { settings: { retention: { auditDays: 90 } } } });
    const expected = {
      ...DEFAULT_WORKSPACE_SETTINGS,
      syncIssueStatus: true,
      retention: { ...DEFAULT_WORKSPACE_SETTINGS.retention, auditDays: 90 },
    };
    const { seq, workspace, tables } = await owner.call("sync.bootstrap");
    expect(workspace.settings).toEqual(expected);
    expect(tables.workspaces).toEqual([workspace]);
    await owner.call("workspace.update", { body: { name: "Umbrella" } });
    const since = await owner.call("sync.since", { query: { since: seq } });
    expect(since.reset ? [] : since.deltas.flatMap((delta) => delta.changes)).toMatchObject([
      { collection: "workspaces", op: "upsert", data: { name: "Umbrella", settings: expected } },
    ]);
  });
});

describe("members", () => {
  it("protects owners and one's own role", async () => {
    const owner = await server.workspace();
    const admin = await server.member(owner, "admin");
    const member = await server.member(owner, "member");
    const update = (by: Client, id: string, body: { role?: "owner" | "admin" | "viewer"; active?: boolean }) =>
      status(by.call("members.update", { params: { id }, body }));
    expect(await update(member, member.userId, { role: "admin" })).toBe(403);
    expect(await update(admin, admin.userId, { role: "viewer" })).toBe(403);
    expect(await update(admin, owner.userId, { active: false })).toBe(403);
    expect(await update(admin, member.userId, { role: "owner" })).toBe(403);
    expect(await update(owner, owner.userId, { active: false })).toBe(409);
    expect(await update(admin, member.userId, { role: "viewer" })).toBe(200);
    const stranger = await server.workspace("Other");
    expect(await update(owner, stranger.userId, { role: "viewer" })).toBe(404);
    expect((await syncChanges(owner)).at(-1)).toMatchObject({ collection: "users", data: { role: "viewer" } });
  });

  it("keeps one active owner when two owners remove each other at the same moment", async () => {
    const a = await server.workspace();
    const b = await server.member(a, "owner");
    const results = await Promise.all([
      a.raw("members.update", { params: { id: b.userId }, body: { active: false } }),
      b.raw("members.update", { params: { id: a.userId }, body: { active: false } }),
    ]);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    const owners = await server.ctx.db
      .select()
      .from(schema.memberships)
      .where(and(eq(schema.memberships.workspaceId, a.workspaceId), eq(schema.memberships.active, true)));
    expect(owners).toHaveLength(1);
  });

  it("signs a deactivated person out of this workspace only", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    const other = await server.workspace("Other");
    await server.ctx.db
      .insert(schema.sessions)
      .values({ tokenHash: "elsewhere", userId: member.userId, workspaceId: other.workspaceId, expiresAt: new Date() });
    await owner.call("members.update", { params: { id: member.userId }, body: { active: false } });
    expect(await status(member.call("auth.session"))).toBe(401);
    const left = await server.ctx.db.select().from(schema.sessions).where(eq(schema.sessions.userId, member.userId));
    expect(left.map((s) => s.workspaceId)).toEqual([other.workspaceId]);
  });

  it("lets people change their own name everywhere, and their email with their password only", async () => {
    const owner = await server.workspace();
    const second = await server.workspace("Second");
    const me = await server.member(owner, "member", "Kim");
    await server.ctx.db
      .insert(schema.memberships)
      .values({ workspaceId: second.workspaceId, userId: me.userId, role: "viewer", preferences: {} as never });

    expect(await me.call("auth.profile", { body: { name: " Kim Park " } })).toMatchObject({ name: "Kim Park" });
    for (const client of [owner, second])
      expect(await syncChanges(client)).toContainEqual(
        expect.objectContaining({
          collection: "users",
          id: me.userId,
          data: expect.objectContaining({ name: "Kim Park" }),
        }),
      );

    const email = "kim.park@example.test";
    const refused = await me.raw("auth.profile", { body: { email, password: "not my password" } });
    expect([refused.statusCode, refused.json().error.fields]).toEqual([400, { password: "Does not match" }]);
    expect((await me.raw("auth.profile", { body: { email } })).statusCode).toBe(400);
    const [other] = await server.ctx.db.select().from(schema.users).where(eq(schema.users.id, owner.userId));
    const taken = await me.raw("auth.profile", {
      body: { email: other?.email.toUpperCase() ?? "", password: PASSWORD },
    });
    expect(taken.statusCode).toBe(409);
    expect(
      await me.call("auth.profile", { body: { email: "Kim.Park@Example.test", password: PASSWORD } }),
    ).toMatchObject({ email });
    expect((await server.anonymous.raw("auth.login", { body: { email, password: PASSWORD } })).statusCode).toBe(200);
  });

  it("shows people their own sessions and lets them end one, but never anybody else's", async () => {
    const owner = await server.workspace();
    const me = await server.member(owner, "member");
    const [user] = await server.ctx.db.select().from(schema.users).where(eq(schema.users.id, me.userId));
    await server.anonymous.call("auth.login", { body: { email: user?.email ?? "", password: PASSWORD } });
    const list = await me.call("auth.sessions");
    expect(list.map((session) => session.isCurrent).sort()).toEqual([false, true]);
    const [stored] = await server.ctx.db.select().from(schema.sessions).where(eq(schema.sessions.userId, me.userId));
    expect(JSON.stringify(list)).not.toContain(stored?.tokenHash);

    const [theirs] = await owner.call("auth.sessions");
    expect((await me.raw("auth.endSession", { params: { id: theirs?.id ?? "" } })).statusCode).toBe(404);
    await me.call("auth.endSession", { params: { id: list.find((each) => !each.isCurrent)?.id ?? "" } });
    expect(await me.call("auth.sessions")).toHaveLength(1);
  });

  it("ends the tokens a deactivated person made, and nobody else's", async () => {
    const owner = await server.workspace();
    const admin = await server.member(owner, "admin");
    const token = async (by: Client) => {
      const { secret } = await by.call("tokens.create", {
        body: { name: "Script", scopes: ["workspace.read"], expiresInDays: null },
      });
      return new Client(server.app, { authorization: `Bearer ${secret}` });
    };
    const [theirs, ours] = [await token(admin), await token(owner)];
    expect(await status(theirs.call("sync.bootstrap"))).toBe(200);
    await owner.call("members.update", { params: { id: admin.userId }, body: { active: false } });
    expect(await status(theirs.call("sync.bootstrap"))).toBe(401);
    expect(await status(ours.call("sync.bootstrap"))).toBe(200);
  });

  it("does not let a token hand out more access than it has", async () => {
    const owner = await server.workspace();
    const viewer = await server.member(owner, "viewer");
    const { secret } = await owner.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.read", "members.manage"], expiresInDays: 1 },
    });
    const script = new Client(server.app, { authorization: `Bearer ${secret}` });
    const body = { email: "backdoor@example.test", role: "admin" as const };
    expect(await status(script.call("invites.create", { body }))).toBe(403);
    const params = { id: viewer.userId };
    expect(await status(script.call("members.update", { params, body: { role: "admin" } }))).toBe(403);
    expect(await status(script.call("members.update", { params, body: { active: false } }))).toBe(200);
  });

  it("holds a token to what its maker may do now", async () => {
    const owner = await server.workspace();
    const admin = await server.member(owner, "admin");
    const { id } = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
    const { secret } = await admin.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.read", "issues.write"], expiresInDays: null },
    });
    const script = new Client(server.app, { authorization: `Bearer ${secret}` });
    const create = () => script.call("issues.create", { body: { projectId: id, title: "From a script" } });
    expect(await status(create())).toBe(200);
    await owner.call("members.update", { params: { id: admin.userId }, body: { role: "viewer" } });
    expect(await status(create())).toBe(403);
    expect(await status(script.call("sync.bootstrap"))).toBe(200);
  });
});

describe("invitations", () => {
  const tokenOf = (url: string) => url.replace(`${ORIGIN}/invite/`, "");

  it("creates a link that works once, stores only its hash, and lets a new one replace it", async () => {
    const owner = await server.workspace();
    const invite = (email: string) => owner.call("invites.create", { body: { email, role: "member" } });
    const first = await invite("New@Example.test");
    const second = await invite("new@example.test");
    expect(second).toMatchObject({ emailed: false, invite: { email: "new@example.test", role: "member" } });
    expect(await owner.call("invites.list")).toHaveLength(1);
    const days = (new Date(second.invite.expiresAt).getTime() - Date.now()) / 864e5;
    expect(Math.round(days)).toBe(7);

    const [stored] = await server.ctx.db
      .select()
      .from(schema.invites)
      .where(eq(schema.invites.workspaceId, owner.workspaceId));
    expect(stored?.tokenHash).toBe(sha256(tokenOf(second.url)));

    const accept = (url: string) =>
      server.anonymous.raw("auth.accept", {
        params: { token: tokenOf(url) },
        body: { name: "New", password: PASSWORD },
      });
    expect((await accept(first.url)).statusCode).toBe(404);
    expect((await accept(second.url)).statusCode).toBe(200);
    expect((await accept(second.url)).statusCode).toBe(404);
    await expect(invite("new@example.test")).rejects.toMatchObject({
      status: 409,
      fields: { email: "Already a member" },
    });
  });

  it("cannot be created by members or revoked from another workspace", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    const body = { email: "x@example.test", role: "admin" as const };
    expect(await status(member.call("invites.create", { body }))).toBe(403);
    const { invite, url } = await owner.call("invites.create", { body });
    const stranger = await server.workspace("Other");
    expect(await status(stranger.call("invites.revoke", { params: { id: invite.id } }))).toBe(404);
    await owner.call("invites.revoke", { params: { id: invite.id } });
    expect((await server.anonymous.raw("auth.invite", { params: { token: tokenOf(url) } })).statusCode).toBe(404);
  });

  it("ends with the right to invite of the person who made it", async () => {
    const owner = await server.workspace();
    const [removed, demoted, promoted] = [
      await server.member(owner, "admin"),
      await server.member(owner, "admin"),
      await server.member(owner, "admin"),
    ];
    const invite = (by: Client, name: string) =>
      by.call("invites.create", { body: { email: `${name}@evil.test`, role: "admin" } });
    const { url } = await invite(removed, "one");
    await invite(demoted, "two");
    await invite(promoted, "three");
    const change = (id: string, body: { active?: boolean; role?: "member" | "owner" }) =>
      owner.call("members.update", { params: { id }, body });
    await change(removed.userId, { active: false });
    await change(demoted.userId, { role: "member" });
    await change(promoted.userId, { role: "owner" });
    expect((await owner.call("invites.list")).map(({ email }) => email)).toEqual(["three@evil.test"]);
    expect((await server.anonymous.raw("auth.invite", { params: { token: tokenOf(url) } })).statusCode).toBe(404);
  });

  it("does not let an admin change what a former owner is", async () => {
    const owner = await server.workspace();
    const [admin, former] = [await server.member(owner, "admin"), await server.member(owner, "owner")];
    await owner.call("members.update", { params: { id: former.userId }, body: { active: false } });
    const [user] = await server.ctx.db.select().from(schema.users).where(eq(schema.users.id, former.userId));
    const body = { email: user?.email ?? "", role: "viewer" as const };
    expect(await status(admin.call("invites.create", { body }))).toBe(403);
    expect(await status(owner.call("invites.create", { body }))).toBe(200);
  });

  it("is emailed when email is connected, without leaving the link readable in the database", async () => {
    const owner = await server.workspace();
    await server.ctx.db.insert(schema.integrations).values({
      id: createId("integration"),
      workspaceId: owner.workspaceId,
      kind: "email",
      name: "Email",
      status: "connected",
      config: { host: "127.0.0.1", port: mailbox.port, secure: false, from: "helix@example.test" },
    });
    const { url, emailed } = await owner.call("invites.create", { body: { email: "m@example.test", role: "viewer" } });
    expect(emailed).toBe(true);
    const [job] = await server.ctx.db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, owner.workspaceId));
    expect(JSON.stringify(job?.payload)).not.toContain(tokenOf(url));
    await server.drain();
    const message = mailbox.messages.at(-1)?.replaceAll("=\r\n", "").replaceAll("=3D", "=");
    expect(message).toContain("To: m@example.test");
    expect(message).toContain(url);
  });
});

describe("tokens", () => {
  it("grants no more than the person has, and is shown once", async () => {
    const owner = await server.workspace();
    const admin = await server.member(owner, "admin");
    const body = { name: "CI", scopes: ["issues.write", "integrations.manage"] as never, expiresInDays: 30 };
    await expect(
      admin.call("tokens.create", { body: { ...body, scopes: ["workspace.manage"] } }),
    ).rejects.toMatchObject({ status: 403, fields: { scopes: expect.any(String) } });
    const { token, secret } = await admin.call("tokens.create", { body });
    expect(secret).toMatch(/^hlx_api_/);
    expect(JSON.stringify(await admin.call("tokens.list"))).not.toContain(secret);

    const bearer = { authorization: `Bearer ${secret}`, cookie: "" };
    expect((await server.anonymous.raw("tokens.list", {}, bearer)).statusCode).toBe(200);
    // Otherwise a token could replace itself before it expires.
    expect((await server.anonymous.raw("tokens.create", { body }, bearer)).statusCode).toBe(403);
    expect((await server.anonymous.raw("audit.list", {}, bearer)).statusCode).toBe(403);

    const stranger = await server.workspace("Other");
    expect(await status(stranger.call("tokens.revoke", { params: { id: token.id } }))).toBe(404);
    await admin.call("tokens.revoke", { params: { id: token.id } });
    expect((await server.anonymous.raw("tokens.list", {}, bearer)).statusCode).toBe(401);
    expect((await audits(owner)).map((e) => e.action)).toEqual(["token.revoked", "token.created"]);
  });

  it("lists runner tokens but never execution tokens", async () => {
    const owner = await server.workspace();
    for (const kind of ["runner", "execution"] as const)
      await server.ctx.db.insert(schema.apiTokens).values({
        id: createId("token"),
        workspaceId: owner.workspaceId,
        kind,
        name: kind,
        tokenHash: `${owner.workspaceId}-${kind}`,
        scopes: [],
      });
    expect((await owner.call("tokens.list")).map((t) => t.kind)).toEqual(["runner"]);
  });
});

describe("audit log", () => {
  it("pages through every entry once, newest first", async () => {
    const owner = await server.workspace();
    for (const name of ["One", "Two", "Three", "Four", "Five"])
      await owner.call("workspace.update", { body: { name } });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await owner.call("audit.list", { query: { limit: 2, ...(cursor ? { cursor } : {}) } });
      seen.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(seen).toEqual([...new Set(seen)].sort().reverse());
    const member = await server.member(owner, "member");
    expect(await status(member.call("audit.list"))).toBe(403);
  });
});

describe("export", () => {
  it("contains every row but no secrets, for the owner only, for 24 hours", async () => {
    const owner = await server.workspace();
    const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
    const { secret } = await owner.call("tokens.create", {
      body: { name: "CI", scopes: ["workspace.read"], expiresInDays: null },
    });
    // More rows than one page, in a table with a plain key and in one with a composite key.
    const executionLike = { workspaceId: owner.workspaceId, ownerType: "execution" as const, ownerId: "exe_1" };
    const file = { path: "a", oldPath: null, status: "added" as const, additions: 1, deletions: 0 };
    const flags = { binary: false, isTest: false, outOfScope: false, patch: null, truncated: false };
    await server.ctx.db
      .insert(schema.changedFiles)
      .values(
        Array.from({ length: 1203 }, (_, position) => ({ ...executionLike, position, file: { ...file, ...flags } })),
      );
    await server.ctx.db.insert(schema.customers).values(
      Array.from({ length: 1001 }, (_, i) => ({
        id: createId("customer"),
        workspaceId: owner.workspaceId,
        name: `Customer ${i}`,
      })),
    );
    await server.ctx.db.insert(schema.integrations).values({
      id: createId("integration"),
      workspaceId: owner.workspaceId,
      kind: "github",
      name: "GitHub",
      status: "connected",
      secretCipher: "v1.sealed-secret",
    });
    const stranger = await server.workspace("Other");
    await stranger.call("projects.create", { body: { key: "OTH", name: "Hidden project" } });

    const { url } = await owner.call("system.export");
    const response = await download(owner, url);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-disposition"]).toContain("attachment");
    const data = JSON.parse(response.body);
    expect(data.workspace.id).toBe(owner.workspaceId);
    expect(data.members.map((m: { id: string }) => m.id)).toEqual([owner.userId]);
    expect(data.tables.projects.map((p: { id: string }) => p.id)).toEqual([project.id]);
    expect(new Set(data.tables.customers.map((c: { id: string }) => c.id)).size).toBe(1001);
    expect(data.tables.changedFiles.map((f: { position: number }) => f.position)).toEqual(
      Array.from({ length: 1203 }, (_, i) => i),
    );
    for (const hidden of ["passwordHash", "tokenHash", "scrypt$", "sealed-secret", sha256(secret), "Hidden project"])
      expect(response.body).not.toContain(hidden);

    const admin = await server.member(owner, "admin");
    expect(await status(admin.call("system.export"))).toBe(403);
    expect((await download(admin, url)).statusCode).toBe(403);
    expect((await download(stranger, url)).statusCode).toBe(404);
    expect((await download(server.anonymous, url)).statusCode).toBe(401);

    await server.ctx.db
      .update(schema.auditLog)
      .set({ createdAt: daysAgo(1.1) })
      .where(eq(schema.auditLog.targetId, url.split("/").at(-1) as string));
    expect((await download(owner, url)).statusCode).toBe(404);
    const [cleanup] = await server.ctx.db
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.workspaceId, owner.workspaceId), eq(schema.jobs.kind, DELETE_BLOBS_JOB)));
    if (!cleanup) throw new Error("the export is never cleaned up");
    const [key] = cleanup.payload.keys as [string];
    expect(await server.ctx.storage.get(key)).not.toBeNull();
    await server.ctx.db
      .update(schema.jobs)
      .set({ runAt: new Date(0) })
      .where(eq(schema.jobs.id, cleanup.id));
    await server.drain();
    expect(await server.ctx.storage.get(key)).toBeNull();
  });
});

describe("retention", () => {
  it("deletes what is older than the workspace allows, with stored files, and nothing newer", async () => {
    const owner = await server.workspace();
    const strict = await server.workspace("Strict");
    await strict.call("workspace.update", {
      body: {
        settings: {
          ...DEFAULT_WORKSPACE_SETTINGS,
          retention: { ...DEFAULT_WORKSPACE_SETTINGS.retention, recordingsDays: 5, diagnosticsDays: 5 },
        },
      },
    });
    const kept = await withRecording(owner, daysAgo(10));
    const gone = await withRecording(strict, daysAgo(10));
    const { db } = server.ctx;
    const feedbackId = createId("feedback");
    await db.insert(schema.feedback).values({
      id: feedbackId,
      workspaceId: gone.workspaceId,
      projectId: gone.projectId,
      recordingId: gone.recordingId,
      source: "widget",
      kind: "bug",
      title: "Broken",
      excerpt: "Broken",
      body: "Broken",
    });
    for (const { workspaceId } of [kept, gone])
      await db.insert(schema.diagnostics).values(
        [1, 10, 100].map((days) => ({
          id: createId("diagnostic"),
          workspaceId,
          kind: "console",
          level: "info",
          message: `${days} days`,
          at: daysAgo(days),
        })),
      );
    await db.insert(schema.auditLog).values(
      [1, 400].map((days) => ({
        id: createId("audit"),
        workspaceId: owner.workspaceId,
        actor: { type: "system" as const, id: null, name: "HELIX" },
        action: `${days} days`,
        createdAt: daysAgo(days),
      })),
    );

    await applyRetention(server.ctx);
    await server.drain();

    const messages = async (workspaceId: string) =>
      (await db.select().from(schema.diagnostics).where(eq(schema.diagnostics.workspaceId, workspaceId)))
        .map((d) => d.message)
        .sort();
    expect(await messages(owner.workspaceId)).toEqual(["1 days", "10 days"]);
    expect(await messages(strict.workspaceId)).toEqual(["1 days"]);
    expect((await db.select().from(schema.recordings)).map((r) => r.id)).toContain(kept.recordingId);
    expect((await db.select().from(schema.recordings)).map((r) => r.id)).not.toContain(gone.recordingId);
    expect(await server.ctx.storage.get(gone.key)).toBeNull();
    expect(await server.ctx.storage.get(kept.key)).not.toBeNull();
    expect((await syncChanges(strict)).at(-1)).toMatchObject({
      collection: "feedback",
      id: feedbackId,
      data: { recordingId: null },
    });
    expect((await audits(owner)).map((e) => e.action)).toContain("1 days");
    expect((await audits(owner)).map((e) => e.action)).not.toContain("400 days");
  });

  it("moves the date shown on recordings when the setting changes", async () => {
    const owner = await server.workspace();
    const { recordingId } = await withRecording(owner, daysAgo(2));
    const retention = { ...DEFAULT_WORKSPACE_SETTINGS.retention, recordingsDays: 90 };
    await owner.call("workspace.update", { body: { settings: { ...DEFAULT_WORKSPACE_SETTINGS, retention } } });
    const [row] = await server.ctx.db.select().from(schema.recordings).where(eq(schema.recordings.id, recordingId));
    expect(((row?.expiresAt.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0)) / 864e5).toBe(90);
  });
});
