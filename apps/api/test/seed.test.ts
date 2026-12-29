import { gunzipSync } from "node:zlib";
import {
  bootstrapSchema,
  EVIDENCE_ALLOWED_SOURCES,
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type ExecutionState,
  ISSUE_STATUSES,
  isActiveExecution,
  parseReferences,
} from "@helix/contracts";
import { and, eq, inArray, ne } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseQuery } from "../../../packages/search/src/grammar.ts";
import { DatabaseInUse, type SeedResult, seedDemo } from "../src/cli/demo/index.ts";
import { TEAM } from "../src/cli/demo/people.ts";
import type { AppContext } from "../src/kernel/context.ts";
import { sha256 } from "../src/kernel/crypto.ts";
import { loadMetrics } from "../src/services/metrics.ts";
import { expireLeases } from "../src/services/runner-jobs.ts";
import { PASSWORD, schema, type TestServer, testServer } from "./helpers.ts";

const NOW = new Date();

/** Everything one workspace holds, table by table. */
async function readAll({ db }: AppContext, workspaceId: string) {
  const s = schema;
  const of = <T extends { workspaceId: unknown }>(table: T) => eq(table.workspaceId as never, workspaceId);
  return {
    projects: await db.select().from(s.projects).where(of(s.projects)),
    applications: await db.select().from(s.applications).where(of(s.applications)),
    customers: await db.select().from(s.customers).where(of(s.customers)),
    issues: await db.select().from(s.issues).where(of(s.issues)).orderBy(s.issues.createdAt),
    transitions: await db
      .select()
      .from(s.issueTransitions)
      .where(of(s.issueTransitions))
      .orderBy(s.issueTransitions.at),
    feedback: await db.select().from(s.feedback).where(of(s.feedback)).orderBy(s.feedback.id),
    comments: await db.select().from(s.comments).where(of(s.comments)).orderBy(s.comments.createdAt),
    links: await db.select().from(s.links).where(of(s.links)).orderBy(s.links.id),
    documents: await db.select().from(s.documents).where(of(s.documents)).orderBy(s.documents.id),
    documentVersions: await db.select().from(s.documentVersions).where(of(s.documentVersions)),
    agents: await db.select().from(s.agents).where(of(s.agents)),
    runners: await db.select().from(s.runners).where(of(s.runners)),
    runnerJobs: await db.select().from(s.runnerJobs).where(of(s.runnerJobs)),
    executions: await db.select().from(s.executions).where(of(s.executions)).orderBy(s.executions.number),
    events: await db
      .select()
      .from(s.executionEvents)
      .where(of(s.executionEvents))
      .orderBy(s.executionEvents.executionId, s.executionEvents.seq),
    verifications: await db
      .select()
      .from(s.verifications)
      .where(of(s.verifications))
      .orderBy(s.verifications.createdAt, s.verifications.id),
    changedFiles: await db.select().from(s.changedFiles).where(of(s.changedFiles)).orderBy(s.changedFiles.position),
    pullRequests: await db.select().from(s.pullRequests).where(of(s.pullRequests)).orderBy(s.pullRequests.id),
    errorGroups: await db.select().from(s.errorGroups).where(of(s.errorGroups)),
    errorCounts: await db.select().from(s.errorCounts).where(of(s.errorCounts)),
    diagnostics: await db.select().from(s.diagnostics).where(of(s.diagnostics)).orderBy(s.diagnostics.id),
    recordings: await db.select().from(s.recordings).where(of(s.recordings)),
    activity: await db.select().from(s.activity).where(of(s.activity)).orderBy(s.activity.id),
    notifications: await db.select().from(s.notifications).where(of(s.notifications)).orderBy(s.notifications.id),
    savedViews: await db.select().from(s.savedViews).where(of(s.savedViews)),
    automations: await db.select().from(s.automations).where(of(s.automations)),
    automationRuns: await db.select().from(s.automationRuns).where(of(s.automationRuns)),
    search: await db.select().from(s.searchDocuments).where(of(s.searchDocuments)),
    auditLog: await db.select().from(s.auditLog).where(of(s.auditLog)).orderBy(s.auditLog.id),
  };
}
type Rows = Awaited<ReturnType<typeof readAll>>;

