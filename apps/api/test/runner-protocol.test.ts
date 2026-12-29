import {
  type BodyOf,
  type ChangedFile,
  type CheckResult,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  FILE_ROUTES,
  formatFile,
  hasUnfinishedWork,
  RUNNER_PREFIX,
  type Runner,
  type RunnerBody,
  type RunnerJob,
  type RunnerRouteName,
  runnerFileRoute,
  runnerRoutes,
} from "@helix/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXECUTION_CHANNEL } from "../src/kernel/write.ts";
import { announceOfflineRunners, expireLeases } from "../src/services/runner-jobs.ts";
import { type Client, ORIGIN, schema, syncChanges, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const USAGE = { inputTokens: 1200, outputTokens: 300, costUsd: 0.42, turns: 4, toolCalls: 9 };
const file = (path: string, patch = "@@ -1 +1 @@\n-old\n+new"): ChangedFile => ({
  path,
  oldPath: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
  isTest: false,
  outOfScope: false,
  patch,
  truncated: false,
});
const check = (exitCode: number | null, baseline: CheckResult["baseline"] = null): CheckResult => ({
  name: "Tests",
  kind: "test",
  command: "pnpm test",
  status: exitCode === 0 ? "passed" : "failed",
  exitCode,
  durationMs: 1200,
  output: "output",
  baseline,
});

/** Speaks the real protocol over HTTP, one call at a time, so a test decides what the runner does next. */
class FakeRunner {
  constructor(
    readonly id: string,
    readonly secret: string,
  ) {}

  async send<N extends RunnerRouteName>(name: N, body: RunnerBody<N>, jobId = "") {
    const response = await server.app.inject({
      method: "POST",
      url: `${RUNNER_PREFIX}${runnerRoutes[name].path.replace(":jobId", jobId)}`,
      headers: { authorization: `Bearer ${this.secret}` },
      payload: body as object,
    });
    return { status: response.statusCode, body: response.json() };
  }

  file(job: RunnerJob, id: string, leaseToken = job.leaseToken) {
    return server.app.inject({
      method: "POST",
      url: `${RUNNER_PREFIX}${runnerFileRoute.path.replace(":jobId", job.jobId).replace(":fileId", id)}`,
      headers: { authorization: `Bearer ${this.secret}` },
      payload: { leaseToken },
    });
  }

  hello(kind: "claude_code" | "codex" = "claude_code", starting = false) {
    return this.send("hello", {
      starting,
      version: "1.0.0",
      platform: "linux",
      capabilities: [{ kind, available: true, version: "2.0", note: null }],
      maxConcurrency: 1,
    });
  }

  async claim<K extends RunnerJob["kind"]>(kind: K): Promise<Extract<RunnerJob, { kind: K }>> {
    const { body } = await this.send("claim", { waitSeconds: 0 });
    expect(body.job?.kind).toBe(kind);
    return body.job;
  }

  on = <N extends RunnerRouteName>(job: RunnerJob, name: N, body: Omit<RunnerBody<N>, "leaseToken">) =>
    this.send(name, { leaseToken: job.leaseToken, ...body } as RunnerBody<N>, job.jobId);
  started = (job: RunnerJob) => this.on(job, "started", { baseSha: BASE });
  propose = (job: RunnerJob, patch: Partial<RunnerBody<"proposal">> = {}) =>
    this.on(job, "proposal", {
      headSha: HEAD,
      commits: [{ sha: HEAD, message: "Fix the total", author: "HELIX Agent", committedAt: new Date(0).toISOString() }],
      files: [file("src/cart.ts")],
      agentSummary: "I fixed the rounding.",
      agentClaimsSuccess: true,
      repeatedActions: false,
      usage: USAGE,
      ...patch,
    });
  checks = (job: RunnerJob, checks: CheckResult[], phase: "started" | "finished" = "finished") =>
    this.on(job, "checks", { headSha: HEAD, phase, checks, summary: "" });
  finish = (job: RunnerJob, patch: Partial<RunnerBody<"finish">> = {}) =>
    this.on(job, "finish", {
      outcome: "succeeded",
      failureReason: null,
      failureDetail: null,
      mergeSha: null,
      ...patch,
    });
  events = (job: RunnerJob, seqs: number[], patch: Partial<RunnerBody<"events">> = {}) =>
    this.on(job, "events", {
      events: seqs.map((seq) => ({
        seq,
        kind: "log" as const,
        level: "info" as const,
        title: `Line ${seq}`,
        detail: null,
        data: {},
        at: new Date().toISOString(),
      })),
      activity: null,
      sessionRef: null,
      ...patch,
    });
}

async function addRunner(owner: Client, name = "Build box"): Promise<FakeRunner> {
  const { runner, secret } = await owner.call("runners.create", { body: { name, environment: "local" } });
  const fake = new FakeRunner(runner.id, secret);
  expect((await fake.hello()).status).toBe(200);
  return fake;
}

async function setup(testCommand: string | null = "pnpm test") {
  const owner = await server.workspace();
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  const config = { ...DEFAULT_REPOSITORY_CONFIG, testCommand };
  const repository = await owner.call("repositories.create", {
    params: { id: project.id },
    body: { provider: "local", name: "shop", location: "/srv/shop", defaultBranch: "main", config },
  });
  const issue = await owner.call("issues.create", {
    body: { projectId: project.id, title: "Total is wrong", description: "The cart total is off by one cent." },
  });
  const agent = await owner.call("agents.create", {
    body: {
      name: "Claude",
      kind: "claude_code",
      model: null,
      command: [],
      instructions: "",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      enabled: true,
    },
  });
  const issueId = issue.id;
  const dispatch = (patch: Partial<BodyOf<"executions.dispatch">> = {}) =>
    owner.call("executions.dispatch", {
      body: {
        issueId,
        repositoryId: repository.id,
        agentId: agent.id,
        environment: "local",
        permissions: DEFAULT_AGENT_PERMISSIONS,
        limits: DEFAULT_EXECUTION_LIMITS,
        ...patch,
      },
    });
  const read = (id: string) => owner.call("executions.get", { params: { id } });
  return { owner, project, repository, issueId, agent, dispatch, read, runner: await addRunner(owner) };
}

const jobRow = async (id: string) => {
  const [row] = await server.ctx.db.select().from(schema.runnerJobs).where(eq(schema.runnerJobs.id, id));
  if (!row) throw new Error("No such job");
  return row;
};
/** As if the runner had been silent for longer than its lease. */
const loseLease = async (job: RunnerJob) => {
  await server.ctx.db
    .update(schema.runnerJobs)
    .set({ leaseExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.runnerJobs.id, job.jobId));
  await expireLeases(server.ctx);
};

describe("a run from start to review", () => {
  it("records each step, keeps the claim apart from the proof, and tells people when it is ready", async () => {
    const { owner, dispatch, read, runner, issueId } = await setup();
    const { id, state } = await dispatch();
    expect(state).toBe("queued");

    const job = await runner.claim("execute");
    expect(job).toMatchObject({ executionId: id, issueIdentifier: "HEL-1", baseBranch: "main", resume: null });
    expect(job.credentials).toMatchObject({ gitToken: null });
    expect(job.credentials.mcpToken).toMatch(/^hlx_exe_/);
    expect((await read(id)).execution).toMatchObject({ state: "preparing", runnerId: runner.id });

    await runner.started(job);
    expect((await read(id)).execution).toMatchObject({ state: "running", baseSha: BASE });
    await runner.events(job, [0, 1], { activity: "Reading src/cart.ts", sessionRef: "session-1" });
    expect((await read(id)).execution.currentActivity).toBe("Reading src/cart.ts");

    await runner.propose(job);
    let { execution, verifications } = await read(id);
    expect(execution).toMatchObject({
      state: "verifying",
      headSha: HEAD,
      filesChanged: 1,
      additions: 1,
      usage: USAGE,
      agentSummary: "I fixed the rounding.",
    });
    expect(verifications.map(({ level, status, source }) => [level, status, source])).toEqual([
      ["agent_report", "passed", "agent"],
    ]);

    await runner.checks(job, [check(null)], "started");
    expect((await read(id)).execution.evidence.automated_tests).toBe("running");
    await runner.checks(job, [check(0)]);
    await runner.finish(job);
    ({ execution } = await read(id));
    expect(execution).toMatchObject({
      state: "verifying",
      evidence: { automated_tests: "passed", independent: "pending" },
    });
    expect((await runner.finish(job)).status, "a repeated finish is answered, not applied").toBe(200);
    const tokens = await server.ctx.db.select().from(schema.apiTokens).where(eq(schema.apiTokens.executionId, id));
    expect(
      tokens.map(({ revokedAt }) => revokedAt),
      "the agent's access ends with its run",
    ).toEqual([expect.any(Date)]);

    const verify = await runner.claim("verify");
    expect(verify).toMatchObject({ headSha: HEAD, baseSha: BASE });
    await runner.checks(verify, [check(0)]);
    await runner.finish(verify);
    ({ execution, verifications } = await read(id));
    expect(execution).toMatchObject({ state: "ready", currentActivity: null, flags: ["tests_untouched"] });
    expect(execution.evidence).toMatchObject({
      agent_report: "passed",
      automated_tests: "passed",
      independent: "passed",
      human_approval: null,
    });

    const files = await owner.call("executions.files", { params: { id } });
    expect(files.map(({ path }) => path)).toEqual(["src/cart.ts"]);
    const { events } = await owner.call("executions.events", { params: { id } });
    expect(events.map(({ seq }) => seq)).toEqual(events.map((_, i) => i));
    expect(events.at(-1)?.title).toBe("Ready for review");
    const notices = await server.ctx.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, owner.userId));
    expect(notices.map(({ kind }) => kind)).toContain("execution_ready");
    const activity = await server.ctx.db.select().from(schema.activity).where(eq(schema.activity.subjectId, issueId));
    expect(activity.map(({ verb }) => verb)).toEqual(
      expect.arrayContaining(["execution.dispatched", "execution.started", "execution.ready"]),
    );
    // The issue belongs to people. Nobody asked for its status to follow the run.
    const issue = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.id, issueId));
    expect(issue[0]).toMatchObject({ status: "triage", latestExecutionId: id });
  });

  it.each([
    ["ready", { outcome: "succeeded" }],
    ["failed", { outcome: "failed", failureReason: "agent_error" }],
    ["canceled", { outcome: "canceled" }],
  ] as const)("makes what the agent said findable once a run is %s, until the issue is deleted", async (state, end) => {
    const { owner, dispatch, read, runner, issueId } = await setup();
    const { id } = await dispatch({ permissions: { ...DEFAULT_AGENT_PERMISSIONS, editFiles: false } });
    const job = await runner.claim("execute");
    await runner.started(job);
    const said = { level: "info" as const, data: {}, at: new Date().toISOString() };
    await runner.events(job, [], {
      events: [
        { ...said, seq: 0, kind: "message", title: "The rounding uses a kaleidoscope.", detail: null },
        { ...said, seq: 1, kind: "command", title: "pnpm test", detail: "1 failed: expected marmalade" },
      ],
    });
    const found = async (q: string) =>
      (await owner.call("search.query", { query: { q } })).hits.map((hit) => [hit.type, hit.id]);
    expect(await found("kaleidoscope")).toEqual([]);
    if (state === "ready") await runner.propose(job, { files: [], commits: [] });
    await runner.finish(job, end);
    expect((await read(id)).execution.state).toBe(state);
    expect(await found("kaleidoscope")).toEqual([["execution", id]]);
    expect(await found("marmalade")).toEqual([["execution", id]]);
    await owner.call("issues.delete", { params: { id: issueId } });
    expect(await found("kaleidoscope")).toEqual([]);
  });

  it("does not believe a success that the checks contradict", async () => {
    const { dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job, { agentClaimsSuccess: true, agentSummary: "All tests pass." });
    await runner.checks(job, [check(1)]);
    await runner.finish(job);
    const verify = await runner.claim("verify");
    await runner.checks(verify, [check(1)]);
    await runner.finish(verify);
    const { execution, verifications } = await read(id);
    expect(execution.state).toBe("ready");
    expect(execution.flags).toContain("claims_unverified");
    expect(execution.evidence).toMatchObject({
      agent_report: "passed",
      automated_tests: "failed",
      independent: "failed",
    });
    expect(verifications.find(({ level }) => level === "independent")?.summary).toBe("Failed: Tests (exit code 1).");
  });

  it("calls a result failed when the runner's own status disagrees with the exit code", async () => {
    const { dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    await runner.checks(job, [{ ...check(2), status: "passed" }]);
    expect((await read(id)).execution.evidence.automated_tests).toBe("failed");
  });

  it("never reports passed when nothing is configured, and says so", async () => {
    const { dispatch, read, runner } = await setup(null);
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    await runner.finish(job);
    const verify = await runner.claim("verify");
    await runner.checks(verify, []);
    await runner.finish(verify);
    const { execution } = await read(id);
    expect(execution.evidence).toMatchObject({ automated_tests: "skipped", independent: "skipped" });
    expect(execution.flags).toEqual(expect.arrayContaining(["no_tests_run", "claims_unverified"]));
  });

  it("fails a run that changed nothing, whatever the agent says", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.events(job, [0]);
    expect(
      (await runner.propose(job, { headSha: BASE, files: [], commits: [], agentClaimsSuccess: true })).status,
    ).toBe(200);
    expect((await runner.on(job, "heartbeat", {})).body).toEqual({ control: "cancel" });
    await runner.events(job, [1]);
    expect((await runner.finish(job)).status).toBe(200);
    const { execution } = await read(id);
    expect(execution).toMatchObject({ state: "failed", failureReason: "no_changes" });
    const { events } = await owner.call("executions.events", { params: { id } });
    expect(events.map(({ title }) => title)).toEqual([
      "Line 0",
      "The agent finished without changing any code",
      "Line 1",
    ]);
  });

  it("asks a person when the agent changed nothing and says what it needs", async () => {
    const { owner, dispatch, read, runner, repository, agent, issueId } = await setup();
    const { id } = await dispatch({ instructions: "Leave the header alone." });
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.events(job, [0], { sessionRef: "session-1" });
    const nothing = { headSha: BASE, files: [], commits: [], agentClaimsSuccess: false };
    await runner.propose(job, { ...nothing, agentSummary: "Round **up** or down?\n\nOutcome: not solved" });
    await runner.finish(job);
    const { execution } = await read(id);
    expect(execution).toMatchObject({
      state: "failed",
      failureReason: "needs_answer",
      failureDetail: "Round **up** or down?",
      evidence: { agent_report: "failed" },
    });
    const { events } = await owner.call("executions.events", { params: { id } });
    expect(events.at(-1)).toMatchObject({ title: "The agent needs an answer", level: "warn" });
    const notices = await server.ctx.db
      .select({ title: schema.notifications.title, body: schema.notifications.body })
      .from(schema.notifications)
      .where(eq(schema.notifications.subjectId, id));
    expect(notices).toEqual([{ title: "Claude needs an answer about HEL-1", body: "Round up or down?" }]);

    const remark = (body: string, author: { type: "user" | "agent"; id: string; name: string }) => ({
      id: createId("comment"),
      workspaceId: owner.workspaceId,
      subjectType: "execution" as const,
      subjectId: id,
      body,
      author,
    });
    await server.ctx.db
      .insert(schema.comments)
      .values([
        remark("The invoice rounds up as well", { type: "user", id: owner.userId, name: "Olive" }),
        remark("I am a machine", { type: "agent", id: agent.id, name: "Claude" }),
      ]);
    const answer = { previousExecutionId: id, runnerId: runner.id };
    const next = await dispatch({ ...answer, instructions: "Up, always." });
    const second = await runner.claim("execute");
    // The answer may be that something was added to the base branch, so it starts where that is now.
    expect(second.resume, "its session, and neither commits nor the old base").toEqual({
      sessionRef: "session-1",
      baseSha: null,
      headSha: null,
    });
    expect(second.prompt).toContain("## Instructions for this run\n\nUp, always.");
    expect(second.prompt).toContain("The instructions for this run are the reply to it.");
    expect(second.prompt).toContain("The working copy does not contain any changes from that run.");
    expect(second.prompt).toMatch(/source="comments on the previous run">[^<]*The invoice rounds up as well/);
    expect(second.prompt).not.toContain("I am a machine");

    // A second question must not make it forget what it was told before the first one.
    await runner.started(second);
    await runner.propose(second, { ...nothing, agentSummary: "Also for refunds?" });
    await runner.finish(second);
    expect((await read(next.id)).execution).toMatchObject({ failureReason: "needs_answer" });
    const { prompt } = await owner.call("executions.preview", {
      body: {
        issueId,
        repositoryId: repository.id,
        agentId: agent.id,
        permissions: DEFAULT_AGENT_PERMISSIONS,
        instructions: "Yes.",
        previousExecutionId: next.id,
      },
    });
    expect(prompt).toContain("Leave the header alone.\n\nUp, always.");
  });

  it("does not wait for the machine that has the session unless somebody chose it", async () => {
    const { owner, dispatch, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.events(job, [0], { sessionRef: "session-1" });
    const nothing = { headSha: BASE, files: [], commits: [], agentClaimsSuccess: false };
    await runner.propose(job, { ...nothing, agentSummary: "Up or down?" });
    await runner.finish(job);
    await server.ctx.db
      .update(schema.runners)
      .set({ lastSeenAt: new Date(0) })
      .where(eq(schema.runners.id, runner.id));
    await dispatch({ previousExecutionId: id, instructions: "Up." });
    const other = await addRunner(owner, "Other box");
    expect(await other.claim("execute")).toMatchObject({ resume: null });
  });

  it.each([
    ["says nothing but the outcome", { agentClaimsSuccess: false, agentSummary: "**Outcome: not solved**" }],
    ["does not say how it went", { agentClaimsSuccess: null, agentSummary: "I looked around." }],
  ])("does not make up a question for an agent that %s", async (_, said) => {
    const { dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job, { headSha: BASE, files: [], commits: [], ...said });
    expect((await read(id)).execution).toMatchObject({ failureReason: "no_changes", failureDetail: null });
  });

  it("lets an investigation end without changes, and stops one that changed files", async () => {
    const { dispatch, read, runner } = await setup();
    const permissions = { ...DEFAULT_AGENT_PERMISSIONS, editFiles: false };
    const first = await dispatch({ permissions });
    let job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job, { headSha: BASE, files: [], commits: [], agentSummary: "Rounding happens twice." });
    await runner.finish(job);
    expect((await read(first.id)).execution).toMatchObject({
      state: "ready",
      flags: [],
      agentSummary: "Rounding happens twice.",
    });

    const second = await dispatch({ permissions });
    job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    expect((await read(second.id)).execution).toMatchObject({ state: "failed", failureReason: "policy_violation" });
  });

  it("keeps what a run used when it failed before proposing anything", async () => {
    const { runner, dispatch, read } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.finish(job, {
      outcome: "failed",
      failureReason: "agent_error",
      failureDetail: "Crashed",
      usage: USAGE,
    });
    expect((await read(id)).execution).toMatchObject({ state: "failed", usage: USAGE });
  });

  it("moves the issue along only in a workspace that asked for it", async () => {
    const { owner, dispatch, runner, issueId } = await setup();
    await server.ctx.db
      .update(schema.workspaces)
      .set({ settings: sql`${schema.workspaces.settings} || '{"syncIssueStatus": true}'::jsonb` })
      .where(eq(schema.workspaces.id, owner.workspaceId));
    await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    const [issue] = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.id, issueId));
    expect(issue?.status).toBe("in_progress");
  });
});

