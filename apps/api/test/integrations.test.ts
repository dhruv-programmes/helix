import { createServer, type IncomingMessage, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Socket, type Server as TcpServer } from "node:net";
import { createId, DEFAULT_REPOSITORY_CONFIG } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkDueIntegrations } from "../src/modules/integrations.ts";
import { loadIntegration, webhookSecretContext } from "../src/services/credentials.ts";
import { type Client, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

type Answer = { status?: number; headers?: Record<string, string>; body?: unknown };

let server: TestServer;
let http: Server;
let smtp: TcpServer;
let base = "";
let smtpPort = 0;
let requests: { method: string; path: string; headers: IncomingMessage["headers"] }[] = [];
let answer: (path: string, headers: IncomingMessage["headers"]) => Answer;
const sockets = new Set<Socket>();

const listen = async (it: Server | TcpServer) => {
  await new Promise<void>((resolve) => it.listen(0, "127.0.0.1", resolve));
  return (it.address() as AddressInfo).port;
};

/** Just enough SMTP for a client to sign in with AUTH PLAIN. */
const speakSmtp = (socket: Socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket)).on("error", () => socket.destroy());
  socket.write("220 mail.test ESMTP\r\n");
  socket.on("data", (data) => {
    const [command = "", kind, token = ""] = data.toString().trim().split(" ");
    if (command === "EHLO") socket.write("250-mail.test\r\n250 AUTH PLAIN\r\n");
    else if (command === "AUTH" && kind === "PLAIN") {
      const good = Buffer.from(token, "base64").toString() === "\0helix\0mail-password";
      socket.write(good ? "235 ok\r\n" : "535 no such user mail-password-echo\r\n");
    } else if (command === "QUIT") socket.end("221 bye\r\n");
    else socket.write("250 ok\r\n");
  });
};

beforeAll(async () => {
  server = await testServer({ ALLOW_PRIVATE_NETWORK: "true" });
  http = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push({ method: request.method ?? "", path, headers: request.headers });
    const { status = 200, headers = {}, body = {} } = answer(path, request.headers);
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  });
  base = `http://127.0.0.1:${await listen(http)}`;
  smtp = createTcpServer(speakSmtp);
  smtpPort = await listen(smtp);
}, 60_000);
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  http.closeAllConnections();
  await Promise.all([http, smtp].map((it) => new Promise((resolve) => it.close(resolve))));
  await server.close();
});
beforeEach(() => {
  requests = [];
  answer = github();
});

const github =
  (scopes: string | null = "repo, workflow", token = "ghp_good") =>
  (path: string, headers: IncomingMessage["headers"]): Answer => {
    if (headers.authorization !== `Bearer ${token}`)
      return { status: 401, body: { message: `Bad credentials: ${headers.authorization}` } };
    if (path === "/user")
      return { headers: scopes === null ? {} : { "x-oauth-scopes": scopes }, body: { login: "olive" } };
    return { body: [] };
  };
const connect = (client: Client, body: { config?: Record<string, unknown>; secret?: string; name?: string } = {}) =>
  client.call("integrations.save", {
    params: { kind: "github" },
    body: { secret: "ghp_good", ...body, config: { apiUrl: base, ...body.config } },
  });
const stored = async (client: Client, kind = "github") =>
  (
    await server.ctx.db
      .select()
      .from(schema.integrations)
      .where(and(eq(schema.integrations.workspaceId, client.workspaceId), eq(schema.integrations.kind, kind)))
  )[0];