const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
const settled = (status: string) => status === "resolved" || status === "closed";

describe("the example workspace", () => {
  let server: TestServer;
  let ctx: AppContext;
  let seeded: SeedResult;
  let rows: Rows;
  let tookMs = 0;

  beforeAll(async () => {
    server = await testServer();
    ctx = server.ctx;
    const started = performance.now();
    seeded = await seedDemo(ctx, { now: NOW });
    tookMs = performance.now() - started;
    rows = await readAll(ctx, seeded.workspaceId);
  }, 60_000);
  afterAll(() => server.close());

  it("is complete, marked as an example, and ready within seconds", async () => {
    const [workspace] = await ctx.db.select().from(schema.workspaces);
    expect(workspace).toMatchObject({ isDemo: true, nextExecutionNumber: rows.executions.length + 1 });
    expect(rows.projects).toHaveLength(3);
    expect(rows.issues.length).toBeGreaterThanOrEqual(90);
    expect(new Set(rows.issues.map((issue) => issue.status))).toEqual(new Set(ISSUE_STATUSES));
    expect(rows.feedback).toHaveLength(140);
    expect(rows.customers).toHaveLength(45);
    expect(rows.documents).toHaveLength(12);
    expect(new Set(rows.executions.map((run) => run.state)).size).toBe(9);
    expect(tookMs).toBeLessThan(10_000);
  });

  it("numbers issues without gaps, in the order they were created", () => {
    for (const project of rows.projects) {
      const issues = rows.issues.filter((issue) => issue.projectId === project.id);
      expect(issues.map((issue) => issue.number)).toEqual(issues.map((_issue, i) => i + 1));
      expect(issues.map((issue) => issue.identifier)).toEqual(issues.map((_issue, i) => `${project.key}-${i + 1}`));
      expect(project.nextIssueNumber).toBe(issues.length + 1);
    }
    expect(rows.executions.map((run) => run.number)).toEqual(rows.executions.map((_run, i) => i + 1));
  });

  it("explains every status with the transitions that led to it", () => {
    for (const issue of rows.issues) {
      const steps = rows.transitions.filter((step) => step.issueId === issue.id);
      const [first] = steps;
      expect([first?.fromStatus, first?.at], issue.identifier).toEqual([null, issue.createdAt]);
      for (const [i, step] of steps.entries()) {
        expect(step.projectId).toBe(issue.projectId);
        if (i > 0)
          expect([step.fromStatus, step.at > (steps[i - 1]?.at as Date)]).toEqual([steps[i - 1]?.toStatus, true]);
      }
      const last = steps.at(-1);
      expect([last?.toStatus, (last?.at as Date) <= NOW], issue.identifier).toEqual([issue.status, true]);
      expect(issue.resolvedAt, issue.identifier).toEqual(settled(issue.status) ? last?.at : null);
      const reopened = steps.filter((step) => step.fromStatus && settled(step.fromStatus) && !settled(step.toStatus));
      expect(issue.reopenedCount).toBe(reopened.length);
      expect(issue.closedReason !== null).toBe(issue.status === "closed");

      const told = rows.activity.filter(
        (entry) => entry.subjectId === issue.id && entry.verb === "issue.status_changed",
      );
      expect(told.map((entry) => entry.data.to)).toEqual(steps.slice(1).map((step) => step.toStatus));
      expect(issue.updatedAt >= (last?.at as Date)).toBe(true);
    }
  });

  it("keeps every counter equal to what it counts", () => {
    for (const issue of rows.issues) {
      const comments = rows.comments.filter((comment) => comment.subjectId === issue.id);
      const feedback = rows.feedback.filter((item) => item.issueId === issue.id);
      const groups = rows.errorGroups.filter((group) => group.issueId === issue.id);
      const runs = rows.executions.filter((run) => run.issueId === issue.id);
      expect(issue, issue.identifier).toMatchObject({
        commentCount: comments.length,
        feedbackCount: feedback.length,
        occurrenceCount: groups.reduce((sum, group) => sum + group.count, 0),
        latestExecutionId: runs.at(-1)?.id ?? null,
      });
    }
    for (const customer of rows.customers) {
      const times = rows.feedback
        .filter((item) => item.customerId === customer.id)
        .map((item) => item.createdAt.getTime());
      expect([customer.feedbackCount, customer.lastSeenAt?.getTime()], customer.name).toEqual([
        times.length,
        Math.max(...times),
      ]);
    }
    for (const group of rows.errorGroups) {
      const counters = rows.errorCounts.filter((entry) => entry.errorGroupId === group.id);
      const reported = counters.reduce((sum, entry) => sum + entry.count, 0);
      expect(group.count, group.title).toBe(reported);
      expect(group.firstSeenAt <= group.lastSeenAt).toBe(true);
    }
    for (const rule of rows.automations)
      expect(rule.runCount, rule.name).toBe(rows.automationRuns.filter((run) => run.automationId === rule.id).length);
  });

  it("does not show an error after its issue was resolved, which HELIX would have reopened", () => {
    const issues = byId(rows.issues);
    for (const group of rows.errorGroups) {
      const issue = group.issueId ? issues.get(group.issueId) : null;
      if (issue?.status === "resolved") expect(group.lastSeenAt <= (issue.resolvedAt as Date), group.title).toBe(true);
    }
  });

  it("finds everything through search", () => {
    const indexed = new Map(rows.search.map((entry) => [`${entry.type}/${entry.id}`, entry]));
    const expected = [
      ...rows.issues.map((row) => [`issue/${row.id}`, `${row.identifier} ${row.title}`]),
      ...rows.feedback.map((row) => [`feedback/${row.id}`, row.title]),
      ...rows.customers.map((row) => [`customer/${row.id}`, row.name]),
      ...rows.documents.map((row) => [`document/${row.id}`, row.title]),
      ...rows.projects.map((row) => [`project/${row.id}`, `${row.key} ${row.name}`]),
      ...rows.errorGroups.map((row) => [`error_group/${row.id}`, row.title]),
      ...rows.pullRequests.map((row) => [`pull_request/${row.id}`, `#${row.number} ${row.title}`]),
    ] as const;
    for (const [key, title] of expected) expect(indexed.get(key as string)?.title, key).toBe(title);
    for (const run of rows.executions) expect(indexed.has(`execution/${run.id}`)).toBe(true);
    for (const { id, subjectType } of rows.comments) expect(indexed.has(`${subjectType}/${id}`)).toBe(true);
  });

  it("links what texts mention, and only things that existed by then", () => {
    const created = new Map<string, Date>(
      [rows.issues, rows.documents, rows.executions, rows.pullRequests, rows.feedback, rows.projects, rows.customers]
        .flat()
        .map((row) => [row.id, row.createdAt]),
    );
    const mentioned = new Set<string>();
    const texts = [
      ...rows.issues.map((row) => ({ type: "issue", id: row.id, text: row.description, at: row.createdAt })),
      ...rows.documents.map((row) => ({ type: "document", id: row.id, text: row.body, at: row.updatedAt })),
      ...rows.comments.map((row) => ({ type: row.subjectType, id: row.subjectId, text: row.body, at: row.createdAt })),
    ];
    for (const { type, id, text, at } of texts) {
      const { refs, identifiers } = parseReferences(text);
      expect([text.includes("{{"), identifiers], text).toEqual([false, []]);
      for (const ref of refs) {
        if (ref.type === "user" || ref.id === id) continue;
        mentioned.add(`${type}/${id}>${ref.type}/${ref.id}`);
        const existed = created.get(ref.id);
        expect(existed && existed <= at, `${type} ${id} mentions ${ref.type} ${ref.id}: ${text.slice(0, 80)}`).toBe(
          true,
        );
      }
    }
    const stored = rows.links.filter((link) => link.kind === "mentions");
    const keys = stored.map((link) => `${link.sourceType}/${link.sourceId}>${link.targetType}/${link.targetId}`);
    expect(new Set(keys)).toEqual(mentioned);
    expect(keys).toHaveLength(mentioned.size);
    for (const link of rows.links.filter((other) => other.kind === "relates"))
      expect(link.sourceId < link.targetId).toBe(true);
    for (const issue of rows.issues) {
      const [parent, original] = [issue.parentId, issue.duplicateOfId].map((id) =>
        rows.issues.find((row) => row.id === id),
      );
      if (issue.parentId) expect(parent?.projectId).toBe(issue.projectId);
      if (issue.duplicateOfId) expect([original?.duplicateOfId, issue.closedReason]).toEqual([null, "duplicate"]);
    }
  });

  it("never lets anything happen before its subject existed, or in the future", () => {
    const created = new Map<string, Date>(
      [rows.issues, rows.documents, rows.executions, rows.pullRequests, rows.feedback]
        .flat()
        .map((r) => [r.id, r.createdAt]),
    );
    const things = [
      ...rows.comments.map((row) => ({ ...row, what: `comment ${row.body.slice(0, 40)}` })),
      ...rows.activity.map((row) => ({ ...row, what: row.verb })),
      ...rows.notifications.map((row) => ({ ...row, what: row.title })),
    ];
    for (const { subjectId, createdAt, what } of things) {
      expect(createdAt <= NOW, what).toBe(true);
      const existed = created.get(subjectId);
      if (existed) expect(createdAt >= existed, `${what} on ${subjectId}`).toBe(true);
    }
    for (const row of [
      rows.issues,
      rows.executions,
      rows.feedback,
      rows.documents,
      rows.pullRequests,
      rows.customers,
    ].flat())
      expect(row.updatedAt <= NOW && row.updatedAt >= row.createdAt, row.id).toBe(true);
    const agents = rows.agents.map((agent) => agent.id);
    for (const { userId, actor } of rows.notifications)
      expect([...agents, userId]).not.toContain(actor.id === userId ? userId : null);
  });

  it("only claims what the evidence rules allow", () => {
    for (const run of rows.executions) {
      const evidence = rows.verifications.filter((entry) => entry.executionId === run.id);
      const latest = Object.fromEntries(
        EVIDENCE_LEVELS.map((level) => [level, evidence.findLast((entry) => entry.level === level)?.status ?? null]),
      );
      if (evidence.length > 0) expect(run.evidence, `#${run.number}`).toEqual(latest);
      else expect(Object.values(run.evidence ?? {}).every((status) => status === null)).toBe(true);

      for (const entry of evidence) {
        expect(EVIDENCE_ALLOWED_SOURCES[entry.level as EvidenceLevel]).toContain(entry.source);
        if (entry.source === "agent") expect([entry.level, entry.actor.type]).toEqual(["agent_report", "agent"]);
        if (entry.source === "user") expect(entry.actor.type).toBe("user");
        expect(entry.headSha).toBe(run.headSha);
        if (entry.source !== "runner" || entry.status === "skipped" || entry.status === "running") continue;
        expect(entry.checks.length).toBeGreaterThan(0);
        const failed = entry.checks.some((check) => check.exitCode !== 0 && check.baseline !== "failed");
        expect(entry.status, `#${run.number} ${entry.level}`).toBe(failed ? "failed" : "passed");
      }
      const claimed = latest.agent_report === "passed" && run.finishedAt && run.state !== "failed";
      const proven = latest.automated_tests === "passed" && latest.independent === "passed";
      expect(run.flags.includes("claims_unverified"), `#${run.number}`).toBe(Boolean(claimed) && !proven);
      expect(run.review === "approved").toBe(latest.human_approval === "passed");
      expect(run.state === "completed").toBe(run.review !== null);
      expect(run.failureReason !== null).toBe(run.state === "failed");
    }
    const lied = rows.executions.filter(
      (run) => run.evidence.agent_report === "passed" && run.evidence.independent === "failed",
    );
    expect(lied.map((run) => run.state)).toEqual(["ready"]);
  });

  it("stores changes, events and pull requests that belong together", () => {
    const issues = byId(rows.issues);
    for (const run of rows.executions) {
      const events = rows.events.filter((event) => event.executionId === run.id);
      expect(events.map((event) => event.seq)).toEqual(events.map((_event, i) => i));
      for (const [i, event] of events.entries())
        expect(event.at >= (events[i - 1]?.at ?? run.createdAt) && event.at <= NOW).toBe(true);
      const tools = events.filter((event) => event.kind === "tool" || (event.kind === "command" && event.data.callId));
      expect(run.usage.toolCalls, `#${run.number}`).toBe(tools.length);

      const files = rows.changedFiles.filter((row) => row.ownerId === run.id).map((row) => row.file);
      expect([run.filesChanged, run.additions, run.deletions], `#${run.number}`).toEqual([
        files.length,
        files.reduce((sum, file) => sum + file.additions, 0),
        files.reduce((sum, file) => sum + file.deletions, 0),
      ]);
      for (const file of files) {
        // The first four or five lines are git's header. A blank line of the file is a single space.
        const patch = file.patch ?? "";
        const lines = patch
          .slice(patch.indexOf("\n@@") + 1)
          .split("\n")
          .filter((line) => line !== "");
        expect(lines.filter((line) => line.startsWith("+")).length, file.path).toBe(file.additions);
        expect(lines.filter((line) => line.startsWith("-")).length, file.path).toBe(file.deletions);
        for (const [i, line] of lines.entries()) {
          const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
          if (!header) continue;
          const next = lines.findIndex((other, j) => j > i && other.startsWith("@@"));
          const hunk = lines.slice(i + 1, next < 0 ? undefined : next);
          const count = (sign: string) => hunk.filter((other) => !other.startsWith(sign)).length;
          expect([count("+"), count("-")], `${file.path} ${line}`).toEqual([
            Number(header[1] ?? 1),
            Number(header[2] ?? 1),
          ]);
        }
      }

      const pullRequest = rows.pullRequests.find((other) => other.id === run.pullRequestId);
      expect(pullRequest?.executionId ?? run.id).toBe(run.id);
      if (pullRequest) {
        expect([run.review, pullRequest.headSha, pullRequest.headBranch]).toEqual([
          "approved",
          run.headSha,
          run.headBranch,
        ]);
        const merged = pullRequest.state === "merged";
        expect([pullRequest.mergedAt !== null, pullRequest.mergeSha !== null]).toEqual([merged, merged]);
      }
      if (run.evidence.confirmed_resolution === "passed") expect(pullRequest?.state).toBe("merged");
      expect(issues.has(run.issueId)).toBe(true);
    }
    const shown = rows.executions.find((run) => run.state === "ready" && run.filesChanged >= 5);
    expect(shown?.evidence).toMatchObject({ automated_tests: "passed", independent: "passed", human_approval: null });
  });

  it("anchors comments on lines that the change contains", () => {
    const anchored = rows.comments.filter((comment) => comment.anchor);
    expect(anchored.length).toBeGreaterThan(0);
    for (const { anchor, subjectId } of anchored) {
      const run = rows.executions.find((other) => other.id === subjectId);
      const owned = rows.changedFiles.filter((row) => row.ownerId === subjectId).map((row) => row.file.path);
      expect(owned).toContain(anchor?.path);
      expect(anchor?.sha).toBe(run?.headSha);
    }
  });

  it("has recordings that a player accepts, next to what the page logged", async () => {
    expect(rows.recordings.length).toBeGreaterThan(0);
    for (const recording of rows.recordings) {
      const chunks = await ctx.db
        .select()
        .from(schema.recordingChunks)
        .where(eq(schema.recordingChunks.recordingId, recording.id))
        .orderBy(schema.recordingChunks.seq);
      expect(chunks).toHaveLength(recording.chunkCount);
      const events: { type: number; timestamp: number; data: Record<string, unknown> }[] = [];
      for (const chunk of chunks) {
        const stored = await ctx.storage.get(chunk.blobKey);
        const parts: Buffer[] = [];
        for await (const part of stored?.stream ?? []) parts.push(Buffer.from(part as Uint8Array));
        events.push(...JSON.parse(gunzipSync(Buffer.concat(parts)).toString()));
      }
      // rrweb: 4 is the page's address and size, 2 the full snapshot, 3 everything that changes afterwards.
      expect(events.slice(0, 2).map((event) => event.type)).toEqual([4, 2]);
      expect(events.some((event) => event.type === 3)).toBe(true);
      expect(events.every((event, i) => i === 0 || event.timestamp >= (events[i - 1]?.timestamp ?? 0))).toBe(true);
      expect(events[0]?.timestamp).toBe(recording.startedAt.getTime());
      expect(recording.expiresAt && recording.expiresAt > NOW).toBe(true);

      const logged = rows.diagnostics.filter((entry) => entry.recordingId === recording.id);
      expect(logged.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["exception", "console", "network"]));
      for (const entry of logged)
        expect((entry.offsetMs ?? -1) >= 0 && (entry.offsetMs ?? 0) <= recording.durationMs).toBe(true);
    }
  });

  it("has views that the search language understands", () => {
    for (const view of rows.savedViews) {
      const parsed = parseQuery(view.query);
      expect(parsed.filters.length, view.name).toBeGreaterThan(0);
      expect(parsed.text, view.name).toBe("");
    }
  });

  it("does not call itself an example in any text, and uses reserved addresses only", async () => {
    const written = JSON.stringify(rows);
    expect(written).not.toMatch(/\bdemo\b|lorem ipsum/i);
    const hosts = [
      ...[...written.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)].map((match) => match[1]),
      ...[...written.matchAll(/https?:\/\/([\w.-]+)/g)].map((match) => match[1]),
    ];
    expect(hosts.length).toBeGreaterThan(100);
    expect([...new Set(hosts)].filter((host) => !/(^|\.)(test|example\.com|localhost)$/.test(host ?? ""))).toEqual([]);
  });

  it("lets the owner sign in and load a workspace the client accepts", async () => {
    const response = await server.anonymous.raw("auth.login", {
      body: { email: seeded.email, password: seeded.password },
    });
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers["set-cookie"]).split(";")[0] as string;
    const loaded = await server.anonymous.raw("sync.bootstrap", {}, { cookie });
    const bootstrap = bootstrapSchema.parse(loaded.json());
    expect(bootstrap.tables.issues).toHaveLength(rows.issues.length);
    expect(bootstrap.workspace.isDemo).toBe(true);
    const search = await server.anonymous.raw("search.query", { query: { q: "pay button" } }, { cookie });
    expect(search.statusCode).toBe(200);
    expect(search.body).toContain("Pay button does nothing");
  });

  it("gives analytics something to show in every period", async () => {
    for (const range of ["7d", "30d", "90d"] as const) {
      const { metrics } = await loadMetrics(ctx, seeded.workspaceId, { range, now: NOW });
      const value = (id: string) => metrics.find((metric) => metric.id === id)?.value ?? 0;
      for (const id of [
        "opened",
        "resolved",
        "median_resolution_hours",
        "executions",
        "pull_requests_merged",
        "feedback",
      ])
        expect(value(id), `${range} ${id}`).toBeGreaterThan(0);
      expect(value("execution_success_rate")).toBeLessThan(1);
    }
  });

  // Last, because it changes what the workspace holds.
  it("keeps its active runs to look at, and settles them truthfully once their lease is over", async () => {
    const active = rows.executions.filter((run) => isActiveExecution(run.state as ExecutionState));
    const claimed = rows.runnerJobs.filter((job) => job.state === "claimed");
    for (const job of claimed) expect(Number(job.leaseExpiresAt) - NOW.getTime()).toBeGreaterThan(300 * 24 * 3600_000);
    for (const run of active)
      if (run.state !== "queued" && run.state !== "paused")
        expect(
          claimed.some((job) => job.executionId === run.id),
          run.state,
        ).toBe(true);
    for (const runner of rows.runners)
      expect(NOW.getTime() - (runner.lastSeenAt?.getTime() ?? 0)).toBeGreaterThan(3600_000);

    await expireLeases(ctx);
    const untouched = await readAll(ctx, seeded.workspaceId);
    const states = (all: Rows) => all.executions.map((run) => [run.id, run.state]).sort();
    expect(states(untouched)).toEqual(states(rows));

    await ctx.db.update(schema.runnerJobs).set({ leaseExpiresAt: NOW }).where(eq(schema.runnerJobs.state, "claimed"));
    await expireLeases(ctx);
    const after = await readAll(ctx, seeded.workspaceId);
    const outcome = (state: string) => {
      const run = after.executions.find((other) => active.some((was) => was.id === other.id && was.state === state));
      return [run?.state, run?.failureReason, run?.evidence.independent ?? null];
    };
    expect(outcome("preparing")).toEqual(["failed", "runner_lost", null]);
    expect(outcome("running")).toEqual(["failed", "runner_lost", null]);
    expect(outcome("verifying")).toEqual(["ready", null, "skipped"]);
    expect(outcome("queued")).toEqual(["queued", null, null]);
    expect(outcome("paused")).toEqual(["paused", null, null]);
  });
});