describe("what the agent is given", () => {
  const PNG = Buffer.concat([
    Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    Buffer.from([0, 0, 0, 8, 0, 0, 0, 8]),
    Buffer.from("0802000000", "hex"),
  ]);
  const upload = async (client: Client, name: string, type: string, data: Buffer) => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(data)], { type }), name);
    const encoded = new Response(form);
    const response = await server.app.inject({
      method: "POST",
      url: `${FILE_ROUTES.upload}?subjectType=draft&kind=file`,
      headers: { origin: ORIGIN, ...client.headers, "content-type": encoded.headers.get("content-type") as string },
      payload: Buffer.from(await encoded.arrayBuffer()),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as { id: string; filename: string };
  };
  const link = (file: { id: string; filename: string }, isImage = false) =>
    formatFile({ id: file.id, name: file.filename, isImage, note: "" });

  it("has the comments, pictures and files of the issue, and only its runner can fetch them", async () => {
    const { owner, dispatch, runner, issueId } = await setup();
    const picture = await upload(owner, "Où ça casse; rm -rf.png", "image/png", PNG);
    const log = await upload(owner, "server.log", "text/plain", Buffer.from("it broke at 12:00"));
    const program = await upload(owner, "fix.exe", "application/octet-stream", Buffer.from("MZ"));
    const draft = await upload(owner, "unsent.txt", "text/plain", Buffer.from("still writing"));
    const comment = (body: string) =>
      owner.call("comments.create", { body: { subjectType: "issue", subjectId: issueId, body } });
    await comment(`It is this button:\n\n${link(picture, true)}`);
    await comment(`Correction: only for guests.\n\n${link(log)}\n${link(program)}`);

    await dispatch();
    const job = await runner.claim("execute");
    expect(job.files).toEqual([
      { id: picture.id, path: ".helix-files/1-Ou-ca-casse-rm-rf.png", size: PNG.length },
      { id: log.id, path: ".helix-files/2-server.log", size: 17 },
    ]);
    expect(job.prompt).toContain("It is this button:\n\n[file: .helix-files/1-Ou-ca-casse-rm-rf.png]");
    expect(job.prompt.indexOf("It is this button")).toBeLessThan(job.prompt.indexOf("Correction: only for guests."));
    expect(job.prompt).toContain('"fix.exe": you do not have it');
    expect(job.prompt).not.toContain("unsent.txt");

    const fetched = await runner.file(job, log.id);
    expect([fetched.statusCode, fetched.body]).toEqual([200, "it broke at 12:00"]);
    expect((await runner.file(job, picture.id)).rawPayload.equals(PNG)).toBe(true);
    expect((await runner.file(job, program.id)).statusCode, "not in the brief").toBe(404);
    expect((await runner.file(job, draft.id)).statusCode, "not sent yet").toBe(404);
    expect((await runner.file(job, log.id, "another-lease")).statusCode).toBe(409);
    const colleague = await addRunner(owner, "Second box");
    expect((await colleague.file(job, log.id)).statusCode, "another runner").toBe(409);
    const stranger = await setup();
    expect((await stranger.runner.file(job, log.id)).statusCode, "another workspace").toBe(404);

    await runner.finish(job, { outcome: "failed", failureReason: "agent_error" });
    expect((await runner.file(job, log.id)).statusCode, "after the run").toBe(409);
  });

  it("stops at a number of files an agent can look at, and says which are missing", async () => {
    const { owner, dispatch, runner, issueId } = await setup();
    const files = [];
    for (let n = 1; n <= 14; n++) files.push(await upload(owner, `note ${n}.txt`, "text/plain", Buffer.from(`${n}`)));
    await owner.call("comments.create", {
      body: { subjectType: "issue", subjectId: issueId, body: files.map((each) => link(each)).join("\n") },
    });
    await dispatch();
    const job = await runner.claim("execute");
    expect(job.files).toHaveLength(12);
    expect(job.prompt).toContain('"note 14.txt": you do not have it, because there are too many files');
  });
});

