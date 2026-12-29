import { gzipSync } from "node:zlib";
import { createId, DEFAULT_WIDGET_CONFIG } from "@helix/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { DOMAIN_EVENT_JOB, write } from "../src/kernel/write.ts";
import {
  describeException,
  normaliseMessage,
  recordExceptions,
  reviewErrorGroup,
} from "../src/services/fingerprint.ts";
import { applyRetention } from "../src/services/workspace-retention.ts";
import { type Client, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const HOUR = 3600_000;

async function setup() {
  const owner = await server.workspace();
  const { workspaceId } = owner;
  const projectId = createId("project");
  await server.ctx.db.insert(schema.projects).values({ id: projectId, workspaceId, key: "HEL", name: "Shop", hue: 1 });
  const id = createId("application");
  const [application] = await server.ctx.db
    .insert(schema.applications)
    .values({
      id,
      workspaceId,
      projectId,
      name: "Shop",
      environment: "production",
      ingestKey: id,
      widget: DEFAULT_WIDGET_CONFIG,
    })
    .returning();
  if (!application) throw new Error("no application");
  const caller = systemCaller(workspaceId);
  /** Records `count` occurrences of one error, `ago` milliseconds in the past. */
  const occur = (count = 1, ago = 0, message = "x is undefined") =>
    write(server.ctx, caller, (w) =>
      recordExceptions(
        w,
        application,
        Array.from({ length: count }, () => ({
          type: "TypeError",
          message,
          stack: `TypeError: ${message}\n    at pay (https://shop.test/app.js:1:2)`,
          at: new Date(Date.now() - ago),
          handled: false,
          environmentInfo: null,
          extra: {},
        })),
      ),
    );
  const groups = () =>
    server.ctx.db.select().from(schema.errorGroups).where(eq(schema.errorGroups.workspaceId, workspaceId));
  const review = async () => {
    const [group] = await groups();
    await write(server.ctx, caller, (w) => reviewErrorGroup(w, group?.id as string));
  };
  return { owner, workspaceId, projectId, application, occur, groups, review };
}
const eventsOf = async (workspaceId: string, name: string) =>
  (
    await server.ctx.db
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.workspaceId, workspaceId), eq(schema.jobs.kind, DOMAIN_EVENT_JOB)))
  ).filter((job) => job.payload.name === name);
const activityOf = (workspaceId: string, verb: string) =>
  server.ctx.db
    .select()
    .from(schema.activity)
    .where(and(eq(schema.activity.workspaceId, workspaceId), eq(schema.activity.verb, verb)));
/** Runs delayed jobs as if their time had come. */
async function settle(workspaceId: string) {
  await server.ctx.db
    .update(schema.jobs)
    .set({ runAt: new Date(Date.now() - 1000) })
    .where(eq(schema.jobs.workspaceId, workspaceId));
  await server.drain();
}

describe("fingerprints", () => {
  const print = (message: string, stack: string | null = null, type = "TypeError") =>
    describeException({ type, message, stack }).fingerprint;

  it("ignores what differs between occurrences", () => {
    expect(normaliseMessage("User 42 can't open 'a.pdf' at https://a.test/x?y=1")).toBe(
      "User <n> can't open <text> at <url>",
    );
    expect(print("Order 1201 not found")).toBe(print("Order 77 not found"));
    expect(print("No row 0b8f3c1e-3f43-4c0e-9f6e-0a1b2c3d4e5f")).toBe(
      print("No row 9c8f3c1e-3f43-4c0e-9f6e-0a1b2c3d4e5f"),
    );
    expect(print("x is undefined")).toBe(print("TypeError: x is undefined"));
    expect(print("x is undefined")).not.toBe(print("y is undefined"));
    expect(print("x is undefined")).not.toBe(print("x is undefined", null, "RangeError"));
  });

  it("follows the application's own frames across releases, lines and browsers", () => {
    const chrome = [
      "TypeError: x is undefined",
      "    at render (https://shop.test/node_modules/react/index.js:9:9)",
      "    at pay (https://shop.test/assets/cart-BX3kd92A.js?v=1:10:20)",
      "    at async submit (https://shop.test/assets/cart-BX3kd92A.js?v=1:30:2)",
    ].join("\n");
    const released = chrome.replaceAll("BX3kd92A", "Zq81LmPw").replace(":10:20", ":11:7");
    const firefox = [
      "pay@https://shop.test/assets/cart-Zq81LmPw.js:11:7",
      "submit@https://shop.test/assets/cart-Zq81LmPw.js:31:2",
    ].join("\n");
    expect(describeException({ type: "TypeError", message: "x is undefined", stack: chrome }).culprit).toBe(
      "pay (/assets/cart.js)",
    );
    expect(print("x is undefined", released)).toBe(print("x is undefined", chrome));
    expect(print("x is undefined", firefox)).toBe(print("x is undefined", chrome));
    expect(print("x is undefined", chrome.replace("at pay", "at refund"))).not.toBe(print("x is undefined", chrome));
  });
});