describe("running the seed", { timeout: 60_000 }, () => {
  it("refuses a database that is in use, and adds nothing", async () => {
    const server = await testServer();
    try {
      await server.workspace();
      await expect(seedDemo(server.ctx)).rejects.toBeInstanceOf(DatabaseInUse);
      expect(await server.ctx.db.select().from(schema.workspaces)).toHaveLength(1);
      expect(await server.ctx.db.select().from(schema.users)).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("grows on request, for measuring", async () => {
    const server = await testServer();
    try {
      const { workspaceId, counts } = await seedDemo(server.ctx, { moreIssues: 300 });
      const all = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.workspaceId, workspaceId));
      expect(all).toHaveLength(counts.issues);
      expect(counts.issues).toBeGreaterThan(390);
      expect(new Set(all.map((issue) => issue.identifier)).size).toBe(all.length);
    } finally {
      await server.close();
    }
  });

  it("adds further workspaces on request and leaves the others and existing accounts alone", async () => {
    const server = await testServer();
    const { ctx } = server;
    try {
      const other = await server.workspace("Existing");
      await other.call("projects.create", { body: { name: "Theirs", key: "MINE" } as never });
      const theirs = await readAll(ctx, other.workspaceId);
      const [owner] = await ctx.db.select().from(schema.users);

      const options = { email: owner?.email as string, password: "not their password", forceNewWorkspace: true };
      const first = await seedDemo(ctx, options);
      const second = await seedDemo(ctx, options);
      expect(first).toMatchObject({ ownerId: other.userId, password: null });
      expect(second.workspaceId).not.toBe(first.workspaceId);

      expect(await readAll(ctx, other.workspaceId)).toEqual(theirs);
      const [unchanged] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, other.userId));
      expect(unchanged).toEqual(owner);
      for (const { workspaceId } of [first, second]) {
        const { issues, feedback } = await readAll(ctx, workspaceId);
        expect([issues.length, feedback.length]).toEqual([first.counts.issues, first.counts.feedback]);
      }
      const slugs = await ctx.db.select({ slug: schema.workspaces.slug }).from(schema.workspaces);
      expect(new Set(slugs.map(({ slug }) => slug)).size).toBe(3);
      // What the seed stores stays inside its workspace: the owner of the first one sees none of it.
      const visible = await other.call("sync.bootstrap");
      expect(visible.tables.issues).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("creates the given owner, and gives the rest of the team no usable password", async () => {
    const server = await testServer();
    try {
      const email = "Ada@Example.com";
      const seeded = await seedDemo(server.ctx, { email, password: PASSWORD });
      expect(seeded).toMatchObject({ email: "ada@example.com", password: PASSWORD });
      const login = (address: string, password: string) =>
        server.anonymous.raw("auth.login", { body: { email: address, password } });
      expect((await login(email, PASSWORD)).statusCode).toBe(200);
      const team = await server.ctx.db.select().from(schema.users).where(ne(schema.users.id, seeded.ownerId));
      expect(team).toHaveLength(5);
      expect((await login(team[0]?.email as string, PASSWORD)).statusCode).toBe(401);
    } finally {
      await server.close();
    }
  });

  it("accepts an owner whose address a colleague in the example would have", async () => {
    const server = await testServer();
    try {
      const { ownerId } = await seedDemo(server.ctx, { email: TEAM.tomas.email, password: PASSWORD });
      const users = await server.ctx.db.select().from(schema.users);
      expect(new Set(users.map((user) => user.email)).size).toBe(6);
      expect(users.find((user) => user.email === TEAM.tomas.email)?.id).toBe(ownerId);
    } finally {
      await server.close();
    }
  });

  it("produces the same workspace for the same moment, apart from secrets", async () => {
    const [a, b] = [await testServer(), await testServer()];
    try {
      const one = await seedDemo(a.ctx, { now: NOW });
      const two = await seedDemo(b.ctx, { now: NOW });
      expect(two.workspaceId).toBe(one.workspaceId);
      expect(two.password).not.toBe(one.password);
      const [first, second] = [await readAll(a.ctx, one.workspaceId), await readAll(b.ctx, two.workspaceId)];
      const { applications: keys, runnerJobs: leases, ...rest } = first;
      const { applications: otherKeys, runnerJobs: otherLeases, ...same } = second;
      expect(same).toEqual(rest);
      expect(otherKeys.map(({ ingestKey: _key, ...row }) => row)).toEqual(
        keys.map(({ ingestKey: _key, ...row }) => row),
      );
      expect(otherLeases.map((job) => [job.id, job.state])).toEqual(leases.map((job) => [job.id, job.state]));
    } finally {
      await a.close();
      await b.close();
    }
  });

  it("stores no secret in the clear", async () => {
    const server = await testServer();
    try {
      const { password, workspaceId } = await seedDemo(server.ctx);
      const everything = JSON.stringify([
        await readAll(server.ctx, workspaceId),
        await server.ctx.db.select().from(schema.users),
      ]);
      expect(password?.length).toBeGreaterThanOrEqual(16);
      expect(everything).not.toContain(password);
      const tokens = await server.ctx.db
        .select()
        .from(schema.apiTokens)
        .where(and(eq(schema.apiTokens.workspaceId, workspaceId), inArray(schema.apiTokens.kind, ["runner"])));
      expect(tokens.every((token) => token.tokenHash.length === sha256("").length)).toBe(true);
    } finally {
      await server.close();
    }
  });
});