describe("leases", () => {
  it("gives a lost job to the next claim, and refuses the runner that lost it", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const old = await runner.claim("execute");
    await runner.started(old);
    await runner.events(old, [0], { sessionRef: "session-1" });
    const oldToken = old.credentials.mcpToken as string;
    await loseLease(old);

    let { execution } = await read(id);
    expect(execution.state).toBe("queued");
    expect(execution.currentActivity).toBe("The runner stopped responding. Trying again, attempt 2 of 3");
    expect(await runner.on(old, "heartbeat", {})).toMatchObject({ status: 409, body: { error: { code: "stale" } } });

    const other = await addRunner(owner, "Second box");
    const job = await other.claim("execute");
    // The session and the unfinished work are on the first machine.
    expect(job.resume).toEqual({ sessionRef: null, baseSha: BASE, headSha: null });
    for (const [name, body] of [
      ["heartbeat", {}],
      ["finish", { outcome: "succeeded", failureReason: null, failureDetail: null, mergeSha: null }],
      ["started", { baseSha: BASE }],
    ] as const)
      expect((await runner.on(old, name, body as never)).status, name).toBe(409);
    expect((await runner.events(old, [1])).status).toBe(409);
    // Knowing the new lease is not enough either: it belongs to one runner.
    expect((await runner.on(job, "heartbeat", {})).status).toBe(409);

    const mcp = await server.ctx.db
      .select()
      .from(schema.apiTokens)
      .where(and(eq(schema.apiTokens.executionId, id), eq(schema.apiTokens.kind, "execution")));
    expect(mcp.filter(({ revokedAt }) => revokedAt === null)).toHaveLength(1);
    expect(job.credentials.mcpToken).not.toBe(oldToken);

    await other.started(job);
    await other.events(job, [0, 1]);
    ({ execution } = await read(id));
    expect(execution.state).toBe("running");
    const { events } = await owner.call("executions.events", { params: { id } });
    expect(events.map(({ title }) => title)).toEqual(["Line 0", "The runner stopped responding.", "Line 0", "Line 1"]);
    const starts = await server.ctx.db
      .select()
      .from(schema.activity)
      .where(and(eq(schema.activity.subjectId, id), eq(schema.activity.verb, "execution.started")));
    expect(starts).toHaveLength(1);
  });

  it("hands the same machine its own session back", async () => {
    const { dispatch, runner } = await setup();
    await dispatch();
    const first = await runner.claim("execute");
    await runner.started(first);
    await runner.events(first, [0], { sessionRef: "session-1" });
    await loseLease(first);
    expect((await runner.claim("execute")).resume).toEqual({ sessionRef: "session-1", baseSha: BASE, headSha: null });
  });

  it("gives up after three attempts", async () => {
    const { dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect((await read(id)).execution.state).toBe("queued");
      await loseLease(await runner.claim("execute"));
    }
    expect((await read(id)).execution).toMatchObject({ state: "failed", failureReason: "runner_lost" });
    expect((await runner.send("claim", { waitSeconds: 0 })).body).toEqual({ job: null });
  });

  it("keeps a job whose heartbeat arrives in time", async () => {
    const { dispatch, runner } = await setup();
    await dispatch();
    const job = await runner.claim("execute");
    await server.ctx.db
      .update(schema.runnerJobs)
      .set({ leaseExpiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.runnerJobs.id, job.jobId));
    expect((await runner.on(job, "heartbeat", {})).body).toEqual({ control: "continue" });
    await expireLeases(server.ctx);
    expect((await jobRow(job.jobId)).state).toBe("claimed");
  });

  it("does not start the agent again when only the checks were interrupted", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    await runner.checks(job, [check(null)], "started");
    await loseLease(job);
    expect((await read(id)).execution).toMatchObject({
      state: "verifying",
      headSha: HEAD,
      usage: USAGE,
      evidence: { automated_tests: "skipped", independent: "pending" },
    });
    await runner.claim("verify");

    // The commits go with the machine that made them, so without it there is nothing left to wait for.
    const next = await setup();
    const second = await next.dispatch();
    const proposed = await next.runner.claim("execute");
    await next.runner.started(proposed);
    await next.runner.propose(proposed);
    await next.owner.call("runners.delete", { params: { id: next.runner.id } });
    expect((await next.read(second.id)).execution).toMatchObject({ state: "ready", headSha: HEAD });
    expect(owner.workspaceId).not.toBe(next.owner.workspaceId);
  });

  it("adds up what every part of a run used, and gives the next part only what is left", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const limits = { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 30, maxCostUsd: 1, maxTurns: 10 };
    const { id } = await dispatch({ limits });
    const first = await runner.claim("execute");
    expect(first.limits).toEqual(limits);
    await runner.started(first);
    await server.ctx.db
      .update(schema.runnerJobs)
      .set({ payload: { startedAt: new Date(Date.now() - 12 * 60_000).toISOString() } })
      .where(eq(schema.runnerJobs.id, first.jobId));
    await owner.call("executions.control", { params: { id }, body: { action: "pause" } });
    await runner.finish(first, { outcome: "paused", usage: USAGE });
    await owner.call("executions.control", { params: { id }, body: { action: "resume" } });

    const second = await runner.claim("execute");
    expect(second.limits).toMatchObject({ maxMinutes: 18, maxTurns: 6 });
    expect(second.limits.maxCostUsd).toBeCloseTo(0.58);
    expect(second.whole).toMatchObject({ limits, usage: USAGE, minutes: expect.closeTo(12, 1) });
    // Lost before it said anything, so nothing is known to add. What was used before still counts.
    await loseLease(second);
    const third = await runner.claim("execute");
    expect(third.limits).toEqual(second.limits);
    await runner.started(third);
    await runner.propose(third);
    await runner.finish(third, { usage: USAGE });
    const { usage } = (await read(id)).execution;
    expect(usage).toMatchObject({ inputTokens: 2400, outputTokens: 600, turns: 8, toolCalls: 18 });
    expect(usage.costUsd).toBeCloseTo(0.84);
  });

  it("does not count the time in which the computer was off", async () => {
    const { owner, dispatch, runner } = await setup();
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    // Lost by itself, and lost after somebody had asked for a pause.
    for (const isPaused of [false, true]) {
      const { id } = await dispatch({ limits: { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 30 } });
      const first = await runner.claim("execute");
      await runner.started(first);
      if (isPaused) await owner.call("executions.control", { params: { id }, body: { action: "pause" } });
      await server.ctx.db
        .update(schema.runnerJobs)
        .set({ payload: { startedAt: ago(605).toISOString() }, leaseExpiresAt: ago(600) })
        .where(eq(schema.runnerJobs.id, first.jobId));
      await expireLeases(server.ctx);
      if (isPaused) await owner.call("executions.control", { params: { id }, body: { action: "resume" } });
      const next = await runner.claim("execute");
      expect(next.limits.maxMinutes).toBe(25);
      expect(next.whole?.minutes).toBeCloseTo(5, 1);
      await runner.finish(next, { outcome: "canceled" });
    }
  });

  const said = (runner: FakeRunner, job: RunnerJob, seq: number, costUsd: number) =>
    runner.on(job, "events", {
      events: [
        {
          seq,
          kind: "usage",
          level: "info",
          title: "The agent reports usage",
          detail: null,
          data: { ...USAGE, costUsd },
          at: new Date().toISOString(),
        },
      ],
      activity: null,
      sessionRef: null,
    });

  it("counts what a lost runner had reported on the way, once", async () => {
    const { dispatch, read, runner } = await setup();
    const limits = { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 1, maxTurns: 10 };
    const { id } = await dispatch({ limits });
    const first = await runner.claim("execute");
    await runner.started(first);
    await said(runner, first, 0, 0.1);
    await said(runner, first, 1, 0.3);
    // Batches come again when their answer got lost, and an old one says nothing new.
    await said(runner, first, 1, 0.3);
    await said(runner, first, 0, 0.1);
    await loseLease(first);
    const second = await runner.claim("execute");
    expect(second.limits.maxCostUsd).toBeCloseTo(0.7);
    expect(second.limits.maxTurns).toBe(6);
    expect((await read(id)).execution.usage).toMatchObject({ inputTokens: 1200, turns: 4, toolCalls: 9 });

    await runner.started(second);
    await said(runner, second, 0, 0.5);
    await loseLease(second);
    const third = await runner.claim("execute");
    expect(third.limits.maxCostUsd).toBeCloseTo(0.2);
    // The last attempt is lost as well. The run is over, and what it cost stays known.
    await said(runner, third, 0, 0.1);
    await loseLease(third);
    const { state, usage } = (await read(id)).execution;
    expect(state).toBe("failed");
    expect(usage.costUsd).toBeCloseTo(0.9);
    expect(usage).toMatchObject({ turns: 12, toolCalls: 27 });
  });

  it("does not start an agent again with a full limit when nobody knows what the lost attempt used", async () => {
    const { dispatch, read, runner } = await setup();
    for (const [limit, word] of [
      [{ maxCostUsd: 1 }, "spending"],
      [{ maxTurns: 10 }, "turn"],
    ] as const) {
      const { id } = await dispatch({ limits: { ...DEFAULT_EXECUTION_LIMITS, ...limit } });
      // Before the agent starts, nothing can have been used.
      await loseLease(await runner.claim("execute"));
      const job = await runner.claim("execute");
      await runner.started(job);
      await loseLease(job);
      const { state, failureReason, failureDetail } = (await read(id)).execution;
      expect({ state, failureReason }).toEqual({ state: "failed", failureReason: "runner_lost" });
      expect(failureDetail).toContain(`cannot know how much of the ${word} limit was used`);
      expect((await runner.send("claim", { waitSeconds: 0 })).body).toEqual({ job: null });
    }
    // Without such a limit there is nothing to exceed.
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await loseLease(job);
    expect((await read(id)).execution.state).toBe("queued");
  });

  it("does not count usage twice when the proposal or the end of the job says it too", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const proposed = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await said(runner, job, 0, 0.42);
    await runner.propose(job);
    await loseLease(job);
    expect((await read(proposed.id)).execution).toMatchObject({ state: "verifying", usage: USAGE });
    await runner.finish(await runner.claim("verify"));

    const { id } = await dispatch({ limits: { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 1 } });
    const paused = await runner.claim("execute");
    await runner.started(paused);
    await said(runner, paused, 0, 0.42);
    await owner.call("executions.control", { params: { id }, body: { action: "pause" } });
    await runner.finish(paused, { outcome: "paused", usage: USAGE });
    expect((await read(id)).execution).toMatchObject({ state: "paused", usage: USAGE });
    await owner.call("executions.control", { params: { id }, body: { action: "resume" } });
    expect((await runner.claim("execute")).limits.maxCostUsd).toBeCloseTo(0.58);
  });

  it.each([
    ["pause", "paused"],
    ["cancel", "canceled"],
  ] as const)("knows the cost after a %s although only the events told it", async (action, outcome) => {
    const { owner, dispatch, read, runner } = await setup();
    // Once the runner says how the job ended, and once it is gone before it can.
    for (const isLost of [false, true]) {
      const { id } = await dispatch({ limits: { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 1 } });
      const job = await runner.claim("execute");
      await runner.started(job);
      await said(runner, job, 0, 0.42);
      await owner.call("executions.control", { params: { id }, body: { action } });
      await (isLost ? loseLease(job) : runner.finish(job, { outcome }));
      expect((await read(id)).execution).toMatchObject({ state: outcome, usage: USAGE });
      if (action === "cancel") continue;
      await owner.call("executions.control", { params: { id }, body: { action: "resume" } });
      const next = await runner.claim("execute");
      expect(next.limits.maxCostUsd).toBeCloseTo(0.58);
      await runner.finish(next, { outcome: "canceled" });
    }
  });

  it("shows an interrupted verification as not run, and still lets a person review", async () => {
    const { dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    await runner.checks(job, [check(0)]);
    await runner.finish(job);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const verify = await runner.claim("verify");
      await runner.checks(verify, [check(null)], "started");
      await loseLease(verify);
    }
    const { execution } = await read(id);
    expect(execution).toMatchObject({
      state: "ready",
      evidence: { automated_tests: "passed", independent: "skipped" },
    });
    expect(execution.flags).toContain("claims_unverified");
  });
});