describe("error groups", () => {
  it("counts parallel batches exactly, announces the error once, and syncs a burst as one change", async () => {
    const { owner, workspaceId, occur, groups } = await setup();
    await Promise.all(Array.from({ length: 8 }, () => occur(5)));
    expect((await groups()).map((group) => group.count)).toEqual([40]);
    expect(await eventsOf(workspaceId, "error_group.created")).toHaveLength(1);

    const seen = async () =>
      (await syncChanges(owner)).filter((change) => change.collection === "errorGroups").map((change) => change.data);
    expect(await seen()).toHaveLength(1);
    await settle(workspaceId);
    const synced = await seen();
    expect(synced).toHaveLength(2);
    expect(synced[1]).toMatchObject({ count: 40 });
    // The next burst is published as well.
    await occur(2);
    await settle(workspaceId);
    expect((await seen()).at(-1)).toMatchObject({ count: 42 });
  });

  it("keeps the latest 100 occurrences and the full count", async () => {
    const { owner, groups, occur } = await setup();
    await occur(50, 2 * HOUR);
    await occur(50, HOUR / 2);
    await occur(50);
    const [group] = await groups();
    const detail = await owner.call("errorGroups.get", { params: { id: group?.id as string } });
    expect(detail.group.count).toBe(150);
    expect(detail.occurrences).toHaveLength(100);
    expect(Date.parse(detail.occurrences.at(-1)?.at as string)).toBeGreaterThan(Date.now() - HOUR);
    expect(detail.daily).toHaveLength(30);
    expect(detail.daily.at(-1)?.day).toBe(new Date().toISOString().slice(0, 10));
    expect(detail.daily.reduce((sum, day) => sum + day.count, 0)).toBe(150);
  });

  it("reports a spike once, and only when it is far above normal", async () => {
    const steady = await setup();
    // Ten an hour is this error's normal rate.
    for (let hour = 1; hour <= 24; hour++) await steady.occur(10, hour * HOUR);
    await steady.occur(12);
    await steady.review();
    expect(await eventsOf(steady.workspaceId, "error_group.spiked")).toHaveLength(0);

    const { workspaceId, occur, review } = await setup();
    await occur(9);
    await review();
    expect(await eventsOf(workspaceId, "error_group.spiked")).toHaveLength(0);
    await occur(3);
    await review();
    await occur(20);
    await review();
    const events = await eventsOf(workspaceId, "error_group.spiked");
    expect(events.map((event) => event.payload.payload)).toMatchObject([{ lastHour: 12, errorGroup: { count: 12 } }]);
  });

  it("becomes an issue with its stack, once, and keeps the issue's count current", async () => {
    const { owner, workspaceId, occur, groups } = await setup();
    await occur(3, 0, "bad ``` fence");
    const [group] = await groups();
    const id = group?.id as string;
    const answers = await Promise.all([
      owner.raw("errorGroups.convert", { params: { id } }),
      owner.raw("errorGroups.convert", { params: { id } }),
    ]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    const issue = answers.find((a) => a.statusCode === 200)?.json();
    expect(issue).toMatchObject({ title: "TypeError: bad ``` fence", type: "bug", occurrenceCount: 3 });
    expect(issue.description).toContain("````text\nTypeError: bad ``` fence\n    at pay (");
    expect((await groups())[0]?.issueId).toBe(issue.id);

    await occur(4, 0, "bad ``` fence");
    await settle(workspaceId);
    const read = async () => owner.call("issues.get", { params: { id: issue.id } });
    expect((await read()).occurrenceCount).toBe(7);
    await owner.call("errorGroups.update", { params: { id }, body: { issueId: null } });
    expect((await read()).occurrenceCount).toBe(0);
  });

  it("tells the assignee when a resolved problem comes back, without reopening it", async () => {
    const { owner, workspaceId, occur, groups, review } = await setup();
    const dev = await server.member(owner, "member");
    await occur(1, HOUR);
    const issue = await owner.call("errorGroups.convert", { params: { id: (await groups())[0]?.id as string } });
    await server.ctx.db
      .update(schema.issues)
      .set({ status: "resolved", resolvedAt: new Date(Date.now() - HOUR / 2), assigneeId: dev.userId })
      .where(eq(schema.issues.id, issue.id));
    await review();
    expect(await activityOf(workspaceId, "error_group.regressed")).toHaveLength(0);
    await occur();
    await review();
    await occur();
    await review();
    expect((await activityOf(workspaceId, "error_group.regressed")).map((a) => a.subjectId)).toEqual([issue.id]);
    const inbox = await server.ctx.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, dev.userId), eq(schema.notifications.kind, "status")));
    expect(inbox).toHaveLength(1);
    expect((await owner.call("issues.get", { params: { id: issue.id } })).status).toBe("resolved");
  });

  it("is out of reach for viewers and other workspaces", async () => {
    const { owner, occur, groups } = await setup();
    const other = await setup();
    const viewer = await server.member(owner, "viewer");
    await occur();
    await other.occur();
    const params = { id: (await groups())[0]?.id as string };
    const theirIssue = await other.owner.call("errorGroups.convert", {
      params: { id: (await other.groups())[0]?.id as string },
    });
    const refused = async (client: Client, status: number) => {
      await expect(client.call("errorGroups.update", { params, body: { ignored: true } })).rejects.toMatchObject({
        status,
      });
      await expect(client.call("errorGroups.convert", { params })).rejects.toMatchObject({ status });
    };
    await refused(viewer, 403);
    await refused(other.owner, 404);
    await expect(other.owner.call("errorGroups.get", { params })).rejects.toMatchObject({ status: 404 });
    await expect(owner.call("errorGroups.update", { params, body: { issueId: theirIssue.id } })).rejects.toMatchObject({
      status: 404,
    });
    expect((await owner.call("errorGroups.update", { params, body: { ignored: true } })).ignoredAt).not.toBeNull();
    expect((await owner.call("errorGroups.update", { params, body: { ignored: false } })).ignoredAt).toBeNull();
  });
});

