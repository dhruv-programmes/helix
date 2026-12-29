import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionEvent, SyncDelta } from "@helix/contracts";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/kernel/config.ts";
import { SyncHub } from "../src/kernel/hub.ts";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

/* What the person who runs HELIX relies on. */

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const label = (client: Client, name: string) => client.call("labels.create", { body: { name, hue: 10 } });

describe("the health check", () => {
  it("fails for Docker and Kubernetes when the database cannot be reached, and says so", async () => {
    const healthy = await server.anonymous.raw("system.health");
    expect([healthy.statusCode, healthy.json()]).toEqual([
      200,
      { status: "ok", database: true, storage: true, details: null },
    ]);
    const owner = await server.workspace();
    expect((await owner.call("system.health")).details).toMatchObject({ version: expect.any(String) });
    const broken = vi.spyOn(server.ctx.db, "execute").mockRejectedValue(new Error("connection refused"));
    try {
      const response = await server.anonymous.raw("system.health");
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ status: "degraded", database: false, storage: true });
    } finally {
      broken.mockRestore();
    }
  });

  it("notices a files folder that exists and cannot be written to", async () => {
    const files = await mkdtemp(join(tmpdir(), "helix-files-"));
    const windows = process.platform === "win32";
    const icacls = (...args: string[]) => spawnSync("icacls", [files, ...args], { encoding: "utf8" });
    const fresh = await testServer({ STORAGE_URL: `file:${files}` });
    const health = async () => (await fresh.anonymous.raw("system.health")).json();
    try {
      expect(await health()).toMatchObject({ status: "ok", storage: true });
      expect(await readdir(files), "the check leaves nothing behind").toEqual([]);
      if (windows) icacls("/deny", "*S-1-1-0:(WD)");
      else await chmod(files, 0o500);
      // Root may write anywhere, so there is nothing to notice.
      if (process.getuid?.() !== 0) expect(await health()).toMatchObject({ status: "degraded", storage: false });
    } finally {
      if (windows) icacls("/remove:d", "*S-1-1-0");
      else await chmod(files, 0o700);
      await fresh.close();
      await rm(files, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("live updates", () => {
  /** A hub whose connection for notifications the test controls, on the real database. */
  async function hubOnBrokenLine() {
    const { handle, log } = server.ctx;
    const resumes: (() => void)[] = [];
    const state = { isDown: false };
    const hub = new SyncHub(
      {
        ...handle,
        get db() {
          if (state.isDown) throw new Error("connection refused");
          return handle.db;
        },
        listen: async (_channel, _handler, onListening) => {
          if (onListening) resumes.push(onListening);
          return async () => {};
        },
      },
      log,
    );
    await hub.start();
    return { hub, state, resume: () => resumes.forEach((run) => void run()) };
  }

  it("bring what changed while Postgres did not answer, without waiting for the next change", async () => {
    const owner = await server.workspace();
    const { hub, state, resume } = await hubOnBrokenLine();
    const received: SyncDelta[] = [];
    const stop = hub.subscribe({
      workspaceId: owner.workspaceId,
      userId: owner.userId,
      seq: 0,
      send: (delta) => received.push(delta),
    });
    // The notification of this change is lost.
    await label(owner, "one");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toEqual([]);
    resume();
    await expect.poll(() => received.map(({ seq }) => seq)).toEqual([1]);

    // Listening works again before the queries do.
    await label(owner, "two");
    state.isDown = true;
    resume();
    await new Promise((resolve) => setTimeout(resolve, 100));
    state.isDown = false;
    await expect.poll(() => received.map(({ seq }) => seq), { timeout: 6_000 }).toEqual([1, 2]);
    stop();
    await hub.stop();
  });

  it("make those who watch a run connect again, which is when they read what they missed", async () => {
    const { hub, resume } = await hubOnBrokenLine();
    const end = vi.fn();
    const send = (_events: ExecutionEvent[]) => {};
    hub.subscribeExecution({ workspaceId: "wsp_1", executionId: "exe_1", send, end });
    resume();
    expect(end).toHaveBeenCalledOnce();
    await hub.stop();
  });
});

it("makes every browser start over after a restore, when the step in docs/self-hosting.md was done", async () => {
  const owner = await server.workspace();
  for (const name of ["kept", "lost with the restore"]) await label(owner, name);
  const since = async (seq: number) => owner.call("sync.since", { query: { since: seq } });
  const inBrowser = 2;
  // The backup knows only the first change. People go on working until there are more than the browser has seen.
  const { workspaces, syncLog } = schema;
  await server.ctx.db.delete(syncLog).where(sql`${syncLog.workspaceId} = ${owner.workspaceId} and seq = 2`);
  await server.ctx.db.update(workspaces).set({ seq: 1 }).where(eq(workspaces.id, owner.workspaceId));
  await server.ctx.db.execute(sql`update workspaces set seq = seq + 1000000`);
  for (const name of ["after", "and another"]) await label(owner, name);
  expect(await since(inBrowser)).toEqual({ reset: true, seq: 1_000_003 });
  expect(await since(1_000_001)).toMatchObject({ reset: false, seq: 1_000_003 });
});

describe("configuration", () => {
  const key = { HELIX_SECRET_KEY: "0".repeat(64) };

  it("means the same with and without Docker", () => {
    const config = loadConfig({ ...key, NODE_ENV: "production", HELIX_PORT: "4100", HELIX_BIND: "0.0.0.0" });
    expect(config).toMatchObject({ host: "0.0.0.0", port: 4100, publicUrl: "http://localhost:4100" });
    // Inside the container these two decide.
    const inside = loadConfig({ ...key, NODE_ENV: "production", PORT: "4000", HOST: "0.0.0.0", HELIX_PORT: "4100" });
    expect(inside).toMatchObject({ host: "0.0.0.0", port: 4000 });
  });

  it("keeps the embedded database in the data folder, wherever the command is run", () => {
    const { dataDir, databaseUrl } = loadConfig(key);
    expect(dataDir).toBe(join(import.meta.dirname, "..", ".helix"));
    expect(databaseUrl).toBe(`embedded:${join(dataDir, "db")}`);
  });

  it("serves what was built in this checkout, and the page only outside development", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    const built = (...path: string[]) => (existsSync(join(root, ...path)) ? join(root, ...path) : null);
    const widgetDir = built("packages", "widget", "dist");
    expect(loadConfig({ ...key, NODE_ENV: "development" })).toMatchObject({ webDir: null, widgetDir });
    const webDir = built("apps", "web", "out");
    expect(loadConfig({ ...key, NODE_ENV: "production" })).toMatchObject({ webDir, widgetDir });
  });
});