describe("what the checks run", () => {
  const side = (test: string) => [{ name: "test", command: test }];
  const scripts = (base: string, head = base) => ({
    packages: [{ path: "package.json", base: side(base), head: side(head) }],
    isComplete: true,
  });
  async function checked(testCommand: string, patch: Partial<RunnerBody<"proposal">>) {
    const { dispatch, runner, read } = await setup(testCommand);
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    expect((await runner.propose(job, patch)).status).toBe(200);
    await runner.checks(job, [check(0)]);
    await runner.finish(job);
    const verify = await runner.claim("verify");
    await runner.checks(verify, [check(0)]);
    await runner.finish(verify);
    const { execution, verifications } = await read(id);
    const summaries = verifications.filter(({ source }) => source === "runner").map(({ summary }) => summary);
    return { flags: execution.flags, summaries };
  }

  it("is followed through the scripts the runner sends", async () => {
    const files = [file("scripts/check.mjs")];
    const changed = await checked("pnpm test", { files, packageScripts: scripts("node scripts/check.mjs") });
    expect(changed.flags).toContain("check_script_changed");
    expect(changed.summaries).toEqual(["Passed: Tests.", "Passed: Tests."]);
    const older = await checked("pnpm test", { files });
    expect(older.flags, "an older runner sends none").not.toContain("check_script_changed");
    expect(older.summaries).toEqual(["Passed: Tests.", "Passed: Tests."]);
  });

  it("is said to be unknown beside the results, without a warning", async () => {
    const { flags, summaries } = await checked("make test", { packageScripts: scripts("node --test") });
    expect(flags).not.toContain("check_script_changed");
    const said = 'Passed: Tests. HELIX does not know which files "make test" runs.';
    expect(summaries).toEqual([said, said]);
  });
});

