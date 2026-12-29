import {
  type Actor,
  type Analytics,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  DEFAULT_WIDGET_CONFIG,
} from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { write } from "../src/kernel/write.ts";
import { recordExceptions } from "../src/services/fingerprint.ts";
import { loadMetrics, projectHealth } from "../src/services/metrics.ts";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const NOW = new Date("2026-03-15T12:00:00.000Z");
/** The 7-day period: 9 March 00:00 to NOW. The one before it has the same length: 2 March 12:00 to 9 March 00:00. */
const FROM = "2026-03-09T00:00:00.000Z";
const actor: Actor = { type: "system", id: null, name: "Test" };
const day = (n: number, time = "10:00:00.000") => `2026-03-${String(n).padStart(2, "0")}T${time}Z`;

/** Inserts rows the way the services leave them: an issue's columns always match its last transition. */
async function builder(client: Client) {
  const { db } = server.ctx;
  const { workspaceId } = client;
  let count = 0;
  const project = async (key: string) => {
    const id = createId("project");
    await db.insert(schema.projects).values({ id, workspaceId, key, name: key, hue: 1 });
    const repositoryId = createId("repository");
    await db.insert(schema.repositories).values({
      id: repositoryId,
      workspaceId,
      projectId: id,
      provider: "local",
      name: key,
      location: "/srv/x",
      defaultBranch: "main",
      config: DEFAULT_REPOSITORY_CONFIG,
    });
    return { id, repositoryId, key };
  };
  type Project = Awaited<ReturnType<typeof project>>;
  const issue = async (of: Project, moves: [string, string][], severity: string | null = null) => {
    const id = createId("issue");
    const [created, last] = [moves[0], moves.at(-1)];
    if (!created || !last) throw new Error("An issue needs a creation");
    const number = ++count;
    await db.insert(schema.issues).values({
      id,
      workspaceId,
      projectId: of.id,
      number,
      identifier: `${of.key}-${number}`,
      title: `Issue ${number}`,
      type: "bug",
      status: last[0],
      priority: "none",
      severity,
      reporter: actor,
      createdAt: new Date(created[1]),
      resolvedAt: ["resolved", "closed"].includes(last[0]) ? new Date(last[1]) : null,
    });
    await db.insert(schema.issueTransitions).values(
      moves.map(([toStatus, at], i) => ({
        workspaceId,
        issueId: id,
        projectId: of.id,
        fromStatus: moves[i - 1]?.[0] ?? null,
        toStatus,
        at: new Date(at),
      })),
    );
    return id;
  };
  const agent = async (name: string) => {
    const id = createId("agent");
    await db.insert(schema.agents).values({
      id,
      workspaceId,
      name,
      kind: "claude_code",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
    });
    return id;
  };
  type Run = Partial<typeof schema.executions.$inferInsert> & { created: string; costUsd?: number | null };
  const run = async (of: Project, issueId: string, agentId: string, { created, costUsd = null, ...rest }: Run) => {
    const id = createId("execution");
    await db.insert(schema.executions).values({
      id,
      workspaceId,
      number: ++count,
      issueId,
      projectId: of.id,
      repositoryId: of.repositoryId,
      agentId,
      environment: "local",
      state: "completed",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      baseBranch: "main",
      usage: { inputTokens: null, outputTokens: null, costUsd, turns: null, toolCalls: 0 },
      createdBy: actor,
      createdAt: new Date(created),
      ...rest,
    });
    return id;
  };
  const verification = (executionId: string, issueId: string, level: string, status: string, at: string) =>
    db.insert(schema.verifications).values({
      id: createId("verification"),
      workspaceId,
      executionId,
      issueId,
      level,
      status,
      source: level === "agent_report" ? "agent" : "runner",
      actor,
      createdAt: new Date(at),
      finishedAt: new Date(at),
    });
  return { project, issue, agent, run, verification };
}

const metric = (result: Analytics, id: Analytics["metrics"][number]["id"]) => {
  const found = result.metrics.find((m) => m.id === id);
  if (!found) throw new Error(`No metric ${id}`);
  return found;
};