describe("GitHub", () => {
  it("checks the token first, then stores it sealed and out of every member's sight", async () => {
    const owner = await server.workspace();
    const saved = await connect(owner, { secret: " ghp_good\n", config: { webhookSecret: "a-secret-from-github" } });

    expect(requests[0]).toMatchObject({ path: "/user", headers: { authorization: "Bearer ghp_good" } });
    expect(saved).toMatchObject({
      name: "GitHub (olive)",
      status: "connected",
      config: { apiUrl: base },
      lastError: null,
    });
    expect(saved.permissions).toContainEqual({ label: "Push branches", granted: true });

    const row = await stored(owner);
    expect((await loadIntegration(server.ctx, owner.workspaceId, "github"))?.secret).toBe("ghp_good");
    expect(server.ctx.vault.open(row?.webhookSecretCipher ?? "", webhookSecretContext(row?.id ?? ""))).toBe(
      "a-secret-from-github",
    );
    const audit = await owner.call("audit.list", { query: {} as never });
    const visible = JSON.stringify([saved, row, await syncChanges(owner), audit]);
    expect(audit.items.map((entry) => entry.action)).toContain("integration.connected");
    expect(visible).not.toContain("ghp_good");
    expect(visible).not.toContain("a-secret-from-github");
  });

  it("shows a webhook secret it made up once, and never again", async () => {
    const owner = await server.workspace();
    const first = await connect(owner);
    const row = await stored(owner);
    expect(first.webhookSecret).toMatch(/^hlx_ghk/);
    expect(server.ctx.vault.open(row?.webhookSecretCipher ?? "", webhookSecretContext(row?.id ?? ""))).toBe(
      first.webhookSecret,
    );
    expect((await connect(owner)).webhookSecret).toBeNull();
    const later = JSON.stringify([await syncChanges(owner), await owner.call("audit.list", { query: {} as never })]);
    expect(later).not.toContain(first.webhookSecret);
  });

  it("generates a webhook secret once and keeps it when the connection changes", async () => {
    const owner = await server.workspace();
    await connect(owner);
    const first = (await stored(owner))?.webhookSecretCipher;
    expect(first).toBeTruthy();
    await connect(owner, { name: "Our GitHub" });
    expect(await stored(owner)).toMatchObject({ webhookSecretCipher: first, name: "Our GitHub" });
  });

  it("asks GitHub as often as before once the webhook has another secret", async () => {
    const owner = await server.workspace();
    await connect(owner);
    const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
    const r = schema.repositories;
    await server.ctx.db.insert(r).values({
      id: createId("repository"),
      workspaceId: owner.workspaceId,
      projectId: project.id,
      provider: "github",
      name: "acme/shop",
      location: "https://github.com/acme/shop.git",
      defaultBranch: "main",
      config: DEFAULT_REPOSITORY_CONFIG,
      lastEventAt: new Date(),
    });
    const heard = async () =>
      (await server.ctx.db.select().from(r).where(eq(r.workspaceId, owner.workspaceId)))[0]?.lastEventAt;
    await connect(owner, { name: "Our GitHub" });
    expect(await heard()).toBeInstanceOf(Date);
    await connect(owner, { config: { webhookSecret: "another-secret-from-github" } });
    expect(await heard()).toBeNull();
  });

  it("does not save a refused token, and never repeats it", async () => {
    const owner = await server.workspace();
    const response = await owner.raw("integrations.save", {
      params: { kind: "github" },
      body: { config: { apiUrl: base }, secret: "ghp_wrong" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.fields).toEqual({ secret: "Not accepted" });
    expect(response.body).not.toContain("ghp_wrong");
    expect(await stored(owner)).toBeUndefined();
  });

  it("keeps the stored token when none is sent, but never sends it to a new address", async () => {
    const owner = await server.workspace();
    await connect(owner);
    const { secret: _none, ...update } = { secret: undefined, config: { apiUrl: base }, name: "Renamed" };
    expect(await owner.call("integrations.save", { params: { kind: "github" }, body: update })).toMatchObject({
      name: "Renamed",
    });
    expect((await loadIntegration(server.ctx, owner.workspaceId, "github"))?.secret).toBe("ghp_good");

    requests = [];
    const moved = await owner.raw("integrations.save", {
      params: { kind: "github" },
      body: { config: { apiUrl: `${base}/elsewhere` } },
    });
    expect(moved.statusCode).toBe(400);
    expect(moved.json().error.fields).toHaveProperty("secret");
    expect(requests).toEqual([]);
    expect((await stored(owner))?.config).toEqual({ apiUrl: base });
  });

  it("does not claim rights a fine-grained token never listed", async () => {
    answer = github(null);
    const { permissions } = await connect(await server.workspace());
    expect(permissions.find((permission) => permission.label.startsWith("Push branches"))?.granted).toBe(false);
  });

  it("refuses settings it does not know, so a misplaced secret is not synced to everyone", async () => {
    const owner = await server.workspace();
    const response = await owner.raw("integrations.save", {
      params: { kind: "github" },
      body: { config: { apiUrl: base, token: "ghp_good" }, secret: "ghp_good" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.fields).toHaveProperty(["config.token"]);
    expect(requests).toEqual([]);
  });

  it("records a failed check and tells the admins once, then recovers", async () => {
    const owner = await server.workspace();
    await connect(owner);
    answer = github("repo", "ghp_other");
    const later = Date.now() + 7 * 3600_000;
    await checkDueIntegrations(server.ctx);
    expect(await stored(owner)).toMatchObject({ status: "connected" });
    await checkDueIntegrations(server.ctx, later);
    await checkDueIntegrations(server.ctx, later);
    const row = await stored(owner);
    expect(row).toMatchObject({ status: "error" });
    expect(row?.lastError).toContain("did not accept this token");
    const told = await server.ctx.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.workspaceId, owner.workspaceId));
    expect(told.map((entry) => entry.userId)).toEqual([owner.userId]);

    answer = github();
    expect(await owner.call("integrations.check", { params: { kind: "github" } })).toMatchObject({
      status: "connected",
      lastError: null,
    });
  });

  it("lists repositories page by page, and says so when GitHub is not connected", async () => {
    const owner = await server.workspace();
    expect((await owner.raw("integrations.githubRepos")).statusCode).toBe(409);
    await connect(owner);
    const repository = (n: number) => ({
      full_name: `acme/shop-${n}`,
      clone_url: `https://github.com/acme/shop-${n}.git`,
      default_branch: "main",
      private: true,
      permissions: { push: n === 0 },
    });
    answer = (path) => {
      const page = Number(new URL(path, base).searchParams.get("page"));
      return { body: Array.from({ length: page === 1 ? 100 : 1 }, (_, n) => repository((page - 1) * 100 + n)) };
    };
    const repositories = await owner.call("integrations.githubRepos");
    expect(repositories).toHaveLength(101);
    expect(repositories[0]).toEqual({
      name: "acme/shop-0",
      location: "https://github.com/acme/shop-0.git",
      defaultBranch: "main",
      private: true,
      canPush: true,
    });
  });
});

describe("email", () => {
  const save = (client: Client, secret: string) =>
    client.raw("integrations.save", {
      params: { kind: "email" },
      body: {
        config: {
          host: "127.0.0.1",
          port: smtpPort,
          secure: false,
          username: "helix",
          from: "HELIX <helix@acme.test>",
        },
        secret,
      },
    });

  it("refuses a mail server on a private network, unless the operator allowed that", async () => {
    const strict = await testServer({ ALLOW_PRIVATE_NETWORK: "false" });
    try {
      const refused = await save(await strict.workspace(), "mail-password");
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error.fields).toEqual({ "config.host": "Private address" });
    } finally {
      await strict.close();
    }
  }, 60_000);

  it("signs in to the mail server before saving", async () => {
    const owner = await server.workspace();
    const refused = await save(owner, "wrong-password");
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.fields).toEqual({ secret: "Not accepted" });
    expect(refused.body).not.toContain("echo");
    expect(await stored(owner, "email")).toBeUndefined();

    const saved = await save(owner, "mail-password");
    expect(saved.json()).toMatchObject({ status: "connected", name: "Email (helix)" });
    expect(saved.body).not.toContain("mail-password");
  });
});