describe("checks that a lost runner cut short", () => {
  /** Handed in, and lost in the middle of the automated tests. */
  async function interrupted() {
    const all = await setup();
    const { id } = await all.dispatch();
    const job = await all.runner.claim("execute");
    await all.runner.started(job);
    await all.runner.propose(job);
    await all.runner.checks(job, [check(null)], "started");
    await loseLease(job);
    const approve = (overrideFailingChecks = false) =>
      all.owner.call("executions.review", {
        params: { id },
        body: { decision: "approved", headSha: HEAD, note: "", overrideFailingChecks, redispatch: false },
      });
    return { ...all, id, approve };
  }

  it("are made up for by the same checks passing in a clean checkout", async () => {
    const { runner, read, id, approve } = await interrupted();
    const verify = await runner.claim("verify");
    await runner.checks(verify, [check(0)]);
    await runner.finish(verify);
    const { execution } = await read(id);
    expect(execution).toMatchObject({
      state: "ready",
      evidence: { automated_tests: "skipped", independent: "passed" },
    });
    expect(execution.flags).not.toContain("claims_unverified");
    expect((await approve()).execution).toMatchObject({ review: "approved" });
  });

  it("stay open when the clean checkout fails, until it was repeated and passed", async () => {
    const { owner, runner, read, id, approve } = await interrupted();
    const failing = await runner.claim("verify");
    await runner.checks(failing, [check(1)]);
    await runner.finish(failing);
    expect((await read(id)).execution.flags).toContain("claims_unverified");
    await expect(approve()).rejects.toMatchObject({ status: 409 });

    await owner.call("executions.reverify", { params: { id } });
    const again = await runner.claim("verify");
    await runner.checks(again, [check(0)]);
    await runner.finish(again);
    expect((await read(id)).execution.flags).not.toContain("claims_unverified");
    expect((await approve()).execution).toMatchObject({ review: "approved" });
  });

  it.each([
    ["failed before the change too", check(1, "failed")],
    ["was skipped", { ...check(null), status: "skipped" as const }],
  ])("stay open when a check in the clean checkout %s", async (_, other) => {
    const { runner, read, id, approve } = await interrupted();
    const verify = await runner.claim("verify");
    await runner.checks(verify, [{ ...check(0), name: "Lint", kind: "lint" }, other]);
    await runner.finish(verify);
    const { execution } = await read(id);
    expect(execution.evidence).toMatchObject({ automated_tests: "skipped", independent: "passed" });
    expect(execution.flags).toContain("claims_unverified");
    await expect(approve()).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ["failed", [check(1)]],
    ["skipped", []],
  ] as const)("are not the same as tests that %s", async (status, checks) => {
    const { owner, dispatch, runner, read } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await runner.propose(job);
    await runner.checks(job, [...checks]);
    await runner.finish(job);
    const verify = await runner.claim("verify");
    await runner.checks(verify, [check(0)]);
    await runner.finish(verify);
    const { execution } = await read(id);
    expect(execution.evidence).toMatchObject({ automated_tests: status, independent: "passed" });
    expect(execution.flags).toContain("claims_unverified");
    const body = { decision: "approved" as const, headSha: HEAD, note: "", overrideFailingChecks: false };
    await expect(
      owner.call("executions.review", { params: { id }, body: { ...body, redispatch: false } }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("wait for their own runner by name, and a person can go on without them", async () => {
    const { owner, runner, read, id } = await interrupted();
    const activity = async () => (await read(id)).execution.currentActivity;
    const lastSeen = (ago: number) =>
      server.ctx.db
        .update(schema.runners)
        .set({ lastSeenAt: new Date(Date.now() - ago) })
        .where(eq(schema.runners.id, runner.id));
    await lastSeen(0);
    await loseLease(await runner.claim("verify"));
    expect(await activity()).toBe("Waiting for Build box to run the checks in a clean checkout");
    // The lease ends before HELIX calls the runner offline, so the text has to follow.
    await lastSeen(120_000);
    await announceOfflineRunners(server.ctx, new Map());
    expect(await activity()).toBe("Waiting for Build box, which is offline");
    await lastSeen(0);
    await loseLease(await runner.claim("verify"));
    await lastSeen(120_000);
    await announceOfflineRunners(server.ctx, new Map());
    await runner.hello();
    expect(await activity()).toBe("Waiting for Build box to run the checks in a clean checkout");

    await lastSeen(120_000);
    await owner.call("executions.control", { params: { id }, body: { action: "cancel" } });
    expect((await read(id)).execution).toMatchObject({
      state: "ready",
      currentActivity: null,
      evidence: { independent: "skipped" },
    });
    await runner.hello();
    expect((await runner.send("claim", { waitSeconds: 0 })).body.job, "nothing is left to check").toBeNull();
  });
});

describe("claiming", () => {
  it("gives one job to exactly one of two runners asking at once", async () => {
    const { owner, dispatch, runner } = await setup();
    const other = await addRunner(owner, "Second box");
    await dispatch();
    const claims = await Promise.all([runner, other].map((r) => r.send("claim", { waitSeconds: 0 })));
    expect(claims.filter(({ body }) => body.job !== null)).toHaveLength(1);
  });

  it("respects the runner's concurrency, environment, agents and an explicit choice of runner", async () => {
    const { owner, dispatch, runner, project } = await setup();
    const other = await addRunner(owner, "Second box");
    await dispatch({ runnerId: other.id });
    expect((await runner.send("claim", { waitSeconds: 0 })).body.job).toBeNull();
    await other.claim("execute");

    const second = await owner.call("issues.create", { body: { projectId: project.id, title: "Another" } });
    await dispatch({ issueId: second.id });
    expect(
      (await other.send("claim", { waitSeconds: 0 })).body.job,
      "busy with one job, and one is its limit",
    ).toBeNull();
    await runner.hello("codex");
    expect((await runner.send("claim", { waitSeconds: 0 })).body.job, "has another agent").toBeNull();
    await runner.hello();
    await runner.claim("execute");
  });

  it("hands out approved work next to an agent that takes the only place", async () => {
    const { owner, dispatch, runner, project } = await setup();
    const { id } = await dispatch();
    await runner.claim("execute");
    const second = await owner.call("issues.create", { body: { projectId: project.id, title: "Another" } });
    await dispatch({ issueId: second.id });
    const add = (kind: "push" | "merge" | "verify") =>
      server.ctx.db.insert(schema.runnerJobs).values({
        id: createId("job"),
        workspaceId: owner.workspaceId,
        executionId: id,
        kind,
        environment: "local",
        payload: kind === "merge" ? { pullRequestId: "pr", method: "merge", message: "Merge" } : {},
      });
    await server.ctx.db
      .update(schema.executions)
      .set({ headSha: "b".repeat(40), baseSha: "a".repeat(40) })
      .where(eq(schema.executions.id, id));
    await add("verify");
    await add("push");
    await add("merge");
    const claim = async (body: object = {}) => (await runner.send("claim", { waitSeconds: 0, ...body })).body.job;
    expect(await claim({ kinds: ["execute", "verify"] }), "the place for agents is taken").toBeNull();
    const push = await claim({ kinds: ["push", "merge"] });
    expect(push).toMatchObject({ kind: "push" });
    expect(await claim(), "one short job at a time").toBeNull();
    const { tables } = await owner.call("sync.bootstrap");
    expect(tables.runners).toMatchObject([{ activeCount: 1 }]);
  });

  it("passes a run on when a machine does not have the folder, and fails it only when none has", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const other = await addRunner(owner, "Second box");
    const { id } = await dispatch();
    const no = {
      outcome: "declined",
      failureReason: "setup_failed",
      failureDetail: "This runner does not allow it.",
    } as const;
    const first = await runner.claim("execute");
    await runner.finish(first, no);
    expect((await read(id)).execution).toMatchObject({ state: "queued", runnerId: null });
    expect((await runner.send("claim", { waitSeconds: 0 })).body.job, "is not asked twice").toBeNull();
    const second = await other.claim("execute");
    expect((await jobRow(second.jobId)).attempts, "being asked is not an attempt").toBe(1);
    await other.finish(second, no);
    expect((await read(id)).execution).toMatchObject({ state: "failed", failureReason: "setup_failed" });

    // Someone who chose a machine wants to know that it cannot, not see the work go elsewhere.
    const chosen = await dispatch({ runnerId: runner.id });
    await runner.finish(await runner.claim("execute"), no);
    expect((await read(chosen.id)).execution).toMatchObject({ state: "failed" });
  });

  it("asks a runner again after it was restarted, or when nobody else is left", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const other = await addRunner(owner, "Second box");
    const no = { outcome: "declined", failureReason: "setup_failed", failureDetail: "Not allowed here." } as const;
    const nothing = async () => expect((await runner.send("claim", { waitSeconds: 0 })).body.job).toBeNull();
    await dispatch();
    await runner.finish(await runner.claim("execute"), no);
    await runner.hello();
    await nothing();
    // Started with another folder allowed, perhaps.
    await runner.hello("claude_code", true);
    await runner.finish(await runner.claim("execute"), no);
    await nothing();

    await owner.call("runners.delete", { params: { id: other.id } });
    await runner.hello();
    const last = await runner.claim("execute");
    await runner.finish(last, no);
    expect((await read(last.executionId)).execution).toMatchObject({
      state: "failed",
      failureReason: "setup_failed",
      failureDetail: "Not allowed here.",
    });
  });

  it("wakes a waiting claim as soon as there is work", async () => {
    const { dispatch, runner } = await setup();
    const waiting = runner.send("claim", { waitSeconds: 30 });
    // Only a wake-up can answer this in time: nothing was queued when the claim arrived, and polls are seconds apart.
    await new Promise((resolve) => setImmediate(resolve));
    const { id } = await dispatch();
    expect((await waiting).body.job.executionId).toBe(id);
  }, 20_000);

  it("keeps workspaces apart", async () => {
    const mine = await setup();
    const theirs = await setup();
    const { id } = await mine.dispatch();
    expect((await theirs.runner.send("claim", { waitSeconds: 0 })).body.job).toBeNull();
    const job = await mine.runner.claim("execute");
    // Even with the right job and lease, a runner of another workspace finds nothing.
    for (const response of [
      await theirs.runner.on(job, "heartbeat", {}),
      await theirs.runner.started(job),
      await theirs.runner.propose(job),
    ])
      expect(response.status).toBe(404);
    expect((await mine.read(id)).execution.state).toBe("preparing");
  });

  it("tells a runner that only checks the connection who it is, without calling it online", async () => {
    const owner = await server.workspace();
    const { runner, secret } = await owner.call("runners.create", { body: { name: "Laptop", environment: "local" } });
    const { status, body } = await new FakeRunner(runner.id, secret).send("hello", {
      checking: true,
      version: "1.0.0",
      platform: "linux",
      capabilities: [{ kind: "codex", available: true, version: "2.0", note: null }],
      maxConcurrency: 1,
    });
    expect({ status, name: body.name }).toEqual({ status: 200, name: "Laptop" });
    const [row] = (await owner.call("sync.bootstrap")).tables.runners;
    expect(row).toMatchObject({ online: false, lastSeenAt: null, capabilities: [] });
  });

  it("accepts only runner tokens, and not for long after one is removed", async () => {
    const { owner, dispatch, read, runner } = await setup();
    const { secret } = await owner.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.read"], expiresInDays: 30 },
    });
    expect((await new FakeRunner("", secret).hello()).status).toBe(401);
    expect((await new FakeRunner("", `${runner.secret}x`).hello()).status).toBe(401);

    const { id } = await dispatch();
    const job = await runner.claim("execute");
    // The agent's own token opens the MCP server and nothing else.
    expect((await new FakeRunner("", job.credentials.mcpToken as string).hello()).status).toBe(401);
    await owner.call("runners.delete", { params: { id: runner.id } });
    expect((await runner.on(job, "heartbeat", {})).status).toBe(401);
    expect((await read(id)).execution.state, "any other runner can still do it").toBe("queued");
  });
});