describe("analytics", () => {
  it("reports nothing as null and counts as zero in an empty workspace", async () => {
    const owner = await server.workspace();
    const result = await owner.call("analytics.get", { query: { range: "30d" } });
    expect([result.labels.length, result.issueFlow.length, result.range.bucket]).toEqual([30, 30, "day"]);
    expect(metric(result, "opened")).toMatchObject({ value: 0, previous: null, sample: 0 });
    for (const id of ["median_resolution_hours", "execution_success_rate", "verification_failure_rate"] as const) {
      expect(metric(result, id)).toMatchObject({ value: null, previous: null, sample: 0 });
      expect(new Set(metric(result, id).series)).toEqual(new Set([null]));
    }
    expect([result.agents, result.recurring, result.failureReasons, result.projects]).toEqual([[], [], [], []]);
    const year = await owner.call("analytics.get", { query: { range: "365d" } });
    expect([year.labels.length, year.range.bucket]).toEqual([52, "week"]);
  });

  it("computes issue flow, resolutions and reopening from transitions", async () => {
    const owner = await server.workspace();
    const make = await builder(owner);
    const shop = await make.project("SHOP");
    // Belongs to the previous period by one millisecond.
    await make.issue(shop, [["triage", "2026-03-08T23:59:59.999Z"]], "critical");
    // Exactly at the start: the first bucket of this period.
    await make.issue(shop, [["triage", FROM]], "minor");
    // 48 hours, resolved on the 11th.
    await make.issue(
      shop,
      [
        ["triage", day(9)],
        ["in_progress", day(10)],
        ["resolved", day(11)],
      ],
      "major",
    );
    // Resolved, reopened and resolved again: counts once, on the 14th, measured from creation (96 h).
    await make.issue(
      shop,
      [
        ["triage", day(10)],
        ["resolved", day(11)],
        ["todo", day(12)],
        ["resolved", day(14)],
      ],
      "major",
    );
    // Resolved and reopened within the period: not a resolution.
    await make.issue(shop, [
      ["triage", day(4)],
      ["resolved", day(12)],
      ["todo", day(13)],
    ]);
    // Closed without a resolution.
    await make.issue(shop, [
      ["triage", day(5)],
      ["closed", day(12)],
    ]);
    // Resolved in the previous period (24 h), reopened in this one. Both are true of their own period.
    await make.issue(shop, [
      ["triage", day(4)],
      ["resolved", day(5)],
      ["triage", day(15, "11:59:59.999")],
    ]);
    // After NOW: must not affect earlier counts.
    await make.issue(shop, [["triage", day(15, "12:00:00.000")]]);

    const result = await loadMetrics(server.ctx, owner.workspaceId, { range: "7d", now: NOW });
    expect(result.range).toEqual({ from: FROM, to: NOW.toISOString(), bucket: "day" });
    expect(result.labels).toEqual([9, 10, 11, 12, 13, 14, 15].map((n) => day(n).slice(0, 10)));
    expect(result.issueFlow).toEqual([
      { opened: 2, resolved: 0, open: 5 },
      { opened: 1, resolved: 0, open: 6 },
      { opened: 0, resolved: 1, open: 4 },
      { opened: 0, resolved: 0, open: 3 },
      { opened: 0, resolved: 0, open: 4 },
      { opened: 0, resolved: 1, open: 3 },
      { opened: 0, resolved: 0, open: 4 },
    ]);
    expect(metric(result, "opened")).toMatchObject({ value: 3, previous: 4, sample: 3 });
    expect(metric(result, "resolved")).toMatchObject({ value: 2, previous: 1 });
    expect(metric(result, "reopened")).toMatchObject({ value: 3, previous: 0, series: [0, 0, 0, 1, 1, 0, 1] });
    expect(metric(result, "median_resolution_hours")).toMatchObject({
      value: 72,
      previous: 24,
      sample: 2,
      series: [null, null, 48, null, null, 96, null],
    });
    expect(result.severity).toEqual([
      { severity: "critical", open: 1, resolved: 0 },
      { severity: "major", open: 0, resolved: 2 },
      { severity: "minor", open: 1, resolved: 0 },
      { severity: "trivial", open: 0, resolved: 0 },
      { severity: null, open: 3, resolved: 0 },
    ]);
    expect(result.projects).toMatchObject([
      { projectId: shop.id, open: 5, critical: 1, opened: 3, resolved: 2, reopened: 3, health: "poor" },
    ]);
    expect(result.projects[0]?.reasons).toEqual([
      "1 critical issue is open",
      "3 issues were reopened, against 2 resolved",
    ]);
  });

  it("counts success from verification or approval, never from what the agent said", async () => {
    const owner = await server.workspace();
    const make = await builder(owner);
    const shop = await make.project("SHOP");
    const issueId = await make.issue(shop, [["todo", day(1)]]);
    const [a, b] = [await make.agent("A"), await make.agent("B")];
    const claimed = { agent_report: "passed" };
    const minutes = (n: number, from = 9) => new Date(new Date(day(from)).getTime() + n * 60_000);

    // Approved after two days in review; the agent itself needed ten minutes.
    const approved = await make.run(shop, issueId, a, {
      created: day(9),
      review: "approved",
      evidence: { ...claimed, automated_tests: "passed" },
      startedAt: minutes(0),
      finishedAt: new Date(day(11)),
      costUsd: 1.5,
      additions: 10,
      deletions: 4,
    });
    await make.verification(approved, issueId, "agent_report", "passed", minutes(10).toISOString());
    await make.verification(approved, issueId, "automated_tests", "passed", day(9));
    // Claimed success, but the checks failed.
    const claimedOnly = await make.run(shop, issueId, a, {
      created: day(9),
      state: "ready",
      evidence: { ...claimed, automated_tests: "failed", independent: "failed" },
      startedAt: minutes(0),
      finishedAt: minutes(30),
      costUsd: 0.5,
    });
    await make.verification(claimedOnly, issueId, "automated_tests", "failed", day(9));
    await make.verification(claimedOnly, issueId, "independent", "failed", day(10));
    // Independently verified, not reviewed yet.
    await make.run(shop, issueId, b, {
      created: day(10),
      state: "ready",
      evidence: { ...claimed, independent: "passed" },
    });
    // Only the agent's word: neither a success nor a failure.
    await make.run(shop, issueId, b, { created: day(10), state: "ready", evidence: claimed });
    // Checks passed, but a person said no.
    await make.run(shop, issueId, b, { created: day(11), review: "rejected", evidence: { independent: "passed" } });
    await make.run(shop, issueId, b, { created: day(11), state: "failed", failureReason: "timeout" });
    await make.run(shop, issueId, b, { created: day(11), state: "canceled" });
    await make.run(shop, issueId, b, { created: day(12), state: "queued" });

    const result = await loadMetrics(server.ctx, owner.workspaceId, { range: "7d", now: NOW });
    expect(metric(result, "executions")).toMatchObject({ value: 8, previous: null });
    // Judged: approved, failed checks, verified, rejected, failed. Succeeded: approved and verified.
    expect(metric(result, "execution_success_rate")).toMatchObject({
      value: 2 / 5,
      previous: null,
      sample: 5,
      series: [1 / 2, 1, 0, null, null, null, null],
    });
    expect(metric(result, "verification_failure_rate")).toMatchObject({ value: 2 / 3, sample: 3 });
    expect(result.executions.slice(0, 4)).toEqual([
      { approved: 1, rejected: 0, failed: 0, canceled: 0, waiting: 1 },
      { approved: 0, rejected: 0, failed: 0, canceled: 0, waiting: 2 },
      { approved: 0, rejected: 1, failed: 1, canceled: 1, waiting: 0 },
      { approved: 0, rejected: 0, failed: 0, canceled: 0, waiting: 1 },
    ]);
    expect(result.failureReasons).toEqual([{ reason: "timeout", count: 1 }]);
    expect(result.agents).toEqual([
      expect.objectContaining({
        agentId: b,
        runs: 6,
        failed: 1,
        unverifiedClaims: 0,
        medianMinutes: null,
        costUsd: null,
      }),
      {
        agentId: a,
        runs: 2,
        approved: 1,
        failed: 0,
        unverifiedClaims: 1,
        medianMinutes: 20,
        costUsd: 2,
        additions: 10,
        deletions: 4,
      },
    ]);
  });

  it("still counts a check that passed before the change moved on", async () => {
    const owner = await server.workspace();
    const make = await builder(owner);
    const shop = await make.project("SHOP");
    const issueId = await make.issue(shop, [["todo", day(1)]]);
    const agent = await make.agent("A");
    const moved = await make.run(shop, issueId, agent, {
      created: day(9),
      state: "ready",
      evidence: { independent: "stale" },
    });
    await make.verification(moved, issueId, "independent", "stale", day(9));
    const failed = await make.run(shop, issueId, agent, {
      created: day(10),
      state: "ready",
      evidence: { independent: "failed" },
    });
    await make.verification(failed, issueId, "independent", "failed", day(10));
    const result = await loadMetrics(server.ctx, owner.workspaceId, { range: "7d", now: NOW });
    expect(metric(result, "execution_success_rate")).toMatchObject({ value: 1 / 2, sample: 2 });
    expect(metric(result, "verification_failure_rate")).toMatchObject({ value: 1 / 2, sample: 2 });
  });

  it("counts merges, feedback and error occurrences inside the period only", async () => {
    const owner = await server.workspace();
    const { db } = server.ctx;
    const { workspaceId } = owner;
    const make = await builder(owner);
    const shop = await make.project("SHOP");
    const feedback = (at: string) => ({
      id: createId("feedback"),
      workspaceId,
      projectId: shop.id,
      source: "email",
      kind: "bug",
      title: "x",
      excerpt: "x",
      body: "x",
      createdAt: new Date(at),
    });
    await db.insert(schema.feedback).values([feedback(day(8)), feedback(day(9)), feedback(day(15))]);
    const pull = (number: number, mergedAt: string | null) => ({
      id: createId("pullRequest"),
      workspaceId,
      projectId: shop.id,
      repositoryId: shop.repositoryId,
      provider: "local" as const,
      number,
      title: "x",
      state: mergedAt ? "merged" : "open",
      author: actor,
      headBranch: "a",
      baseBranch: "main",
      createdAt: new Date(day(9)),
      mergedAt: mergedAt ? new Date(mergedAt) : null,
    });
    await db.insert(schema.pullRequests).values([pull(1, day(10)), pull(2, null)]);
    const [application] = await db
      .insert(schema.applications)
      .values({
        id: createId("application"),
        workspaceId,
        projectId: shop.id,
        name: "Web",
        environment: "production",
        ingestKey: createId("application"),
        widget: DEFAULT_WIDGET_CONFIG,
      })
      .returning();
    if (!application) throw new Error("No application");
    /** Through the service, because analytics depends on how it stores counts. */
    const group = async (type: string, occurrences: string[], ignored = false) => {
      await write(server.ctx, systemCaller(workspaceId), (w) =>
        recordExceptions(
          w,
          application,
          occurrences.map((at) => ({
            type,
            message: "x",
            stack: null,
            at: new Date(at),
            handled: false,
            environmentInfo: null,
            extra: {},
          })),
        ),
      );
      const [row] = await db
        .update(schema.errorGroups)
        .set({ ignoredAt: ignored ? NOW : null })
        .where(and(eq(schema.errorGroups.workspaceId, workspaceId), eq(schema.errorGroups.title, `${type}: x`)))
        .returning();
      if (!row) throw new Error("No error group");
      return row.id;
    };
    // More than the service keeps as examples, so counting stored occurrences would give too few.
    const often = await group("Often", Array<string>(130).fill(day(10)));
    const recurring = await group("Again", [day(8), day(9), day(9, "11:00:00.000"), day(14)]);
    await group("Once", [day(8), day(12)]);
    await group("Ignored", [day(12), day(13), day(14)], true);

    const result = await loadMetrics(server.ctx, workspaceId, { range: "7d", now: NOW });
    expect(metric(result, "feedback")).toMatchObject({ value: 2, previous: 1, series: [1, 0, 0, 0, 0, 0, 1] });
    expect(metric(result, "pull_requests_merged")).toMatchObject({ value: 1, previous: null });
    expect(result.recurring).toEqual([
      { errorGroupId: often, count: 130, series: [0, 130, 0, 0, 0, 0, 0] },
      { errorGroupId: recurring, count: 3, series: [2, 0, 0, 0, 0, 1, 0] },
    ]);
  });

  it("filters by project, and never shows another workspace's numbers", async () => {
    const [owner, stranger] = [await server.workspace("A"), await server.workspace("B")];
    const make = await builder(owner);
    const [shop, pay] = [await make.project("SHOP"), await make.project("PAY")];
    const recently = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString();
    await make.issue(shop, [
      ["triage", recently(30)],
      ["resolved", recently(6)],
    ]);
    await make.issue(shop, [["triage", recently(3)]]);
    await make.issue(pay, [["triage", recently(2)]]);

    const all = await owner.call("analytics.get", { query: { range: "7d" } });
    expect([metric(all, "opened").value, all.projects.length]).toEqual([3, 2]);
    const one = await owner.call("analytics.get", { query: { range: "7d", projectId: shop.id } });
    expect([metric(one, "opened").value, metric(one, "resolved").value]).toEqual([2, 1]);
    expect(metric(one, "median_resolution_hours").value).toBeCloseTo(24, 3);
    expect(one.projects.map((p) => p.projectId)).toEqual([shop.id]);

    expect(metric(await stranger.call("analytics.get"), "opened").value).toBe(0);
    expect((await stranger.raw("analytics.get", { query: { projectId: shop.id } })).statusCode).toBe(404);
    expect((await server.anonymous.raw("analytics.get")).statusCode).toBe(401);
  });
});

describe("project health", () => {
  const facts = { critical: 0, resolved: 10, reopened: 0, openChange: 0, days: 30 };
  it.each([
    [{}, "good"],
    [{ critical: 1 }, "watch"],
    [{ critical: 3 }, "poor"],
    [{ openChange: 5 }, "watch"],
    [{ openChange: 5, reopened: 2 }, "poor"],
    [{ reopened: 1 }, "good"],
  ])("%j is %s, with a reason", (change, health) => {
    const result = projectHealth({ ...facts, ...change });
    expect(result.health).toBe(health);
    expect(result.reasons.length).toBeGreaterThan(0);
  });
  it.each([
    [30, "than 30 days ago"],
    [7, "than 7 days ago"],
    [365, "than a year ago"],
  ])("compares with the start of the period, %i days back", (days, words) => {
    expect(projectHealth({ ...facts, openChange: 5, days }).reasons.join()).toContain(words);
  });
});
