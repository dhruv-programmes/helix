import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type Capability,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  type WEBHOOK_EVENTS,
} from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pruneDeliveries, WEBHOOK_JOB } from "../src/modules/webhooks.ts";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

interface Received {
  headers: Record<string, string>;
  body: string;
}

let server: TestServer;
let http: Server;
let url = "";
let received: Received[] = [];
let status = 200;

beforeAll(async () => {
  server = await testServer({ ALLOW_PRIVATE_NETWORK: "true" });
  http = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ headers: request.headers as Record<string, string>, body: Buffer.concat(chunks).toString() });
      response.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/hook`;
}, 60_000);
afterAll(async () => {
  http.closeAllConnections();
  await new Promise((resolve) => http.close(resolve));
  await server.close();
});
beforeEach(() => {
  received = [];
  status = 200;
});

const { webhooks, jobs } = schema;
const addHook = (client: Client, events: (typeof WEBHOOK_EVENTS)[number][] = ["issue.created"]) =>
  client.call("webhooks.create", { body: { url, events } });
const addProject = (client: Client) => client.call("projects.create", { body: { key: "HEL", name: "Shop" } });
const report = (client: Client, projectId: string, title = "Checkout hangs") =>
  client.call("issues.create", { body: { projectId, title } as never });
const deliveriesOf = (client: Client, id: string) => client.call("webhooks.deliveries", { params: { id } });
const hookRow = async (id: string) => (await server.ctx.db.select().from(webhooks).where(eq(webhooks.id, id)))[0];

/** Lets waiting retries run now. */
const skipWait = async () => {
  const waiting = and(eq(jobs.kind, WEBHOOK_JOB), eq(jobs.state, "queued"));
  const rows = await server.ctx.db.select({ runAt: jobs.runAt }).from(jobs).where(waiting);
  await server.ctx.db
    .update(jobs)
    .set({ runAt: new Date(0) })
    .where(waiting);
  await server.drain();
  return rows.map((row) => row.runAt.getTime() - Date.now());
};

describe("webhooks", () => {
  it("delivers a signed event to the hooks that asked for it", async () => {
    const owner = await server.workspace();
    const { webhook, secret } = await addHook(owner);
    await addHook(owner, ["feedback.created"]);
    expect(secret).toMatch(/^hlx_whk_/);
    const project = await addProject(owner);
    const issue = await report(owner, project.id);
    await server.drain();

    expect(received).toHaveLength(1);
    const { headers, body } = received[0] as Received;
    const payload = JSON.parse(body);
    expect(payload).toMatchObject({
      id: expect.stringMatching(/^job_/),
      event: "issue.created",
      createdAt: expect.any(String),
      workspaceId: owner.workspaceId,
      actor: { type: "user", id: owner.userId },
      data: { issue: { id: issue.id, title: "Checkout hangs" } },
    });
    const [delivery] = await deliveriesOf(owner, webhook.id);
    expect(delivery).toMatchObject({ status: "delivered", attempts: 1, responseStatus: 200, event: "issue.created" });
    expect(headers).toMatchObject({ "x-helix-event": "issue.created", "x-helix-delivery": delivery?.id });
    const expected = createHmac("sha256", secret).update(`${headers["x-helix-timestamp"]}.${body}`).digest("hex");
    expect(headers["x-helix-signature"]).toBe(`sha256=${expected}`);
  });

  it("shows the signing secret once and stores it sealed", async () => {
    const owner = await server.workspace();
    const { webhook, secret } = await addHook(owner);
    const everything = JSON.stringify([
      await owner.call("webhooks.list"),
      await hookRow(webhook.id),
      await owner.call("audit.list", { query: {} as never }),
    ]);
    expect(everything).toContain(webhook.id);
    expect(everything).not.toContain(secret);
  });

  it("creates each delivery once, even when the event is processed again", async () => {
    const owner = await server.workspace();
    const { webhook } = await addHook(owner);
    await report(owner, (await addProject(owner)).id);
    await server.drain();
    const again = and(eq(jobs.kind, "domain_event"), eq(jobs.workspaceId, owner.workspaceId));
    await server.ctx.db
      .update(jobs)
      .set({ state: "queued", runAt: new Date(0) })
      .where(again);
    await server.drain();
    expect(await deliveriesOf(owner, webhook.id)).toHaveLength(1);
    expect(received).toHaveLength(1);
  });

  it("retries with growing waits, gives up after six attempts, and recovers", async () => {
    status = 503;
    const owner = await server.workspace();
    const { webhook } = await addHook(owner);
    const project = await addProject(owner);
    await report(owner, project.id);
    await server.drain();
    expect(await deliveriesOf(owner, webhook.id)).toMatchObject([
      { status: "pending", attempts: 1, responseStatus: 503, error: "The receiver answered with status 503" },
    ]);
    const waits: number[] = [];
    for (let attempt = 2; attempt <= 6; attempt++) waits.push(...(await skipWait()));
    expect(waits).toHaveLength(5);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(received).toHaveLength(6);
    expect(new Set(received.map((request) => request.headers["x-helix-delivery"])).size).toBe(1);
    expect(await deliveriesOf(owner, webhook.id)).toMatchObject([{ status: "failed", attempts: 6 }]);
    expect(await skipWait()).toEqual([]);
    expect(await hookRow(webhook.id)).toMatchObject({ failureCount: 1, enabled: true });

    status = 204;
    await report(owner, project.id, "Another");
    await server.drain();
    expect(await hookRow(webhook.id)).toMatchObject({ failureCount: 0, lastStatus: 204 });
  });

  it("turns a hook off after 50 failed deliveries in a row and tells the admins", async () => {
    status = 500;
    const owner = await server.workspace();
    await server.member(owner, "member");
    const { webhook } = await addHook(owner);
    await server.ctx.db.update(webhooks).set({ failureCount: 49 }).where(eq(webhooks.id, webhook.id));
    const project = await addProject(owner);
    await report(owner, project.id);
    await server.drain();
    for (let attempt = 2; attempt <= 6; attempt++) await skipWait();
    expect(await hookRow(webhook.id)).toMatchObject({ enabled: false, failureCount: 50 });
    const told = await server.ctx.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.workspaceId, owner.workspaceId));
    expect(told.map((entry) => entry.userId)).toEqual([owner.userId]);
    expect(told[0]?.title).toContain("was turned off");

    received = [];
    await report(owner, project.id, "Another");
    await server.drain();
    expect(received).toEqual([]);
    await owner.call("webhooks.update", { params: { id: webhook.id }, body: { enabled: true } });
    expect(await hookRow(webhook.id)).toMatchObject({ enabled: true, failureCount: 0 });
  });

  it("sends a test at once and reports what happened", async () => {
    const owner = await server.workspace();
    const { webhook } = await addHook(owner);
    const params = { id: webhook.id };
    expect(await owner.call("webhooks.test", { params })).toMatchObject({ event: "test", status: "delivered" });
    status = 404;
    expect(await owner.call("webhooks.test", { params })).toMatchObject({
      status: "failed",
      attempts: 1,
      responseStatus: 404,
    });
    expect(await hookRow(webhook.id)).toMatchObject({ failureCount: 0, lastStatus: 404 });
  });

  it("belongs to the admins of one workspace", async () => {
    const owner = await server.workspace();
    const { webhook } = await addHook(owner);
    const member = await server.member(owner, "member");
    const stranger = await server.workspace("Other");
    const params = { id: webhook.id };
    expect((await member.raw("webhooks.list")).statusCode).toBe(403);
    expect(await stranger.call("webhooks.list")).toEqual([]);
    for (const name of ["webhooks.update", "webhooks.delete", "webhooks.deliveries", "webhooks.test"] as const)
      expect(
        (await stranger.raw(name, { params, body: name === "webhooks.update" ? { enabled: false } : undefined }))
          .statusCode,
      ).toBe(404);
    expect(received).toEqual([]);
    expect(await hookRow(webhook.id)).toMatchObject({ enabled: true });
  });

  it("deletes old deliveries", async () => {
    const owner = await server.workspace();
    const { webhook } = await addHook(owner);
    await owner.call("webhooks.test", { params: { id: webhook.id } });
    await pruneDeliveries(server.ctx, Date.now() + 29 * 24 * 3600_000);
    expect(await deliveriesOf(owner, webhook.id)).toHaveLength(1);
    await pruneDeliveries(server.ctx, Date.now() + 31 * 24 * 3600_000);
    expect(await deliveriesOf(owner, webhook.id)).toHaveLength(0);
  });
});

describe("POST /hooks/deploy", () => {
  const SHA = "a".repeat(40);
  const MERGE = "b".repeat(40);
  let number = 1;

  const token = async (client: Client, scopes: Capability[] = ["executions.review"]) =>
    (await client.call("tokens.create", { body: { name: "CI", scopes, expiresInDays: null } })).secret;
  const deploy = (bearer: string | null, body: Record<string, unknown>) =>
    server.app.inject({
      method: "POST",
      url: "/hooks/deploy",
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      payload: { environment: "production", status: "success", ...body },
    });
  /** An execution that proposed SHA, approved or with a pull request merged as `mergeSha`. */
  const execution = async (client: Client, mergeSha: string | null = null, review: "approved" | null = "approved") => {
    const { workspaceId } = client;
    const project = await addProject(client);
    const issue = await report(client, project.id);
    const ids = { repository: createId("repository"), agent: createId("agent"), execution: createId("execution") };
    const { db } = server.ctx;
    await db.insert(schema.repositories).values({
      id: ids.repository,
      workspaceId,
      projectId: project.id,
      provider: "github",
      name: "acme/shop",
      location: "https://github.com/acme/shop.git",
      defaultBranch: "main",
      config: DEFAULT_REPOSITORY_CONFIG,
    });
    const shared = { workspaceId, permissions: DEFAULT_AGENT_PERMISSIONS, limits: DEFAULT_EXECUTION_LIMITS };
    await db.insert(schema.agents).values({ ...shared, id: ids.agent, name: "Claude", kind: "claude_code" });
    await db.insert(schema.executions).values({
      ...shared,
      id: ids.execution,
      number: number++,
      issueId: issue.id,
      projectId: project.id,
      repositoryId: ids.repository,
      agentId: ids.agent,
      environment: "local",
      state: review ? "completed" : "ready",
      review,
      baseBranch: "main",
      headSha: SHA,
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
      createdBy: { type: "user", id: client.userId, name: "Olive" },
    });
    if (mergeSha)
      await db.insert(schema.pullRequests).values({
        id: createId("pullRequest"),
        workspaceId,
        projectId: project.id,
        repositoryId: ids.repository,
        executionId: ids.execution,
        provider: "github",
        number: 1,
        title: "Fix",
        state: "merged",
        author: { type: "user", id: client.userId, name: "Olive" },
        headBranch: "fix",
        baseBranch: "main",
        mergeSha,
      });
    return ids.execution;
  };
  const evidence = async (executionId: string) =>
    server.ctx.db.select().from(schema.verifications).where(eq(schema.verifications.executionId, executionId));

  it("records a deployment on the execution whose commit was deployed, once", async () => {
    const owner = await server.workspace();
    const id = await execution(owner);
    const bearer = await token(owner);
    const body = { sha: SHA.toUpperCase(), url: "https://shop.example.com" };
    const first = await deploy(bearer, body);
    expect(first.json()).toMatchObject({ ok: true, executions: [{ id }] });
    expect((await deploy(bearer, body)).statusCode).toBe(200);
    expect(await evidence(id)).toMatchObject([
      { level: "deployment", status: "passed", source: "webhook", headSha: SHA, actor: { type: "integration" } },
    ]);
    await deploy(bearer, { sha: SHA, status: "failure" });
    expect((await evidence(id)).map((row) => row.status).sort()).toEqual(["failed", "passed"]);
    const [row] = await server.ctx.db.select().from(schema.executions).where(eq(schema.executions.id, id));
    expect(row?.evidence.deployment).toBe("failed");
    expect(row?.evidence.confirmed_resolution ?? null).toBeNull();
  });

  it("tells what is live from what is only a preview or was never approved", async () => {
    const owner = await server.workspace();
    const bearer = await token(owner);
    const id = await execution(owner);
    await deploy(bearer, { sha: SHA, environment: "preview" });
    await deploy(bearer, { sha: SHA, environment: "production", production: false });
    expect(await evidence(id)).toEqual([]);
    // A name HELIX cannot know is live unless the pipeline says otherwise.
    await deploy(bearer, { sha: SHA, environment: "eu-west" });
    await deploy(bearer, { sha: SHA, environment: "staging", production: true });
    expect(await evidence(id)).toHaveLength(2);

    const other = await server.workspace("Waiting");
    const waiting = await execution(other, null, null);
    await deploy(await token(other), { sha: SHA });
    expect(await evidence(waiting), "nobody approved this one").toEqual([]);
  });

  it("finds an execution through the commit its pull request was merged as", async () => {
    const owner = await server.workspace();
    const id = await execution(owner, MERGE);
    expect((await deploy(await token(owner), { sha: MERGE })).json()).toMatchObject({ executions: [{ id }] });
    expect(await evidence(id)).toMatchObject([{ level: "deployment", headSha: MERGE }]);
  });

  it("never reaches another workspace, and reports when nothing matched", async () => {
    const owner = await server.workspace();
    const id = await execution(owner);
    const stranger = await server.workspace("Other");
    const response = await deploy(await token(stranger), { sha: SHA });
    expect(response.json()).toEqual({ ok: true, executions: [] });
    expect(await evidence(id)).toEqual([]);
  });

  it("needs an API token with the right scope and a full commit hash", async () => {
    const owner = await server.workspace();
    expect((await deploy(null, { sha: SHA })).statusCode).toBe(401);
    expect((await deploy("hlx_nope", { sha: SHA })).statusCode).toBe(401);
    expect((await deploy(await token(owner, ["workspace.read"]), { sha: SHA })).statusCode).toBe(403);
    const good = await token(owner);
    expect((await deploy(good, { sha: "main" })).statusCode).toBe(400);
    expect((await deploy(good, { sha: SHA, url: "javascript:alert(1)" })).statusCode).toBe(400);
    const bySession = await server.app.inject({
      method: "POST",
      url: "/hooks/deploy",
      headers: { ...owner.headers, origin: "http://helix.test" },
      payload: { sha: SHA, environment: "production", status: "success" },
    });
    expect(bySession.statusCode).toBe(401);
  });
});

it("refuses private addresses unless the server allows them", async () => {
  const strict = await testServer();
  try {
    const owner = await strict.workspace();
    for (const address of ["http://127.0.0.1/hook", "http://localhost/", "http://[::1]/", "ftp://example.com/"]) {
      const response = await owner.raw("webhooks.create", { body: { url: address, events: ["issue.created"] } });
      expect(response.statusCode).toBe(400);
    }
  } finally {
    await strict.close();
  }
}, 60_000);