describe("recordings", () => {
  async function record(of: Awaited<ReturnType<typeof setup>>, expiresAt = new Date(Date.now() + HOUR)) {
    const { workspaceId, projectId, application } = of;
    const { db, storage } = server.ctx;
    const id = createId("recording");
    const feedbackId = createId("feedback");
    const blobKey = `${workspaceId}/recordings/${id}/0.json.gz`;
    await storage.put(blobKey, gzipSync("[]"), "application/gzip");
    await db.insert(schema.recordings).values({
      id,
      workspaceId,
      projectId,
      applicationId: application.id,
      startedAt: new Date(),
      durationMs: 5000,
      chunkCount: 1,
      expiresAt,
    });
    await db
      .insert(schema.recordingChunks)
      .values({ recordingId: id, seq: 0, blobKey, startMs: 0, endMs: 5000, sizeBytes: 9 });
    await db.insert(schema.feedback).values({
      id: feedbackId,
      workspaceId,
      projectId,
      applicationId: application.id,
      source: "widget",
      kind: "bug",
      title: "Empty cart",
      excerpt: "Empty cart",
      body: "Empty cart",
      recordingId: id,
    });
    const captured = { workspaceId, recordingId: id, kind: "console", level: "info", message: "m" };
    await db.insert(schema.diagnostics).values([
      { ...captured, id: createId("diagnostic"), feedbackId, offsetMs: 20, at: new Date(2000) },
      { ...captured, id: createId("diagnostic"), offsetMs: 10, at: new Date(1000) },
    ]);
    return { id, feedbackId, blobKey };
  }

  it("returns chunks, diagnostics in order and reports, to its own workspace only", async () => {
    const mine = await setup();
    const other = await setup();
    const { id, feedbackId } = await record(mine);
    const detail = await mine.owner.call("recordings.get", { params: { id } });
    expect(detail.chunks).toEqual([{ seq: 0, startMs: 0, endMs: 5000, url: `/api/v1/recordings/${id}/chunks/0` }]);
    expect(detail.diagnostics.map((d) => d.offsetMs)).toEqual([10, 20]);
    expect(detail.feedbackIds).toEqual([feedbackId]);
    await expect(other.owner.call("recordings.get", { params: { id } })).rejects.toMatchObject({ status: 404 });
    await expect(other.owner.call("recordings.delete", { params: { id } })).rejects.toMatchObject({ status: 404 });
  });

  it("deletes the stored bytes and keeps the report", async () => {
    const mine = await setup();
    const { id, feedbackId, blobKey } = await record(mine);
    await mine.owner.call("recordings.delete", { params: { id } });
    await server.drain();
    expect(await server.ctx.storage.get(blobKey)).toBeNull();
    expect(await mine.owner.call("feedback.get", { params: { id: feedbackId } })).toMatchObject({ recordingId: null });
    const { diagnostics } = await mine.owner.call("feedback.context", { params: { id: feedbackId } });
    expect(diagnostics.map((d) => d.offsetMs)).toEqual([null]);
    const audit = await server.ctx.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.workspaceId, mine.workspaceId));
    expect(audit.map((entry) => entry.action)).toEqual(["recording.deleted"]);
  });

  it("hides expired recordings at once, and removes them and old diagnostics on schedule", async () => {
    const mine = await setup();
    const expired = await record(mine, new Date(Date.now() - 1000));
    const current = await record(mine);
    await expect(mine.owner.call("recordings.get", { params: { id: expired.id } })).rejects.toMatchObject({
      status: 404,
    });
    const day = 24 * HOUR;
    const [old, recent] = [createId("diagnostic"), createId("diagnostic")];
    const [workspace] = await server.ctx.db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, mine.workspaceId));
    const diagnosticsDays = workspace?.settings.retention.diagnosticsDays as number;
    const row = { workspaceId: mine.workspaceId, kind: "console", level: "info", message: "m" };
    await server.ctx.db.insert(schema.diagnostics).values([
      { ...row, id: old, at: new Date(Date.now() - (diagnosticsDays + 1) * day) },
      { ...row, id: recent, at: new Date(Date.now() - (diagnosticsDays - 1) * day) },
    ]);
    await applyRetention(server.ctx);
    await server.drain();
    const kept = await server.ctx.db
      .select({ id: schema.recordings.id })
      .from(schema.recordings)
      .where(eq(schema.recordings.workspaceId, mine.workspaceId));
    expect(kept.map((r) => r.id)).toEqual([current.id]);
    expect(await server.ctx.storage.get(expired.blobKey)).toBeNull();
    const left = await server.ctx.db
      .select({ id: schema.diagnostics.id })
      .from(schema.diagnostics)
      .where(inArray(schema.diagnostics.id, [old, recent]));
    expect(left.map((d) => d.id)).toEqual([recent]);
  });
});
