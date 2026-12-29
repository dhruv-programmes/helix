import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createId, DEFAULT_WORKSPACE_SETTINGS } from "@helix/contracts";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle, MIGRATIONS_FOLDER, schema } from "../src/index.ts";

let handle: DatabaseHandle;
beforeAll(async () => {
  handle = await createDatabase(process.env.TEST_DATABASE_URL ?? "memory:");
  await handle.migrate(MIGRATIONS_FOLDER);
}, 60_000);
afterAll(() => handle.close());

const workspace = async () => {
  const id = createId("workspace");
  await handle.db
    .insert(schema.workspaces)
    .values({ id, slug: id, name: "Test", settings: DEFAULT_WORKSPACE_SETTINGS });
  return id;
};
const project = async (workspaceId: string) => {
  const id = createId("project");
  await handle.db
    .insert(schema.projects)
    .values({ id, workspaceId, key: `K${id.slice(-4).toUpperCase()}`, name: "P", hue: 1 });
  return id;
};
const issue = (workspaceId: string, projectId: string) => ({
  id: createId("issue"),
  workspaceId,
  projectId,
  number: 1,
  identifier: "HEL-1",
  title: "Checkout button is unresponsive",
  type: "bug",
  status: "triage",
  priority: "none",
  reporter: { type: "system" as const, id: null, name: "test" },
});

it("newest-first lists can read their index in order", async () => {
  const indexes = await handle.rows<{ name: string; definition: string }>(
    sql`select indexname as name, indexdef as definition from pg_indexes where schemaname = 'public'`,
  );
  const descending = indexes.filter(({ definition }) => definition.includes(" DESC"));
  expect(descending.length).toBeGreaterThan(10);
  // Postgres sorts by hand for `order by … desc` when the index says where nulls go. See `newest` in schema.ts.
  expect(descending.filter(({ definition }) => definition.includes("NULLS LAST"))).toEqual([]);
});

describe("the embedded database", () => {
  it("is used by one process at a time", async () => {
    const folder = join(await mkdtemp(join(tmpdir(), "helix-db-")), "db");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      await writeFile(`${folder}.lock`, String(child.pid));
      await expect(createDatabase(`embedded:${folder}`)).rejects.toThrow("Another HELIX process");
    } finally {
      const gone = once(child, "exit");
      child.kill();
      await gone;
    }
    const first = await createDatabase(`embedded:${folder}`);
    await first.close();
    expect(existsSync(`${folder}.lock`)).toBe(false);
    await rm(dirname(folder), { recursive: true, force: true });
  }, 60_000);

  // In two containers on one volume HELIX has the same process number, and neither can look the other one up.
  it("is not opened while another container keeps its lock fresh, and is once that has stopped", async () => {
    const folder = join(await mkdtemp(join(tmpdir(), "helix-db-")), "db");
    const lock = `${folder}.lock`;
    const beat = () => writeFile(lock, `${process.pid} other-container ${Date.now()}`);
    await beat();
    const other = setInterval(beat, 500);
    await expect(createDatabase(`embedded:${folder}`)).rejects.toThrow("Another HELIX (on other-container)");
    clearInterval(other);
    const second = await createDatabase(`embedded:${folder}`);
    const first = await readFile(lock, "utf8");
    await expect.poll(() => readFile(lock, "utf8"), { timeout: 10_000 }).not.toBe(first);
    await second.close();
    expect(existsSync(lock)).toBe(false);
    await rm(dirname(folder), { recursive: true, force: true });
  }, 60_000);
});

describe("a Postgres server", () => {
  it("is listened to again after the connection broke, and says so", async () => {
    const { url, sockets, notify, close } = await fakePostgres();
    const remote = await createDatabase(url);
    try {
      const received: string[] = [];
      let begun = 0;
      await remote.listen(
        "helix_test",
        (payload) => received.push(payload),
        () => begun++,
      );
      expect(begun).toBe(1);
      notify("helix_test", "before");
      await expect.poll(() => received).toEqual(["before"]);
      for (const socket of sockets) socket.destroy();
      await expect.poll(() => begun, { timeout: 10_000 }).toBe(2);
      notify("helix_test", "after");
      await expect.poll(() => received).toEqual(["before", "after"]);
    } finally {
      await remote.close();
      close();
    }
  }, 30_000);
});

/** Just enough of the Postgres protocol to accept a LISTEN and to send notifications. */
async function fakePostgres() {
  const message = (type: string, ...parts: (string | number)[]) => {
    const body = Buffer.concat(
      parts.map((part) => {
        if (typeof part === "string") return Buffer.from(part);
        const number = Buffer.alloc(4);
        number.writeInt32BE(part);
        return number;
      }),
    );
    const head = Buffer.alloc(5);
    head.write(type);
    head.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([head, body]);
  };
  const ready = message("Z", "I");
  const ANSWERS: Record<string, Buffer[]> = {
    P: [message("1")],
    D: [message("t", "\0\0"), message("n")],
    B: [message("2")],
    E: [message("C", "LISTEN\0")],
    S: [ready],
    Q: [message("C", "LISTEN\0"), ready],
  };
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let pending = Buffer.alloc(0);
    let started = false;
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        // The very first message has no type.
        const start = started ? 1 : 0;
        if (pending.length < start + 4) return;
        const end = start + pending.readInt32BE(start);
        if (pending.length < end) return;
        const type = pending.toString("latin1", 0, start);
        pending = pending.subarray(end);
        if (started) for (const answer of ANSWERS[type] ?? []) socket.write(answer);
        else socket.write(Buffer.concat([message("R", 0), ready]));
        started = true;
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `postgres://helix:helix@127.0.0.1:${(server.address() as AddressInfo).port}/helix`,
    sockets,
    notify: (channel: string, payload: string) => {
      for (const socket of sockets) socket.write(message("A", 1, `${channel}\0${payload}\0`));
    },
    close: () => server.close(),
  };
}

describe("schema", () => {
  it("refuses a row that points at another workspace's project", async () => {
    const [mine, theirs] = [await workspace(), await workspace()];
    const theirProject = await project(theirs);
    await expect(handle.db.insert(schema.issues).values(issue(mine, theirProject))).rejects.toThrow();
    await expect(handle.db.insert(schema.issues).values(issue(theirs, theirProject))).resolves.toBeDefined();
  });

  it("ranks titles above bodies and tolerates typos through trigrams", async () => {
    const workspaceId = await workspace();
    await handle.db.insert(schema.searchDocuments).values([
      { workspaceId, type: "issue", id: "a", title: "Payment timeout on checkout", body: "" },
      { workspaceId, type: "issue", id: "b", title: "Other", body: "The payment page is slow" },
    ]);
    const ranked = await handle.rows<{ id: string }>(
      sql`select id from search_documents where workspace_id = ${workspaceId} and tsv @@ websearch_to_tsquery('english', 'payment') order by ts_rank(tsv, websearch_to_tsquery('english', 'payment')) desc`,
    );
    expect(ranked.map((r) => r.id)).toEqual(["a", "b"]);
    const typo = await handle.rows<{ id: string }>(
      sql`select id from search_documents where workspace_id = ${workspaceId} and word_similarity('chekout', title) > 0.4`,
    );
    expect(typo.map((r) => r.id)).toEqual(["a"]);
  });

  it("delivers notifications", async () => {
    const received: string[] = [];
    const stop = await handle.listen("helix_test", (payload) => received.push(payload));
    await handle.db.execute(sql`select pg_notify('helix_test', 'hello')`);
    await expect.poll(() => received).toEqual(["hello"]);
    await stop();
  });
});
