import {
  type AgentPermissions,
  type BodyOf,
  type ChangedFile,
  type CheckResult,
  createId,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  RUNNER_PREFIX,
  type RunnerJob,
} from "@helix/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/kernel/crypto.ts";
import { expireLeases } from "../src/services/runner-jobs.ts";
import { Client, schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const FILE: ChangedFile = {
  path: "src/cart.ts",
  oldPath: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
  isTest: false,
  outOfScope: false,
  patch: "@@ -1 +1 @@\n-old\n+new",
  truncated: false,
};
const checked = (exitCode: number): CheckResult => ({
  name: "Tests",
  kind: "test",
  command: "pnpm test",
  status: exitCode === 0 ? "passed" : "failed",
  exitCode,
  durationMs: 10,
  output: null,
  baseline: null,
});

type Dispatch = Partial<BodyOf<"executions.dispatch">>;

async function setup() {
  const owner = await server.workspace();
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  const repository = await owner.call("repositories.create", {
    params: { id: project.id },
    body: {
      provider: "local",
      name: "shop",
      location: "/srv/shop",
      defaultBranch: "main",
      config: { ...DEFAULT_REPOSITORY_CONFIG, testCommand: "pnpm test" },
    },
  });
  const issue = await owner.call("issues.create", {
    body: { projectId: project.id, title: "Total is wrong, sometimes!", description: "Off by one cent." },
  });
  const agent = await owner.call("agents.create", { body: agentBody() });
  const { runner, secret } = await owner.call("runners.create", { body: { name: "Build box", environment: "local" } });

  const post = async (path: string, body: object) => {
    const response = await server.app.inject({
      method: "POST",
      url: `${RUNNER_PREFIX}${path}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: body,
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  await post("/hello", {
    version: "1.0.0",
    platform: "linux",
    capabilities: [{ kind: "claude_code", available: true, version: null, note: null }],
    maxConcurrency: 4,
  });

  const claim = async (): Promise<RunnerJob> => (await post("/claim", { waitSeconds: 0 })).job;
  const on = (job: RunnerJob, name: string, body: object = {}) =>
    post(`/jobs/${job.jobId}/${name}`, { leaseToken: job.leaseToken, ...body });
  const finish = (job: RunnerJob, outcome = "succeeded") =>
    on(job, "finish", { outcome, failureReason: null, failureDetail: null, mergeSha: null });
  const report = (job: RunnerJob, exitCode: number, headSha: string) =>
    on(job, "checks", { headSha, phase: "finished", checks: [checked(exitCode)], summary: "" });

  const dispatch = (patch: Dispatch = {}, by: Client = owner) =>
    by.call("executions.dispatch", {
      body: {
        issueId: issue.id,
        repositoryId: repository.id,
        agentId: agent.id,
        environment: "local",
        permissions: DEFAULT_AGENT_PERMISSIONS,
        limits: DEFAULT_EXECUTION_LIMITS,
        ...patch,
      },
    });
  const read = async (id: string) => (await owner.call("executions.get", { params: { id } })).execution;
  const control = (id: string, action: "pause" | "resume" | "cancel") =>
    owner.call("executions.control", { params: { id }, body: { action } });
  const review = (id: string, body: Partial<BodyOf<"executions.review">> = {}, by: Client = owner) =>
    by.call("executions.review", { params: { id }, body: { decision: "approved", headSha: HEAD, ...body } });

  /** Takes a run to the point where a person decides. */
  const toReady = async (patch: Dispatch = {}, exitCode = 0, headSha = HEAD) => {
    const { id } = await dispatch(patch);
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    await on(job, "proposal", {
      headSha,
      commits: [],
      files: [FILE],
      agentSummary: "Fixed.",
      agentClaimsSuccess: true,
      repeatedActions: false,
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    });
    await report(job, exitCode, headSha);
    await finish(job);
    const verify = await claim();
    await report(verify, exitCode, headSha);
    await finish(verify);
    expect((await read(id)).state).toBe("ready");
    return id;
  };
  return {
    owner,
    project,
    repository,
    issue,
    agent,
    runner,
    claim,
    on,
    finish,
    dispatch,
    read,
    control,
    review,
    toReady,
  };
}

function agentBody(patch: Partial<BodyOf<"agents.create">> = {}): BodyOf<"agents.create"> {
  return {
    name: "Claude",
    kind: "claude_code",
    model: null,
    command: [],
    instructions: "",
    permissions: DEFAULT_AGENT_PERMISSIONS,
    limits: DEFAULT_EXECUTION_LIMITS,
    enabled: true,
    ...patch,
  };
}

/** A token with full rights, but no person behind it. */
async function scripted(owner: Client): Promise<Client> {
  const { secret } = await owner.call("tokens.create", {
    body: { name: "Script", scopes: ["workspace.read", "executions.dispatch", "executions.review"], expiresInDays: 1 },
  });
  return new Client(server.app, { authorization: `Bearer ${secret}` }, "", owner.workspaceId);
}

describe("agents and runners", () => {
  it("lets admins manage agents, and members only use them", async () => {
    const { owner, agent, dispatch } = await setup();
    const member = await server.member(owner, "member");
    const viewer = await server.member(owner, "viewer");
    await expect(member.call("agents.create", { body: agentBody() })).rejects.toMatchObject({ status: 403 });
    await expect(dispatch({}, viewer)).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.call("agents.create", { body: agentBody({ kind: "command", command: [" "] }) }),
    ).rejects.toMatchObject({ status: 400, fields: { command: "Enter a command" } });
    const renamed = await owner.call("agents.update", { params: { id: agent.id }, body: { name: "Claude 2" } });
    expect(renamed).toMatchObject({ name: "Claude 2", kind: "claude_code" });
    const { items } = await owner.call("audit.list");
    expect(items.map(({ action }) => action)).toEqual(expect.arrayContaining(["agent.created", "agent.updated"]));
  });

  it("keeps an agent whose work is on record, and removes one without any", async () => {
    const { owner, agent, dispatch } = await setup();
    const spare = await owner.call("agents.create", { body: agentBody({ name: "Spare" }) });
    await owner.call("agents.delete", { params: { id: spare.id } });
    await dispatch();
    await expect(owner.call("agents.delete", { params: { id: agent.id } })).rejects.toMatchObject({ status: 409 });
  });

  it("shows a runner's secret once and stores only its hash", async () => {
    const { owner } = await setup();
    const { runner, secret } = await owner.call("runners.create", { body: { name: "Laptop", environment: "local" } });
    expect(secret).toMatch(/^hlx_run_/);
    expect(runner).toMatchObject({ online: false, activeCount: 0 });
    const [token] = await server.ctx.db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.tokenHash, sha256(secret)));
    expect(token).toMatchObject({ kind: "runner", scopes: [] });
    expect(JSON.stringify(await owner.call("sync.bootstrap"))).not.toContain(secret);
  });
});

describe("dispatch", () => {
  it("freezes the brief, names the branch and says what it is waiting for", async () => {
    const { owner, agent, dispatch, read, issue, runner } = await setup();
    const first = await dispatch({ instructions: "Look at rounding." });
    expect(first).toMatchObject({ number: 1, state: "queued", headBranch: "helix/hel-1-total-is-wrong-sometimes-1" });
    expect(first.currentActivity).toBe("Waiting for a local runner");
    await owner.call("agents.update", { params: { id: agent.id }, body: { instructions: "Changed later" } });
    const [row] = await server.ctx.db.select().from(schema.executions).where(eq(schema.executions.id, first.id));
    expect(row?.prompt).toContain("Look at rounding.");
    expect(row?.prompt).not.toContain("Changed later");
    expect((await owner.call("issues.get", { params: { id: issue.id } })).latestExecutionId).toBe(first.id);

    await owner.call("executions.control", { params: { id: first.id }, body: { action: "cancel" } });
    await server.ctx.db.update(schema.runners).set({ lastSeenAt: null }).where(eq(schema.runners.id, runner.id));
    const second = await dispatch();
    expect(second.number).toBe(2);
    expect((await read(second.id)).currentActivity).toMatch(/^Waiting for a local runner with .+\. None was online/);
  });

  it("allows one active run per issue and agent, even when two are asked for at once", async () => {
    const { dispatch, control } = await setup();
    const results = await Promise.allSettled([dispatch(), dispatch()]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409 });
    const started = results.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>;
    await control(started.value.id, "cancel");
    expect((await dispatch()).state).toBe("queued");
  });

  it("refuses what does not fit together", async () => {
    const { owner, dispatch, agent, runner } = await setup();
    const other = await owner.call("projects.create", { body: { key: "OPS", name: "Ops" } });
    const foreign = await owner.call("repositories.create", {
      params: { id: other.id },
      body: {
        provider: "local",
        name: "ops",
        location: "/srv/ops",
        defaultBranch: "main",
        config: DEFAULT_REPOSITORY_CONFIG,
      },
    });
    const permissions: AgentPermissions = { ...DEFAULT_AGENT_PERMISSIONS, openPullRequest: true };
    await expect(dispatch({ repositoryId: foreign.id })).rejects.toMatchObject({ status: 400 });
    await expect(dispatch({ permissions })).rejects.toMatchObject({ status: 400 });
    await expect(dispatch({ environment: "cloud", runnerId: runner.id })).rejects.toMatchObject({ status: 400 });
    await expect(dispatch({ baseBranch: "--upload-pack=x" })).rejects.toMatchObject({ status: 400 });
    await owner.call("agents.update", { params: { id: agent.id }, body: { enabled: false } });
    await expect(dispatch()).rejects.toMatchObject({ status: 400, fields: { agentId: "Turned off" } });
  });

  it("does not see anything of another workspace", async () => {
    const mine = await setup();
    const theirs = await setup();
    for (const patch of [
      { issueId: mine.issue.id },
      { repositoryId: mine.repository.id },
      { agentId: mine.agent.id },
      { runnerId: mine.runner.id },
    ])
      await expect(theirs.dispatch(patch)).rejects.toMatchObject({ status: 404 });
    const { id } = await mine.dispatch();
    const stranger = theirs.owner;
    const params = { id };
    await expect(stranger.call("executions.get", { params })).rejects.toMatchObject({ status: 404 });
    await expect(stranger.call("executions.events", { params })).rejects.toMatchObject({ status: 404 });
    await expect(stranger.call("executions.files", { params })).rejects.toMatchObject({ status: 404 });
    await expect(stranger.call("executions.control", { params, body: { action: "cancel" } })).rejects.toMatchObject({
      status: 404,
    });
    await expect(stranger.call("agents.delete", { params: { id: mine.agent.id } })).rejects.toMatchObject({
      status: 404,
    });
    await expect(stranger.call("runners.delete", { params: { id: mine.runner.id } })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("pause, resume and cancel", () => {
  it("acts at once on a run nobody has claimed", async () => {
    const { dispatch, control, claim } = await setup();
    const { id } = await dispatch();
    expect((await control(id, "pause")).state).toBe("paused");
    expect(await claim()).toBeNull();
    await expect(control(id, "pause")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("paused"),
    });
    expect((await control(id, "resume")).state).toBe("queued");
    expect((await claim()).executionId).toBe(id);
  });

  it("asks a working runner to pause, then resumes with the agent's session", async () => {
    const { dispatch, control, claim, on, finish, read } = await setup();
    const { id } = await dispatch();
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    await on(job, "events", {
      events: [
        { seq: 0, kind: "log", level: "info", title: "Hi", detail: null, data: {}, at: new Date().toISOString() },
      ],
      activity: null,
      sessionRef: "session-1",
    });
    expect(await control(id, "pause")).toMatchObject({
      state: "running",
      currentActivity: "Waiting for the runner to pause",
    });
    expect(await on(job, "heartbeat")).toEqual({ control: "pause" });
    await finish(job, "paused");
    expect(await read(id)).toMatchObject({ state: "paused", currentActivity: null });
    await control(id, "resume");
    expect(await claim()).toMatchObject({ kind: "execute", resume: { sessionRef: "session-1", baseSha: BASE } });
  });

  it("cancels through the runner, and by itself when the runner never answers", async () => {
    const { dispatch, control, claim, on, finish, read } = await setup();
    const first = await dispatch();
    let job = await claim();
    await on(job, "started", { baseSha: BASE });
    await control(first.id, "cancel");
    expect(await on(job, "heartbeat")).toEqual({ control: "cancel" });
    // Whatever the runner reports now, the person's decision stands.
    await finish(job, "failed");
    expect((await read(first.id)).state).toBe("canceled");
    await expect(control(first.id, "resume")).rejects.toMatchObject({ status: 409 });

    const second = await dispatch();
    job = await claim();
    await control(second.id, "cancel");
    await server.ctx.db
      .update(schema.runnerJobs)
      .set({ leaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.runnerJobs.id, job.jobId));
    await expireLeases(server.ctx);
    expect(await read(second.id)).toMatchObject({ state: "canceled", failureReason: null });
    expect(await claim()).toBeNull();
  });
});

describe("stopping the checks", () => {
  const PROPOSAL = {
    headSha: HEAD,
    commits: [],
    files: [FILE],
    agentSummary: "Fixed.",
    agentClaimsSuccess: true,
    repeatedActions: false,
    usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
  };

  it("keeps the finished proposal while the agent's own machine still checks it", async () => {
    const { dispatch, control, claim, on, finish, read } = await setup();
    const { id } = await dispatch();
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    await on(job, "proposal", PROPOSAL);
    expect(await control(id, "cancel")).toMatchObject({
      state: "verifying",
      currentActivity: "Waiting for the runner to stop the checks",
    });
    await finish(job, "canceled");
    expect(await read(id)).toMatchObject({ state: "ready", headSha: HEAD, currentActivity: null });
    expect(await claim(), "nobody wants the checks any more").toBeNull();
  });

  it("does so at once when no runner has started on them, and for a runner that has", async () => {
    const { dispatch, control, claim, on, finish, read } = await setup();
    const { id } = await dispatch();
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    await on(job, "proposal", PROPOSAL);
    await finish(job);
    expect((await read(id)).state).toBe("verifying");
    expect(await control(id, "cancel")).toMatchObject({ state: "ready", evidence: { independent: "skipped" } });
    expect(await claim()).toBeNull();

    const { owner, toReady, ...second } = await setup();
    const again = await toReady();
    await owner.call("executions.reverify", { params: { id: again } });
    const verify = await second.claim();
    await second.control(again, "cancel");
    await second.finish(verify, "canceled");
    expect(await second.read(again)).toMatchObject({ state: "ready", evidence: { independent: "skipped" } });
  });
});

describe("review", () => {
  it("approves the exact commit that was looked at", async () => {
    const { owner, toReady, review, read } = await setup();
    const id = await toReady();
    await expect(review(id, { headSha: BASE })).rejects.toMatchObject({ status: 409, code: "stale" });
    const { execution } = await review(id, { note: "Good" });
    expect(execution).toMatchObject({ state: "completed", review: "approved", evidence: { human_approval: "passed" } });
    await expect(review(id)).rejects.toMatchObject({ status: 409 });
    expect((await read(id)).pullRequestId, "pushing was not allowed").toBeNull();
    const events = await server.ctx.db.select().from(schema.activity).where(eq(schema.activity.subjectId, id));
    expect(events.map(({ verb }) => verb)).toContain("execution.reviewed");
    expect(owner.userId).toBe(execution.reviewedBy);
  });

  it("counts the notice of the person who decided as read, and only theirs", async () => {
    const { owner, issue, toReady, review } = await setup();
    const maya = await server.member(owner, "admin");
    const notice = async (client: Client, id: string) =>
      (await client.call("sync.bootstrap")).tables.notifications.filter(
        (item) => item.kind === "execution_ready" && item.subjectId === id,
      );
    await owner.call("issues.update", { params: { id: issue.id }, body: { assigneeId: maya.userId } });
    const id = await toReady();
    for (const client of [owner, maya]) expect(await notice(client, id)).toMatchObject([{ readAt: null }]);
    await review(id, { decision: "rejected" }, maya);
    expect(await notice(maya, id)).toMatchObject([{ readAt: expect.any(String) }]);
    expect(await notice(owner, id)).toMatchObject([{ readAt: null }]);
  });

  it("takes a long note whose cut falls inside an emoji", async () => {
    const { owner, issue, toReady, review } = await setup();
    const id = await toReady();
    const note = `${"a".repeat(299)}😀${"b".repeat(698)}😀 and more`;
    const { execution } = await review(id, { decision: "changes_requested", note });
    expect(execution.review).toBe("changes_requested");
    expect(await owner.call("issues.get", { params: { id: issue.id } })).toMatchObject({ id: issue.id });
  });

  it("takes only one of two decisions made at the same moment", async () => {
    const { toReady, review } = await setup();
    const id = await toReady();
    const results = await Promise.allSettled([review(id), review(id, { decision: "rejected" })]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("needs a deliberate, recorded override while checks have not passed", async () => {
    const { owner, toReady, review } = await setup();
    await server.ctx.db
      .update(schema.workspaces)
      .set({ settings: sql`${schema.workspaces.settings} || '{"requirePassingChecks": true}'::jsonb` })
      .where(eq(schema.workspaces.id, owner.workspaceId));
    const id = await toReady({}, 1);
    await expect(review(id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("have not passed"),
    });
    await review(id, { overrideFailingChecks: true });
    const { verifications, execution } = await owner.call("executions.get", { params: { id } });
    const approval = verifications.find(({ level }) => level === "human_approval");
    expect(approval?.summary).toContain("although HELIX's checks had not passed (automated tests failed");
    // The override approves the change. It does not turn failed checks into passed ones.
    expect(execution.evidence).toMatchObject({ automated_tests: "failed", independent: "failed" });
    const [entry] = await server.ctx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.workspaceId, owner.workspaceId), eq(schema.auditLog.action, "execution.reviewed")));
    expect(entry?.data).toMatchObject({ overrodeFailingChecks: true });
  });

  it("is never open to a token, an agent or a viewer", async () => {
    const { owner, toReady, review, claim, dispatch } = await setup();
    const id = await toReady();
    await expect(review(id, {}, await scripted(owner))).rejects.toMatchObject({ status: 403 });
    await expect(review(id, {}, await server.member(owner, "viewer"))).rejects.toMatchObject({ status: 403 });
    await dispatch();
    const job = await claim();
    if (job.kind !== "execute") throw new Error("Expected an execute job");
    const asAgent = new Client(server.app, { authorization: `Bearer ${job.credentials.mcpToken}` });
    await expect(review(id, {}, asAgent)).rejects.toMatchObject({ status: 401 });
    // Its token opens the MCP server, which leaves out who the customers are.
    await expect(asAgent.call("sync.bootstrap")).rejects.toMatchObject({ status: 401 });
  });

  it("sends the agent back in with the note and the open comments", async () => {
    const { owner, toReady, review, claim, read } = await setup();
    const id = await toReady();
    const comment = (body: string, resolvedAt: Date | null) => ({
      id: createId("comment"),
      workspaceId: owner.workspaceId,
      subjectType: "execution" as const,
      subjectId: id,
      body,
      author: { type: "user" as const, id: owner.userId, name: "Olive Owner" },
      anchor: { path: "src/cart.ts", line: 7, side: "new" as const, sha: HEAD },
      resolvedAt,
    });
    await server.ctx.db
      .insert(schema.comments)
      .values([comment("Round once, at the end", null), comment("Already handled", new Date())]);
    const { execution, followUpId } = await review(id, {
      decision: "changes_requested",
      note: "Keep the public function.",
      redispatch: true,
    });
    expect(execution).toMatchObject({ state: "completed", review: "changes_requested" });
    expect(await read(followUpId as string)).toMatchObject({ state: "queued", previousExecutionId: id });
    const job = await claim();
    if (job.kind !== "execute") throw new Error("Expected an execute job");
    expect(job.resume).toMatchObject({ baseSha: BASE, headSha: HEAD });
    expect(job.prompt).toContain("Keep the public function.");
    expect(job.prompt).toContain("src/cart.ts:7: Round once, at the end");
    expect(job.prompt).not.toContain("Already handled");
  });

  it("sends the agent back in with only a comment on a line", async () => {
    const { owner, toReady, review, claim } = await setup();
    const id = await toReady();
    await owner.call("comments.create", {
      body: {
        subjectType: "execution",
        subjectId: id,
        body: "Round once, at the end",
        anchor: { path: "src/cart.ts", line: 7, side: "new", sha: HEAD },
      },
    });
    await review(id, { decision: "changes_requested", note: "", redispatch: true });
    const job = await claim();
    if (job.kind !== "execute") throw new Error("Expected an execute job");
    expect(job.prompt).toContain("src/cart.ts:7: Round once, at the end");
  });

  it("does not offer a follow-up for review that added nothing to what was sent back", async () => {
    const { toReady, review, claim, on, read } = await setup();
    const id = await toReady();
    const { followUpId } = await review(id, {
      decision: "changes_requested",
      note: "Add a comment.",
      redispatch: true,
    });
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    const usage = { inputTokens: 1, outputTokens: 1, costUsd: null, turns: 1, toolCalls: 0 };
    const change = { path: "src/cart.ts", oldPath: null, status: "modified", additions: 1, deletions: 1, patch: "@@" };
    await on(job, "proposal", {
      headSha: HEAD,
      commits: [],
      files: [{ ...change, binary: false, truncated: false, isTest: false, isProtected: false, outOfScope: false }],
      agentSummary: "Added the comment.",
      agentClaimsSuccess: true,
      repeatedActions: false,
      usage,
    });
    expect(await read(followUpId as string)).toMatchObject({
      state: "failed",
      failureReason: "no_changes",
      failureDetail: "This run changed nothing since the commit it started from.",
    });
  });

  it("keeps the commits and the review open when the agent comes back with a question", async () => {
    const { toReady, review, claim, on, finish, read, dispatch } = await setup();
    const id = await toReady();
    const note = "Add a comment.";
    const { followUpId } = await review(id, { decision: "changes_requested", note, redispatch: true });
    const job = await claim();
    await on(job, "started", { baseSha: BASE });
    await on(job, "proposal", {
      headSha: HEAD,
      commits: [],
      files: [FILE],
      agentSummary: "In which language?\nOutcome: not solved",
      agentClaimsSuccess: false,
      repeatedActions: false,
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    });
    await finish(job);
    const previousExecutionId = followUpId as string;
    expect(await read(previousExecutionId)).toMatchObject({
      state: "failed",
      failureReason: "needs_answer",
      failureDetail: "In which language?",
    });
    await dispatch({ previousExecutionId, instructions: "English." });
    const next = await claim();
    if (next.kind !== "execute") throw new Error("Expected an execute job");
    expect(next.resume).toMatchObject({ baseSha: BASE, headSha: HEAD });
    expect(next.prompt).toContain("already contains the changes from that run");
    expect(next.prompt).toContain(note);
  });

  it("goes back to what was sent back when the next run broke down, and still wants something new", async () => {
    const { toReady, review, claim, on, read, dispatch } = await setup();
    const id = await toReady();
    const note = "Add a comment.";
    const { followUpId } = await review(id, { decision: "changes_requested", note, redispatch: true });
    const broken = await claim();
    await on(broken, "started", { baseSha: BASE });
    const ended = { outcome: "failed", failureReason: "agent_error", failureDetail: "429 Too many requests" };
    await on(broken, "finish", { ...ended, mergeSha: null });
    const again = await dispatch({ previousExecutionId: followUpId as string });
    const job = await claim();
    if (job.kind !== "execute") throw new Error("Expected an execute job");
    expect(job.resume).toEqual({ sessionRef: null, baseSha: BASE, headSha: HEAD });
    expect(job.prompt).toContain("already contains the changes from that run");
    expect(job.prompt).toMatch(/The reviewer decided:\n\nChanges requested by .*: Add a comment\./);
    expect(job.prompt).toContain("429 Too many requests");
    await on(job, "started", { baseSha: BASE });
    await on(job, "proposal", {
      headSha: HEAD,
      commits: [],
      files: [FILE],
      agentSummary: "It is fine.",
      agentClaimsSuccess: true,
      repeatedActions: false,
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    });
    expect(await read(again.id)).toMatchObject({ state: "failed", failureReason: "no_changes" });
  });

  it("keeps the answer to a question when the run that got it broke down", async () => {
    const { toReady, review, claim, on, finish, dispatch } = await setup();
    const id = await toReady();
    const note = "Add a comment.";
    const { followUpId } = await review(id, { decision: "changes_requested", note, redispatch: true });
    const asking = await claim();
    await on(asking, "started", { baseSha: BASE });
    await on(asking, "proposal", {
      headSha: HEAD,
      commits: [],
      files: [FILE],
      agentSummary: "In which language?\nOutcome: not solved",
      agentClaimsSuccess: false,
      repeatedActions: false,
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    });
    await finish(asking);
    const answered = await dispatch({ previousExecutionId: followUpId as string, instructions: "English." });
    const broken = await claim();
    await on(broken, "started", { baseSha: BASE });
    const ended = { outcome: "failed", failureReason: "setup_failed", failureDetail: "No space left." };
    await on(broken, "finish", { ...ended, mergeSha: null });
    const last = await dispatch({ previousExecutionId: answered.id, instructions: "Keep it short." });
    const job = await claim();
    if (job.kind !== "execute") throw new Error("Expected an execute job");
    expect(job.executionId).toBe(last.id);
    expect(job.resume).toMatchObject({ baseSha: BASE, headSha: HEAD });
    expect(job.prompt).toContain("In which language?");
    expect(job.prompt).toContain("A person already replied to what it asked:\n\nEnglish.");
    expect(job.prompt).not.toContain("The instructions for this run are the reply to it.");
    expect(job.prompt).toContain(note);
  });

  it("runs the checks again on request, and forgets nothing it learned", async () => {
    const { owner, toReady, claim, on, finish, read } = await setup();
    const id = await toReady({}, 1);
    const again = await owner.call("executions.reverify", { params: { id } });
    expect(again).toMatchObject({
      state: "verifying",
      evidence: { independent: "pending", automated_tests: "failed" },
    });
    const job = await claim();
    await on(job, "checks", { headSha: HEAD, phase: "finished", checks: [checked(0)], summary: "" });
    await finish(job);
    expect(await read(id)).toMatchObject({
      state: "ready",
      evidence: { independent: "passed", automated_tests: "failed" },
    });
    const { verifications } = await owner.call("executions.get", { params: { id } });
    expect(verifications.filter(({ level }) => level === "independent").map(({ status }) => status)).toEqual([
      "failed",
      "passed",
    ]);
  });
});

describe("evidence after approval", () => {
  it("takes a person's word for a deployment and a resolution, and a script's only for a deployment", async () => {
    const { owner, toReady, review } = await setup();
    const id = await toReady();
    const record = (by: Client, level: "deployment" | "confirmed_resolution") =>
      by.call("executions.evidence", {
        params: { id },
        body: { level, status: "passed", summary: "Seen in production" },
      });
    await expect(record(owner, "deployment"), "nothing is approved yet").rejects.toMatchObject({ status: 409 });
    await review(id);
    const script = await scripted(owner);
    expect(await record(script, "deployment")).toMatchObject({ source: "webhook", status: "passed" });
    await expect(record(script, "confirmed_resolution")).rejects.toMatchObject({ status: 403 });
    expect(await record(owner, "confirmed_resolution")).toMatchObject({ source: "user", headSha: HEAD });
  });
});

describe("preview", () => {
  it("shows the brief and what to know before dispatching", async () => {
    const { owner, project, agent, repository, runner } = await setup();
    const issue = await owner.call("issues.create", { body: { projectId: project.id, title: "Bare" } });
    await server.ctx.db.update(schema.runners).set({ lastSeenAt: null }).where(eq(schema.runners.id, runner.id));
    await server.ctx.db
      .update(schema.repositories)
      .set({ config: DEFAULT_REPOSITORY_CONFIG })
      .where(eq(schema.repositories.id, repository.id));
    const { prompt, warnings } = await owner.call("executions.preview", {
      body: {
        issueId: issue.id,
        repositoryId: repository.id,
        agentId: agent.id,
        permissions: DEFAULT_AGENT_PERMISSIONS,
      },
    });
    expect(prompt).toContain("Bare");
    const text = warnings.join("\n");
    for (const part of ["no description", "No test command", "may change any file", "is online", "advisory"])
      expect(text).toContain(part);
  });

  it("says when what customers sent goes to the agent", async () => {
    const { owner, issue, agent, repository } = await setup();
    const { id: feedbackId } = await owner.call("feedback.create", {
      body: { projectId: issue.projectId, kind: "bug", body: "See my screen" },
    });
    await owner.call("feedback.update", { params: { id: feedbackId }, body: { issueId: issue.id } });
    await server.ctx.db.insert(schema.attachments).values({
      id: createId("attachment"),
      workspaceId: owner.workspaceId,
      subjectType: "feedback",
      subjectId: feedbackId,
      kind: "screenshot",
      filename: "screen.png",
      mime: "image/png",
      size: 2048,
      blobKey: "files/none",
    });
    const { prompt, warnings } = await owner.call("executions.preview", {
      body: {
        issueId: issue.id,
        repositoryId: repository.id,
        agentId: agent.id,
        permissions: DEFAULT_AGENT_PERMISSIONS,
      },
    });
    expect(prompt).toContain(".helix-files/1-screen.png (picture, 2 KB, from a customer");
    expect(warnings.join("\n")).toContain("A file that a customer sent goes to the agent");
  });

  it("follows the choices made in the dialog", async () => {
    const { owner, issue, agent, repository, dispatch } = await setup();
    const body = {
      issueId: issue.id,
      repositoryId: repository.id,
      agentId: agent.id,
      permissions: DEFAULT_AGENT_PERMISSIONS,
    };
    const { prompt } = await owner.call("executions.preview", { body: { ...body, baseBranch: "release/2" } });
    expect(prompt).toContain("release/2");
    const earlier = await dispatch();
    await owner.call("executions.control", { params: { id: earlier.id }, body: { action: "cancel" } });
    const again = await owner.call("executions.preview", { body: { ...body, previousExecutionId: earlier.id } });
    expect(again.prompt).toContain(`#${earlier.number}`);
    const elsewhere = await owner.call("issues.create", { body: { projectId: issue.projectId, title: "Other" } });
    await expect(
      owner.call("executions.preview", { body: { ...body, issueId: elsewhere.id, previousExecutionId: earlier.id } }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