describe("events", () => {
  const running = async () => {
    const all = await setup();
    const { id } = await all.dispatch();
    const job = await all.runner.claim("execute");
    await all.runner.started(job);
    return { ...all, id, job };
  };

  it("stores a batch sent twice once, and announces only what is new", async () => {
    const { owner, runner, id, job } = await running();
    const heard: string[] = [];
    const stop = await server.ctx.handle.listen(EXECUTION_CHANNEL, (message) => void heard.push(message));
    await runner.events(job, [0, 1, 2]);
    await runner.events(job, [0, 1, 2]);
    await runner.events(job, [2, 3]);
    // A database server tells it over another connection, in order, but not before the request is answered.
    await expect.poll(() => heard).toEqual([`${id}:0:2`, `${id}:3:3`]);
    await stop();
    const { events, hasMore } = await owner.call("executions.events", { params: { id }, query: { limit: 3 } });
    expect(events.map(({ seq }) => seq)).toEqual([0, 1, 2]);
    expect(hasMore).toBe(true);
  });

  it("tells a busy runner at once that someone stopped its run", async () => {
    const { owner, runner, id, job } = await running();
    expect((await runner.events(job, [0])).body).toEqual({ ok: true, control: "continue" });
    await owner.call("executions.control", { params: { id }, body: { action: "cancel" } });
    expect((await runner.events(job, [1])).body).toEqual({ ok: true, control: "cancel" });
  });

  it("redacts credentials that slipped past the runner", async () => {
    const { owner, runner, id, job } = await running();
    const token = `ghp_${"a1B2".repeat(9)}`;
    await runner.on(job, "events", {
      events: [
        {
          seq: 0,
          kind: "command",
          level: "info",
          title: `git push https://x:${token}@github.com/acme/shop`,
          detail: `Authorization: Bearer ${token}`,
          data: { env: { API_KEY: "short", nested: [token] } },
          at: "not a date",
        },
      ],
      activity: `Using ${token}`,
      sessionRef: null,
    });
    const { events } = await owner.call("executions.events", { params: { id } });
    const { execution } = await owner.call("executions.get", { params: { id } });
    expect(JSON.stringify([events, execution])).not.toContain(token);
    expect(events[0]?.data).toEqual({ env: { API_KEY: "[redacted]", nested: ["[redacted]"] } });
  });

  it("syncs the execution only when what it is doing changes", async () => {
    const { owner, runner, id, job } = await running();
    const updates = async () =>
      (await syncChanges(owner)).filter(
        (change) => change.collection === "executions" && change.op === "upsert" && change.id === id,
      ).length;
    const before = await updates();
    await runner.events(job, [0], { activity: "Running tests" });
    await runner.events(job, [1], { activity: "Running tests" });
    await runner.events(job, [2], { activity: null });
    expect(await updates()).toBe(before + 1);
  });
});

describe("presence", () => {
  it("tells clients once that a runner went quiet, and again when it is back", async () => {
    const { owner, runner } = await setup();
    const seen = async () =>
      (await syncChanges(owner)).flatMap((change) =>
        change.collection === "runners" && change.op === "upsert" ? [(change.data as Runner).online] : [],
      );
    const before = (await seen()).length;
    await server.ctx.db
      .update(schema.runners)
      .set({ lastSeenAt: new Date(Date.now() - 120_000) })
      .where(eq(schema.runners.id, runner.id));
    const told = new Map<string, number>();
    await announceOfflineRunners(server.ctx, told);
    await announceOfflineRunners(server.ctx, told);
    expect((await seen()).slice(before)).toEqual([false]);
    await runner.send("claim", { waitSeconds: 0 });
    expect((await seen()).slice(before)).toEqual([false, true]);
  });
});

const noticesOf = (id: string) =>
  server.ctx.db
    .select({ title: schema.notifications.title, userId: schema.notifications.userId })
    .from(schema.notifications)
    .where(eq(schema.notifications.subjectId, id));
