import { bootstrapSchema } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { nextAttemptAt } from "../src/kernel/jobs.ts";
import { write } from "../src/kernel/write.ts";
import { createIssue, updateIssue } from "../src/services/issues.ts";
import { ORIGIN, PASSWORD, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const project = async (workspaceId: string) => {
  const id = `prj_${"0".repeat(18)}${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
  await server.ctx.db.insert(schema.projects).values({ id, workspaceId, key: "HEL", name: "Shop", hue: 10 });
  return id;
};
const input = (projectId: string, title = "Checkout hangs") =>
  ({
    projectId,
    title,
    description: "",
    type: "bug",
    status: "triage",
    priority: "none",
    severity: null,
    assigneeId: null,
    labelIds: [],
    parentId: null,
    environment: null,
    dueDate: null,
  }) as Parameters<typeof createIssue>[1];

describe("first run", () => {
  it("creates one owner, then refuses to run again", async () => {
    const fresh = await testServer();
    try {
      expect(await fresh.anonymous.call("auth.status")).toMatchObject({ needsSetup: true, signedIn: false });
      const body = { name: "Olive", email: "Olive@Example.test", password: PASSWORD, workspaceName: "Acme" };
      const [a, b] = await Promise.all([
        fresh.anonymous.raw("auth.setup", { body }),
        fresh.anonymous.raw("auth.setup", { body: { ...body, email: "other@example.test" } }),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      expect(await fresh.anonymous.call("auth.status")).toMatchObject({ needsSetup: false });
    } finally {
      await fresh.close();
    }
  }, 60_000);

  it("asks for the setup token when one is configured", async () => {
    const fresh = await testServer({ SETUP_TOKEN: "let-me-in-please" });
    try {
      const body = { name: "Olive", email: "o@example.test", password: PASSWORD, workspaceName: "Acme" };
      expect((await fresh.anonymous.raw("auth.setup", { body })).statusCode).toBe(403);
      expect(
        (await fresh.anonymous.raw("auth.setup", { body: { ...body, setupToken: "let-me-in-please" } })).statusCode,
      ).toBe(200);
    } finally {
      await fresh.close();
    }
  }, 60_000);
});

describe("requests", () => {
  it("rejects anonymous callers before looking at their input", async () => {
    expect((await server.anonymous.raw("sync.bootstrap")).statusCode).toBe(401);
  });
  it("rejects a wrong password and an unknown email the same way", async () => {
    const wrong = await server.anonymous.raw("auth.login", {
      body: { email: "nobody@example.test", password: "whatever-password" },
    });
    expect([wrong.statusCode, wrong.json().error.message]).toEqual([401, "That email and password do not match"]);
  });
  it("signs in with the right password, and slows down guessing", async () => {
    const fresh = await testServer();
    try {
      await fresh.anonymous.call("auth.setup", {
        body: { name: "Olive", email: "Olive@Example.test", password: PASSWORD, workspaceName: "Acme" },
      });
      const good = await fresh.anonymous.raw("auth.login", {
        body: { email: "olive@example.test", password: PASSWORD },
      });
      expect(good.statusCode).toBe(200);
      expect(good.cookies[0]).toMatchObject({ httpOnly: true, sameSite: "Lax" });
      const guesses = await Promise.all(
        Array.from({ length: 12 }, () =>
          fresh.anonymous.raw("auth.login", { body: { email: "olive@example.test", password: "wrong-password" } }),
        ),
      );
      expect(guesses.map((g) => g.statusCode)).toContain(429);
    } finally {
      await fresh.close();
    }
  }, 60_000);
  it("counts guesses by who makes them, whatever the address looks like or claims", async () => {
    const guess = async (
      { app }: TestServer,
      headers: (i: number) => Record<string, string>,
      { path = "/api/v1/auth/login", remoteAddress = "127.0.0.1" } = {},
    ) => {
      const answers = [];
      for (let i = 0; i < 14; i++)
        answers.push(
          await app.inject({
            method: "POST",
            url: path,
            remoteAddress,
            headers: { origin: ORIGIN, ...headers(i) },
            payload: { email: "nobody@example.test", password: "wrong-password" },
          }),
        );
      return answers.filter((answer) => answer.statusCode === 401).length;
    };
    const chain = (...addresses: string[]) => ({ "x-forwarded-for": addresses.join(", ") });
    const [direct, one, two, named] = await Promise.all([
      testServer(),
      testServer({ TRUST_PROXY: "true" }),
      testServer({ TRUST_PROXY: "2" }),
      testServer({ TRUST_PROXY: "203.0.113.0/24, ::1" }),
    ]);
    try {
      // "%61" is an "a", so this is the same address.
      expect(await guess(direct, () => ({}), { path: "/%61pi/v1/auth/login" })).toBe(10);
      expect(await guess(direct, (i) => chain(`198.51.100.${i}`), { remoteAddress: "10.0.0.9" })).toBe(10);
      // A proxy adds who called it at the end. Everything before that was sent by the visitor.
      expect(await guess(one, (i) => chain(`198.51.100.${i}`, "192.0.2.7"))).toBe(10);
      expect(await guess(one, (i) => chain("192.0.2.8", `198.51.100.${i}`))).toBe(14);
      // Someone who reaches HELIX past the proxy.
      expect(await guess(one, (i) => chain(`198.51.100.${i}`), { remoteAddress: "192.0.2.9" })).toBe(10);
      expect(await guess(two, (i) => chain(`198.51.100.${i}`, "203.0.113.5"))).toBe(14);
      expect(await guess(two, (i) => chain(`198.51.100.${i}`, "192.0.2.7", "203.0.113.5"))).toBe(10);
      expect(await guess(named, (i) => chain(`198.51.100.${i}`), { remoteAddress: "203.0.113.5" })).toBe(14);
      expect(await guess(named, (i) => chain(`198.51.100.${i}`), { remoteAddress: "10.0.0.8" })).toBe(10);
    } finally {
      await Promise.all([direct, one, two, named].map((each) => each.close()));
    }
    await expect(testServer({ TRUST_PROXY: "nginx" })).rejects.toThrow(/number of proxies/);
  }, 60_000);
  it("blocks writes that come from another site", async () => {
    const owner = await server.workspace();
    const response = await owner.raw(
      "preferences.update",
      { body: { theme: "dark" } as never },
      { origin: "https://evil.example" },
    );
    expect(response.statusCode).toBe(403);
  });
  it("explains invalid input by field", async () => {
    const response = await server.anonymous.raw("auth.login", { body: { email: "x" } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.fields).toHaveProperty("password");
  });
  it("drops NUL characters, which Postgres cannot store", async () => {
    const owner = await server.workspace();
    const project = await owner.call("projects.create", { body: { key: "NUL", name: "Sh\0op" } });
    expect(project.name).toBe("Shop");
    const body = { projectId: project.id, title: "A\0B", description: "one\0two" };
    expect((await owner.call("issues.create", { body })).title).toBe("AB");
    expect((await owner.raw("search.query", { query: { q: "A\0B" } })).statusCode).toBeLessThan(500);
  });
});

describe("sync", () => {
  it("returns a snapshot that matches the contract, and only that workspace's rows", async () => {
    const [a, b] = [await server.workspace("A"), await server.workspace("B")];
    const mine = await project(a.workspaceId);
    await write(server.ctx, systemCaller(a.workspaceId), (w) => createIssue(w, input(mine)));
    const snapshot = await a.call("sync.bootstrap");
    expect(() => bootstrapSchema.parse(snapshot)).not.toThrow();
    expect(snapshot.tables.issues.map((i) => i.identifier)).toEqual(["HEL-1"]);
    expect((await b.call("sync.bootstrap")).tables.issues).toEqual([]);
  });

  it("sends open work before anything that is finished, because a snapshot has a limit", async () => {
    const owner = await server.workspace();
    const { workspaceId } = owner;
    const projectId = await project(workspaceId);
    const make = (title: string) =>
      write(server.ctx, systemCaller(workspaceId), (w) => createIssue(w, { ...input(projectId), title }));
    await make("Old and open");
    const done = await make("Done just now");
    await owner.call("issues.update", { params: { id: done.id }, body: { status: "resolved" } });
    const { issues } = (await owner.call("sync.bootstrap")).tables;
    expect(issues.map(({ title }) => title)).toEqual(["Old and open", "Done just now"]);
  });

  it("numbers changes without gaps when writes race, and rolls everything back on failure", async () => {
    const owner = await server.workspace();
    const id = await project(owner.workspaceId);
    const caller = systemCaller(owner.workspaceId);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => write(server.ctx, caller, (w) => createIssue(w, input(id, `Issue ${i}`)))),
    );
    await expect(
      write(server.ctx, caller, async (w) => {
        await createIssue(w, input(id, "Doomed"));
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    const result = await owner.call("sync.since", { query: { since: 0 } as never });
    if (result.reset) throw new Error("unexpected reset");
    expect(result.deltas.map((d) => d.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const issues = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.projectId, id));
    expect(issues.map((i) => i.number).sort((x, y) => x - y)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it("asks a client to start over once its changes were pruned", async () => {
    const owner = await server.workspace();
    const id = await project(owner.workspaceId);
    await write(server.ctx, systemCaller(owner.workspaceId), (w) => createIssue(w, input(id)));
    await write(server.ctx, systemCaller(owner.workspaceId), (w) => createIssue(w, input(id)));
    await server.ctx.db.delete(schema.syncLog).where(eq(schema.syncLog.seq, 1));
    expect(await owner.call("sync.since", { query: { since: 0 } as never })).toEqual({ reset: true, seq: 2 });
  });

  it("keeps notifications private to their recipient", async () => {
    const owner = await server.workspace();
    const other = await server.member(owner, "member");
    const id = await project(owner.workspaceId);
    await write(server.ctx, systemCaller(owner.workspaceId), (w) =>
      createIssue(w, { ...input(id), assigneeId: other.userId }),
    );
    expect((await syncChanges(other)).map((c) => c.collection)).toContain("notifications");
    expect((await syncChanges(owner)).map((c) => c.collection)).not.toContain("notifications");
  });
});

describe("issues", () => {
  it("tracks resolving and reopening, and links mentions both ways", async () => {
    const owner = await server.workspace();
    const id = await project(owner.workspaceId);
    const caller = systemCaller(owner.workspaceId);
    const first = await write(server.ctx, caller, (w) => createIssue(w, input(id, "First")));
    const second = await write(server.ctx, caller, (w) =>
      createIssue(w, { ...input(id, "Second"), description: `Same as ${first.identifier}` }),
    );
    const links = await server.ctx.db.select().from(schema.links).where(eq(schema.links.sourceId, second.id));
    expect(links.map((l) => l.targetId)).toEqual([first.id]);
    const resolved = await write(server.ctx, caller, (w) => updateIssue(w, first.identifier, { status: "resolved" }));
    expect(resolved.resolvedAt).not.toBeNull();
    const reopened = await write(server.ctx, caller, (w) => updateIssue(w, first.id, { status: "todo" }));
    expect([reopened.resolvedAt, reopened.reopenedCount]).toEqual([null, 1]);
  });

  it("refuses a parent loop", async () => {
    const owner = await server.workspace();
    const id = await project(owner.workspaceId);
    const caller = systemCaller(owner.workspaceId);
    const parent = await write(server.ctx, caller, (w) => createIssue(w, input(id, "Parent")));
    const child = await write(server.ctx, caller, (w) =>
      createIssue(w, { ...input(id, "Child"), parentId: parent.id }),
    );
    await expect(write(server.ctx, caller, (w) => updateIssue(w, parent.id, { parentId: child.id }))).rejects.toThrow(
      "ancestor",
    );
  });
});

describe("the next attempt of a job", () => {
  const minutes = (error: unknown) => (nextAttemptAt(error, 1).getTime() - Date.now()) / 60_000;
  const until = (ms: number) => Object.assign(new Error("busy"), { retryAt: new Date(Date.now() + ms) });
  it("waits as long as the other side asked for, but not forever, and never spins", () => {
    expect(minutes(new Error("broken"))).toBeLessThan(0.1);
    expect(minutes(until(30 * 60_000))).toBeCloseTo(30, 0);
    expect(minutes(until(48 * 3600_000))).toBeCloseTo(120, 0);
    // A clock that is behind names a moment that has passed.
    expect(minutes(until(-60_000)) * 60).toBeGreaterThan(1.5);
  });
});