describe("AI provider", () => {
  const save = (client: Client, config: Record<string, unknown>, secret?: string) =>
    client.raw("integrations.save", {
      params: { kind: "ai" },
      body: { config, ...(secret === undefined ? {} : { secret }) },
    });

  it("looks up the model without asking it anything", async () => {
    answer = (path, headers) =>
      headers["x-api-key"] !== "sk-good"
        ? { status: 401 }
        : path === "/v1/models/claude-test"
          ? { body: { id: "claude-test", lifecycle: "active" } }
          : { status: 404 };
    const owner = await server.workspace();
    const config = { provider: "anthropic", baseUrl: `${base}/v1/`, model: "claude-test" };
    const saved = await save(owner, config, "sk-good");
    expect(saved.json()).toMatchObject({
      config: { provider: "anthropic", baseUrl: base, model: "claude-test" },
      permissions: [{ label: "Ask claude-test questions", granted: true }],
    });
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /v1/models/claude-test"]);

    expect((await save(owner, { ...config, model: "claude-none" })).json().error.fields).toEqual({
      "config.model": "Not available",
    });
    expect((await save(owner, config, "sk-bad")).json().error.fields).toEqual({ secret: "Not accepted" });
  });

  it("accepts a gateway without a key, and shows when it does not list the model", async () => {
    answer = () => ({ body: { data: [{ id: "llama" }] } });
    const config = { provider: "openai_compatible", baseUrl: `${base}/v1`, model: "mixtral" };
    const saved = await save(await server.workspace(), config);
    expect(saved.json().permissions).toEqual([{ label: expect.stringContaining("does not list"), granted: false }]);
    expect(requests).toMatchObject([{ path: "/v1/models" }]);
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });
});

describe("access", () => {
  it("is for admins of the same workspace only", async () => {
    const owner = await server.workspace();
    await connect(owner);
    const member = await server.member(owner, "member");
    const stranger = await server.workspace("Other");
    const params = { kind: "github" as const };
    expect((await member.raw("integrations.save", { params, body: { config: {} } })).statusCode).toBe(403);
    expect((await member.raw("integrations.delete", { params })).statusCode).toBe(403);
    expect((await stranger.raw("integrations.check", { params })).statusCode).toBe(404);
    expect((await stranger.raw("integrations.delete", { params })).statusCode).toBe(404);
    expect(await stored(owner)).toBeDefined();
    expect((await owner.raw("integrations.delete", { params })).statusCode).toBe(200);
    expect(await stored(owner)).toBeUndefined();
  });

  it("sends no credential to a private or unencrypted address unless the server allows it", async () => {
    const strict = await testServer();
    try {
      const owner = await strict.workspace();
      for (const apiUrl of ["https://127.0.0.1/api", "http://github.example.com"]) {
        const response = await owner.raw("integrations.save", {
          params: { kind: "github" },
          body: { config: { apiUrl }, secret: "ghp_good" },
        });
        expect(response.json().error.fields).toHaveProperty(["config.apiUrl"]);
      }
    } finally {
      await strict.close();
    }
  }, 60_000);
});