const logOf = (id: string) =>
  server.ctx.db
    .select({ title: schema.executionEvents.title, detail: schema.executionEvents.detail })
    .from(schema.executionEvents)
    .where(eq(schema.executionEvents.executionId, id))
    .orderBy(schema.executionEvents.seq);

describe("work that a run left unfinished", () => {
  const commits = [{ sha: HEAD, message: "Half", author: "HELIX Agent", committedAt: new Date(0).toISOString() }];
  const unfinished = { headSha: HEAD, commits, files: [file("src/cart.ts"), file(".env")] };
  const stopped = {
    outcome: "failed",
    failureReason: "timeout",
    failureDetail: "The agent was stopped after 30 minutes.",
    unfinished,
  } as const;
  const begin = async (patch: Partial<BodyOf<"executions.dispatch">> = {}) => {
    const all = await setup();
    const { id } = await all.dispatch({ instructions: "Mind the tax.", ...patch });
    const job = await all.runner.claim("execute");
    await all.runner.started(job);
    await all.runner.events(job, [0], { sessionRef: "session-1" });
    return { ...all, id, job };
  };

  it("is shown on the failed run, and is no proposal", async () => {
    const permissions = { ...DEFAULT_AGENT_PERMISSIONS, allowedPaths: ["src/**"] };
    const { owner, read, runner, id, job } = await begin({ permissions });
    expect((await runner.finish(job, stopped)).status).toBe(200);
    // The answer to the first attempt was lost.
    expect((await runner.finish(job, stopped)).status).toBe(200);
    const { execution, commits: stored } = await read(id);
    expect(execution).toMatchObject({
      state: "failed",
      failureReason: "timeout",
      headSha: HEAD,
      filesChanged: 2,
      additions: 2,
      review: null,
    });
    expect(hasUnfinishedWork(execution)).toBe(true);
    expect(execution.flags, "the same look at the files as for a proposal").toContain("out_of_scope");
    expect(Object.values(execution.evidence).filter(Boolean)).toEqual([]);
    expect(stored).toHaveLength(1);
    expect(await owner.call("executions.files", { params: { id } })).toHaveLength(2);
    for (const attempt of [
      () =>
        owner.call("executions.review", { params: { id }, body: { decision: "approved", headSha: HEAD, note: "" } }),
      () => owner.call("executions.reverify", { params: { id } }),
      () => owner.call("executions.deliver", { params: { id }, body: { headSha: HEAD, draft: false } }),
    ])
      await expect(attempt()).rejects.toMatchObject({ status: 409 });
  });

  it("is where the next run goes on, with the same session, and can turn out to be complete", async () => {
    const { owner, dispatch, read, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const next = await dispatch({ previousExecutionId: id, instructions: "Mind the tax." });
    const second = await runner.claim("execute");
    expect(second.resume).toEqual({ sessionRef: "session-1", baseSha: BASE, headSha: HEAD });
    expect(second.prompt).toContain("which ended as: The time limit was reached.");
    expect(second.prompt).toContain("That work is unfinished: no check ran on it and nobody reviewed it.");
    expect(second.prompt).toMatch(/source="why the previous run ended">\nThe agent was stopped after 30 minutes/);
    await runner.started(second);
    // Nobody has checked this commit so far, so HELIX's checks and a person decide whether the agent is right.
    await runner.propose(second, { agentSummary: "Nothing is missing.", agentClaimsSuccess: true });
    expect((await read(next.id)).execution).toMatchObject({ state: "verifying", headSha: HEAD, filesChanged: 1 });
    await runner.checks(second, [check(0)]);
    await runner.finish(second);
    const verify = await runner.claim("verify");
    await runner.checks(verify, [check(0)]);
    await runner.finish(verify);
    expect((await read(next.id)).execution).toMatchObject({ state: "ready", headSha: HEAD });
    const approve = { decision: "approved", headSha: HEAD, note: "" } as const;
    await owner.call("executions.review", { params: { id: next.id }, body: approve });
    expect((await read(next.id)).execution.review).toBe("approved");
  });

  it("is no proposal when the agent changes nothing and says that it is not done", async () => {
    const { dispatch, read, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const next = await dispatch({ previousExecutionId: id });
    const second = await runner.claim("execute");
    await runner.started(second);
    await runner.propose(second, { agentSummary: "Which tax rate applies?", agentClaimsSuccess: false });
    expect((await read(next.id)).execution).toMatchObject({ state: "failed", failureReason: "needs_answer" });
    // The answer may be that it is fine as it is. That work was never judged either.
    await runner.finish(second);
    const answered = await dispatch({ previousExecutionId: next.id, instructions: "It is right already." });
    const third = await runner.claim("execute");
    await runner.started(third);
    await runner.propose(third);
    expect((await read(answered.id)).execution.state).toBe("verifying");
  });

  it("outlives runs that went on from it and ended before they added anything", async () => {
    const { owner, dispatch, read, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const failed = await dispatch({ previousExecutionId: id, instructions: "Also mind the discount." });
    const second = await runner.claim("execute");
    await runner.started(second);
    await runner.finish(second, { outcome: "failed", failureReason: "setup_failed", failureDetail: "No space left." });
    expect((await read(failed.id)).execution).toMatchObject({ state: "failed", headSha: null });
    const canceled = await dispatch({ previousExecutionId: failed.id });
    await owner.call("executions.control", { params: { id: canceled.id }, body: { action: "cancel" } });

    const last = await dispatch({ previousExecutionId: canceled.id });
    const third = await runner.claim("execute");
    expect(third.executionId).toBe(last.id);
    expect(third.resume).toEqual({ sessionRef: "session-1", baseSha: BASE, headSha: HEAD });
    const { number } = (await read(id)).execution;
    expect(third.prompt).toContain(`This follows run #${number}, which ended as: The time limit was reached.`);
    expect(third.prompt).toContain(`Run #${number + 1} followed it and left nothing: `);
    expect(third.prompt).toContain("No space left.");
    expect(third.prompt).toContain("Mind the tax.\n\nAlso mind the discount.");
  });

  it("is not picked up again after a run that started over, or for a new session after a crash", async () => {
    const { dispatch, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const crash = { outcome: "failed", failureReason: "agent_error", failureDetail: "Overloaded." } as const;
    const crashed = await dispatch({ previousExecutionId: id });
    const second = await runner.claim("execute");
    await runner.started(second);
    await runner.finish(second, crash);
    const over = await dispatch({ previousExecutionId: crashed.id, startOver: true });
    const third = await runner.claim("execute");
    expect(third.resume).toBeNull();
    await runner.started(third);
    await runner.finish(third, crash);
    await dispatch({ previousExecutionId: over.id });
    const fourth = await runner.claim("execute");
    expect(fourth.resume, "a person left that work behind").toBeNull();
    await runner.started(fourth);
    await runner.finish(fourth, crash);
    // What "Continue from run 1" sends on the page of the run that had started over.
    await dispatch({ previousExecutionId: over.id, goOn: true });
    const asked = await runner.claim("execute");
    expect(asked.resume).toEqual({ sessionRef: null, baseSha: BASE, headSha: HEAD });
    expect(asked.prompt).toContain("Overloaded.");
    await runner.started(asked);
    await runner.finish(asked, crash);
    await dispatch({ previousExecutionId: crashed.id });
    expect((await runner.claim("execute")).resume).toEqual({ sessionRef: null, baseSha: BASE, headSha: HEAD });
  });

  it("waits for its runner again when the run is paused before it began", async () => {
    const { owner, dispatch, read, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const other = await addRunner(owner, "Other box");
    const control = (run: string, action: "pause" | "resume") =>
      owner.call("executions.control", { params: { id: run }, body: { action } });
    const next = await dispatch({ previousExecutionId: id });
    await control(next.id, "pause");
    await control(next.id, "resume");
    expect((await other.send("claim", { waitSeconds: 0 })).body.job).toBeNull();
    const second = await runner.claim("execute");
    expect(second.resume).toEqual({ sessionRef: "session-1", baseSha: BASE, headSha: HEAD });
    await runner.started(second);
    await runner.propose(second);
    expect((await read(next.id)).execution.state, "still work that nobody judged").toBe("verifying");
  });

  it("is not taken for granted elsewhere once its runner was removed", async () => {
    const { owner, dispatch, read, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    const other = await addRunner(owner, "Other box");
    const control = (run: string, action: "pause" | "resume" | "cancel") =>
      owner.call("executions.control", { params: { id: run }, body: { action } });
    const next = await dispatch({ previousExecutionId: id });
    await control(next.id, "pause");
    await owner.call("runners.delete", { params: { id: runner.id } });
    await expect(control(next.id, "resume")).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(
        /only on a runner that was removed\. Cancel it, then run it again to start from main/,
      ),
    });
    expect((await read(next.id)).execution.state).toBe("paused");

    await control(next.id, "cancel");
    await dispatch({ previousExecutionId: next.id });
    const second = await other.claim("execute");
    expect(second.resume).toBeNull();
    expect(second.prompt).toContain("The working copy does not contain any changes from that run.");
  });

  it("is kept from a resumed run that failed before its agent started again", async () => {
    const { owner, read, runner, id, job } = await begin();
    const control = (action: "pause" | "resume") =>
      owner.call("executions.control", { params: { id }, body: { action } });
    await control("pause");
    await runner.finish(job, { outcome: "paused" });
    await control("resume");
    const again = await runner.claim("execute");
    expect((await read(id)).execution.state).toBe("preparing");
    await runner.finish(again, { ...stopped, failureReason: "internal" });
    expect(hasUnfinishedWork((await read(id)).execution)).toBe(true);
  });

  it("is left alone when somebody wants to start over", async () => {
    const { dispatch, runner, id, job } = await begin();
    await runner.finish(job, stopped);
    await dispatch({ previousExecutionId: id, startOver: true });
    const second = await runner.claim("execute");
    expect(second.resume).toBeNull();
    expect(second.prompt).toContain("The working copy does not contain any changes from that run.");
  });

  it("gets a new session when the old one went in circles, and keeps what was said before", async () => {
    const { dispatch, runner, id, job } = await begin();
    await runner.finish(job, { ...stopped, failureReason: "loop_detected" });
    await dispatch({ previousExecutionId: id, instructions: "Try the other file." });
    const second = await runner.claim("execute");
    expect(second.resume).toEqual({ sessionRef: null, baseSha: BASE, headSha: HEAD });
    expect(second.prompt).toContain("Mind the tax.");
  });

  it.each([
    ["the agent did what it may not do", { failureReason: "policy_violation" as const }, {}],
    ["the run was only allowed to look", {}, { permissions: { ...DEFAULT_AGENT_PERMISSIONS, editFiles: false } }],
  ])("is not taken when %s", async (_, end, patch) => {
    const { read, runner, id, job } = await begin(patch);
    await runner.finish(job, { ...stopped, ...end });
    expect((await read(id)).execution).toMatchObject({ state: "failed", headSha: null, filesChanged: 0 });
  });

  it("is not taken from a run that a person canceled", async () => {
    const { owner, read, runner, id, job } = await begin();
    await owner.call("executions.control", { params: { id }, body: { action: "cancel" } });
    await runner.finish(job, stopped);
    expect((await read(id)).execution).toMatchObject({ state: "canceled", headSha: null });
  });

  it("is looked for on the machine of a runner that is lost for good", async () => {
    const { read, runner, id, job } = await begin();
    await loseLease(job);
    for (let attempt = 2; attempt <= 3; attempt++) {
      const again = await runner.claim("execute");
      await runner.started(again);
      await loseLease(again);
    }
    const { execution } = await read(id);
    expect(execution).toMatchObject({ state: "failed", failureReason: "runner_lost", headSha: null });
    expect(execution.failureDetail).toContain(`it is on the machine of Build box, in ${id} under "work"`);
  });
});

it("goes back to the machine a person chose when it is paused before it began", async () => {
  const { owner, dispatch, runner } = await setup();
  const other = await addRunner(owner, "Other box");
  const { id } = await dispatch({ runnerId: runner.id });
  for (const action of ["pause", "resume", "pause", "resume"] as const)
    await owner.call("executions.control", { params: { id }, body: { action } });
  expect((await other.send("claim", { waitSeconds: 0 })).body.job).toBeNull();
  expect((await runner.claim("execute")).executionId).toBe(id);
});

describe("a run whose runner was stopped", () => {
  const REASON = "The runner was stopped. The run goes on once it is back.";
  const stop = async () => {
    const all = await setup();
    const { id } = await all.dispatch();
    const job = await all.runner.claim("execute");
    await all.runner.started(job);
    await all.runner.events(job, [0], { sessionRef: "session-1" });
    await all.runner.finish(job, { outcome: "paused", failureDetail: REASON });
    return { ...all, id };
  };
  const control = (owner: Client, id: string, action: "pause" | "resume" | "cancel") =>
    owner.call("executions.control", { params: { id }, body: { action } });

  it("says why it is paused, tells who sent it once, and goes on when that runner starts again", async () => {
    const { owner, read, runner, id } = await stop();
    expect((await read(id)).execution).toMatchObject({ state: "paused", currentActivity: REASON });
    expect((await logOf(id)).at(-1)).toEqual({ title: "Paused", detail: REASON });
    const told = [{ title: "HEL-1 is paused, because Build box was stopped", userId: owner.userId }];
    expect(await noticesOf(id)).toEqual(told);

    // Neither another runner nor a hello in between is the return of this one.
    const other = await addRunner(owner, "Other box");
    await other.hello("claude_code", true);
    await runner.hello();
    expect((await read(id)).execution.state).toBe("paused");

    await runner.hello("claude_code", true);
    expect((await read(id)).execution.state).toBe("queued");
    expect((await logOf(id)).at(-1)?.title).toBe("Going on, because Build box is back");
    expect((await runner.claim("execute")).resume).toEqual({ sessionRef: "session-1", baseSha: BASE, headSha: null });
    expect(await noticesOf(id)).toEqual(told);
  });

  const LIMITS = { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 2, maxTurns: 30 };
  const stopWith = async (limits: Partial<typeof LIMITS>, usage: RunnerBody<"finish">["usage"]) => {
    const all = await setup();
    const { id } = await all.dispatch({ limits: { ...DEFAULT_EXECUTION_LIMITS, ...limits } });
    const job = await all.runner.claim("execute");
    await all.runner.started(job);
    await all.runner.finish(job, { outcome: "paused", failureDetail: REASON, usage });
    await all.runner.hello("claude_code", true);
    return { ...all, id };
  };
  // What Claude Code has told when it is stopped halfway.
  const HALFWAY = { ...USAGE, costUsd: null, turns: 25 };

  it.each([
    ["spending", LIMITS, HALFWAY],
    ["turn", { maxTurns: 30 }, { ...HALFWAY, turns: null }],
  ])("waits for a person when nobody knows how much of the %s limit was used", async (limit, limits, usage) => {
    const { owner, read, runner, id } = await stopWith(limits, usage);
    const why = `The runner was stopped. HELIX does not go on by itself, because it cannot know how much of the ${limit} limit was used. Resume the run to go on.`;
    expect((await read(id)).execution).toMatchObject({ state: "paused", currentActivity: why });
    expect((await logOf(id)).at(-1)).toEqual({ title: "Paused", detail: why });
    expect(await noticesOf(id)).toHaveLength(1);
    await control(owner, id, "resume");
    await runner.claim("execute");
  });

  it("goes on by itself with what is left when it is known, and counts nothing twice", async () => {
    const { read, runner, id } = await stopWith({ maxTurns: 30 }, HALFWAY);
    const second = await runner.claim("execute");
    expect(second.limits.maxTurns).toBe(5);
    await runner.started(second);
    const interim = { ...HALFWAY, turns: 4, interim: true };
    const event = { kind: "usage" as const, level: "info" as const, title: "So far", detail: null };
    await runner.on(second, "events", {
      events: [{ seq: 0, ...event, data: interim, at: new Date().toISOString() }],
      activity: null,
      sessionRef: null,
    });
    // The final word is smaller than what was counted on the way, and it is the one that holds.
    await runner.propose(second, { usage: { ...USAGE, turns: 3 } });
    await runner.finish(second, { usage: { ...USAGE, turns: 3 } });
    expect((await read(id)).execution.usage).toMatchObject({ turns: 28, inputTokens: 2400, costUsd: 0.42 });
  });

  it("goes on by itself when no agent had been started, or its use is known", async () => {
    const early = await stopWith(LIMITS, null);
    expect((await early.read(early.id)).execution.state).toBe("queued");
    const known = await stopWith(LIMITS, USAGE);
    expect((await known.read(known.id)).execution.state).toBe("queued");
    expect((await known.runner.claim("execute")).limits).toMatchObject({ maxCostUsd: 1.58, maxTurns: 26 });
  });

  it("stays as a person left it", async () => {
    const canceled = await stop();
    await control(canceled.owner, canceled.id, "cancel");
    await canceled.runner.hello("claude_code", true);
    expect((await canceled.read(canceled.id)).execution.state).toBe("canceled");

    const paused = await stop();
    await control(paused.owner, paused.id, "resume");
    await control(paused.owner, paused.id, "pause");
    await paused.runner.hello("claude_code", true);
    expect((await paused.read(paused.id)).execution).toMatchObject({ state: "paused", currentActivity: null });

    const { owner, dispatch, read, runner } = await setup();
    const { id } = await dispatch();
    const job = await runner.claim("execute");
    await runner.started(job);
    await control(owner, id, "pause");
    await runner.finish(job, { outcome: "paused", failureDetail: REASON });
    await runner.hello("claude_code", true);
    expect((await read(id)).execution).toMatchObject({ state: "paused", currentActivity: null });
    expect(await noticesOf(id)).toEqual([]);
  });
});
