import { get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { createId } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { type Job, JobQueue } from "../src/kernel/jobs.ts";
import { schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
let port = 0;
beforeAll(async () => {
  server = await testServer();
  await server.app.listen({ port: 0, host: "127.0.0.1" });
  port = (server.app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(() => server.close());

const stream = (headers: Record<string, string>) => {
  const request = get({ port, host: "127.0.0.1", path: "/api/v1/sync/stream?since=0", headers });
  request.on("error", () => {});
  const answered = new Promise<IncomingMessage>((resolve) => request.on("response", resolve));
  return { request, answered };
};
const nobodyListens = () => vi.waitFor(() => expect(server.ctx.hub.connections).toBe(0), { timeout: 5000 });

it("forgets a live connection when its browser goes away, however early that is", async () => {
  const owner = await server.workspace();
  const open = stream(owner.headers);
  expect((await open.answered).statusCode).toBe(200);
  await vi.waitFor(() => expect(server.ctx.hub.connections).toBe(1));
  open.request.destroy();
  await nobodyListens();

  // Gone while HELIX is still looking up who it is.
  const early = Array.from({ length: 20 }, () => stream(owner.headers).request);
  await new Promise((resolve) => setTimeout(resolve, 5));
  for (const request of early) request.destroy();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await nobodyListens();
});

it("ends the stream of a session that is over, and survives what is sent afterwards", async () => {
  const owner = await server.workspace();
  // The beat that looks after the session is too slow for a test.
  const every = globalThis.setInterval;
  const quick = vi
    .spyOn(globalThis, "setInterval")
    .mockImplementation(((run: () => void, ms: number) => every(run, ms === 20_000 ? 50 : ms)) as typeof setInterval);
  const open = stream(owner.headers);
  const response = await open.answered;
  quick.mockRestore();
  // Never read, like a browser that hangs.
  response.pause();
  await server.ctx.db.delete(schema.sessions).where(eq(schema.sessions.userId, owner.userId));
  await nobodyListens();
  expect((await server.anonymous.raw("system.health")).statusCode).toBe(200);
});

it("limits how many streams one person can hold", async () => {
  const owner = await server.workspace();
  const open = [];
  for (let i = 0; i < 50; i++) {
    const next = stream(owner.headers);
    expect((await next.answered).statusCode).toBe(200);
    open.push(next.request);
  }
  expect((await stream(owner.headers).answered).statusCode).toBe(429);
  for (const request of open) request.destroy();
  await nobodyListens();
});

it("lives on when the result of a job cannot be saved", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const broken = {
    db: {
      update: () => {
        throw new Error("connection refused");
      },
    },
  };
  const jobs = new JobQueue(broken as never, log as never);
  jobs.register("test.fails", () => Promise.reject(new Error("no database")));
  const inside = jobs as unknown as { track(work: Promise<void>): void; run(job: Job): Promise<void> };
  const job = { id: "job_1", kind: "test.fails", workspaceId: null, payload: {}, attempts: 1, maxAttempts: 8 };
  inside.track(inside.run(job));
  await vi.waitFor(() => expect(log.error).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

it("gives up a job that never came back from its last attempt", async () => {
  const ran = vi.fn();
  server.ctx.jobs.register("test.crashes", async () => ran());
  const id = createId("job");
  await server.ctx.db.insert(schema.jobs).values({
    id,
    kind: "test.crashes",
    payload: {},
    state: "running",
    attempts: 3,
    maxAttempts: 3,
    lockedUntil: new Date(Date.now() - 1000),
  });
  await server.ctx.jobs.drain();
  const [after] = await server.ctx.db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
  expect([ran.mock.calls.length, after?.state]).toEqual([0, "failed"]);
});
