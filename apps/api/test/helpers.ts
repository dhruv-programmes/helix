import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { type AddressInfo, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  API_PREFIX,
  type BodyOf,
  type EndpointName,
  endpoints,
  type ParamsOf,
  type QueryOf,
  type ResponseOf,
  type Role,
} from "@helix/contracts";
import { createDatabase, schema } from "@helix/db";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE } from "../src/kernel/auth.ts";
import { loadConfig } from "../src/kernel/config.ts";
import type { AppContext } from "../src/kernel/context.ts";
import { createSecret, hashPassword, sha256 } from "../src/kernel/crypto.ts";
import { buildServer, createContext, shutdown } from "../src/server.ts";
import { addMember, createUser, createWorkspace } from "../src/services/workspaces.ts";

export const PASSWORD = "correct horse battery";
export const ORIGIN = "http://helix.test";

export class CallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> | undefined,
  ) {
    super(message);
  }
}

type Input<N extends EndpointName> = { params?: ParamsOf<N>; query?: QueryOf<N>; body?: BodyOf<N> };

/** One signed-in person, token holder or anonymous visitor, calling endpoints by contract name. */
export class Client {
  constructor(
    private readonly app: FastifyInstance,
    readonly headers: Record<string, string> = {},
    readonly userId = "",
    readonly workspaceId = "",
  ) {}

  async raw(
    name: EndpointName,
    input: { params?: unknown; query?: unknown; body?: unknown } = {},
    headers: Record<string, string> = {},
  ) {
    const def = endpoints[name];
    const path = def.path.replace(/:(\w+)/g, (_match, key: string) =>
      encodeURIComponent(String((input.params as Record<string, unknown>)?.[key] ?? "missing")),
    );
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries((input.query as Record<string, unknown>) ?? {}))
      if (value !== undefined) query.set(key, String(value));
    return this.app.inject({
      method: def.method,
      url: `${API_PREFIX}${path}${query.size ? `?${query}` : ""}`,
      headers: { origin: ORIGIN, ...this.headers, ...headers },
      ...(input.body === undefined ? {} : { payload: input.body as object }),
    });
  }

  /** Resolves with the typed response, or throws CallError. */
  async call<N extends EndpointName>(
    name: N,
    input: Input<N> = {},
    headers: Record<string, string> = {},
  ): Promise<ResponseOf<N>> {
    const response = await this.raw(name, input, headers);
    const body = response.body ? JSON.parse(response.body) : undefined;
    if (response.statusCode >= 400)
      throw new CallError(
        response.statusCode,
        body?.error?.code,
        body?.error?.message ?? response.body,
        body?.error?.fields,
      );
    return body as ResponseOf<N>;
  }
}

export interface TestServer {
  app: FastifyInstance;
  ctx: AppContext;
  anonymous: Client;
  /** A fresh workspace with an owner. */
  workspace(name?: string): Promise<Client>;
  /** Another person in the same workspace. */
  member(of: Client, role: Role, name?: string): Promise<Client>;
  /** Runs every due background job, including ones that those jobs enqueue. */
  drain(): Promise<void>;
  close(): Promise<void>;
}

/**
 * In memory, or a new database on the Postgres server that TEST_DATABASE_URL names. Never a shared one: files run at the
 * same time, begin with the same people, and expect a server nobody has used.
 */
function testDatabase() {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) return { url: "memory:", create: async () => {}, drop: async () => {} };
  const name = `helix_test_${randomBytes(6).toString("hex")}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  const run = async (statement: string) => {
    const admin = await createDatabase(server, { maxConnections: 1 });
    await admin.db.execute(sql.raw(statement)).finally(() => admin.close());
  };
  return {
    url: url.href,
    create: () => run(`create database ${name}`),
    drop: () => run(`drop database if exists ${name} with (force)`),
  };
}

/** Boots the real server on a Postgres of its own. Pass env to change configuration. */
export async function testServer(env: Record<string, string> = {}): Promise<TestServer> {
  const dir = await mkdtemp(join(tmpdir(), "helix-test-"));
  const database = testDatabase();
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: database.url,
    HELIX_DATA_DIR: dir,
    PUBLIC_URL: ORIGIN,
    ...env,
  });
  await database.create();
  const ctx = await createContext(config);
  const app = await buildServer(ctx);
  let people = 0;
  const passwordHash = await hashPassword(PASSWORD);

  // Writes the session directly: sign-in is rate limited, and has its own tests.
  const signIn = async (userId: string, workspaceId: string) => {
    const token = createSecret("hlx_ses");
    await ctx.db
      .insert(schema.sessions)
      .values({ tokenHash: sha256(token), userId, workspaceId, expiresAt: new Date(Date.now() + 3600_000) });
    return new Client(app, { cookie: `${SESSION_COOKIE}=${token}` }, userId, workspaceId);
  };
  const join_ = async (workspaceId: string, role: Role, name: string) => {
    const email = `person${++people}@example.test`;
    const user = await createUser(ctx.db, { email, name, passwordHash });
    await addMember(ctx.db, workspaceId, user.id, role);
    return signIn(user.id, workspaceId);
  };

  return {
    app,
    ctx,
    anonymous: new Client(app),
    workspace: async (name = "Acme") => join_((await createWorkspace(ctx.db, { name })).id, "owner", "Olive Owner"),
    member: (of, role, name = `${role} person`) => join_(of.workspaceId, role, name),
    drain: () => ctx.jobs.drain(),
    close: async () => {
      await shutdown(app, ctx);
      await database.drop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Everything the workspace's sync log has recorded after `since`, flattened. */
export async function syncChanges(client: Client, since = 0) {
  const result = await client.call("sync.since", { query: { since } as never });
  return result.reset ? [] : result.deltas.flatMap((delta) => delta.changes);
}

export { schema };

export interface Mailbox {
  server: Server;
  port: number;
  messages: string[];
}
/** Just enough SMTP to receive a message. */
export async function openMailbox(): Promise<Mailbox> {
  const messages: string[] = [];
  const smtp = createServer((socket) => {
    let data: string | null = null;
    let pending = "";
    socket.on("error", () => {});
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      pending += chunk.toString();
      for (let end = pending.indexOf("\r\n"); end >= 0; end = pending.indexOf("\r\n")) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (data !== null) {
          if (line !== ".") data += `${line}\r\n`;
          else {
            messages.push(data);
            data = null;
            socket.write("250 stored\r\n");
          }
        } else if (line === "DATA") {
          data = "";
          socket.write("354 go on\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((done) => smtp.listen(0, "127.0.0.1", done));
  return { server: smtp, port: (smtp.address() as AddressInfo).port, messages };
}
