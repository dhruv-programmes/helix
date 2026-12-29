import {
  type Actor,
  type CheckResult,
  type ExecutionEvent,
  excerpt,
  type FailureReason,
  type PackageScripts,
  RUNNER_LEASE_SECONDS,
  RUNNER_PREFIX,
  type RunnerResponse,
  type RunnerRouteName,
  type RunnerRoutes,
  type RunnerWork,
  runnerFileRoute,
  runnerRoutes,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { authenticateToken } from "../kernel/auth.ts";
import type { AppContext } from "../kernel/context.ts";
import { badRequest, found, notFound, stale, unauthorized } from "../kernel/errors.ts";
import type { Write } from "../kernel/write.ts";
import { describeUnfollowed, inspectCheckScripts } from "../services/check-scripts.ts";
import { classifyFiles, computeFlags, namesSecret, redactSecrets } from "../services/diff-flags.ts";
import { type ExecutionRow, judgeChecks, recordEvidence } from "../services/evidence.ts";
import {
  agentActor,
  announceEvents,
  failExecution,
  indexChanges,
  isActive,
  latestJob,
  loadSubject,
  moveExecution,
  nextEventSeq,
  type ResumePoint,
  RUNNER_JOB_CHANNEL,
  type RunnerJobRow,
  type RunnerRow,
  recordRunActivity,
  runEvent,
  storable,
  storeFiles,
  updateExecution,
  wrongState,
} from "../services/executions.ts";
import { newestReport, totalUsage } from "../services/limits.ts";
import {
  announceOfflineRunners,
  claimJob,
  expireLeases,
  extendLease,
  finishJob,
  JobBell,
  type Leased,
  runnerActor,
  touchRunner,
  withLease,
} from "../services/runner-jobs.ts";

type Body<N extends RunnerRouteName> = z.output<RunnerRoutes[N]["body"]>;
interface RouteInput<N extends RunnerRouteName> {
  body: Body<N>;
  jobId: string;
  runner: RunnerRow;
  request: FastifyRequest;
  reply: FastifyReply;
}

const OK = { ok: true } as const;
const CAP = { title: 500, detail: 20_000, dataText: 4_000, data: 20_000, output: 30_000, patch: 400_000 };
/** A missed wake-up costs at most this long. */
const POLL_MS = 5_000;

/** The runner redacts first. This is the second line, for an old or modified runner. */
const clean = (text: string, max: number) => storable(redactSecrets(text).slice(0, max));

function cleanValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return clean(value, CAP.dataText);
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => cleanValue(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      storable(key),
      typeof item === "string" && namesSecret(key) ? "[redacted]" : cleanValue(item, depth + 1),
    ]),
  );
}

function cleanEvent(event: ExecutionEvent) {
  const data = cleanValue(event.data) as Record<string, unknown>;
  const at = new Date(event.at);
  return {
    kind: event.kind,
    level: event.level,
    title: clean(event.title, CAP.title),
    detail: event.detail === null ? null : clean(event.detail, CAP.detail),
    data: JSON.stringify(data).length > CAP.data ? { truncated: true } : data,
    at: Number.isNaN(at.getTime()) ? new Date() : at,
  };
}

const cleanCheck = (check: CheckResult): CheckResult => ({
  ...check,
  name: clean(check.name, 200),
  command: check.command === null ? null : clean(check.command, 1_000),
  output: check.output === null ? null : storable(redactSecrets(check.output)).slice(-CAP.output),
});

/** These end up in git commands and GitHub addresses. */
function assertCommit(sha: string, field: string): void {
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) throw badRequest(`${field} is not a full commit id`);
}

/** What an agent said, without the closing line it was asked for. Empty when that line was all. */
const withoutOutcome = (summary: string) =>
  summary.replace(/^[ \t*_>#-]*outcome[ \t*_]*:[ \t*_]*(?:not solved|solved)\b.*$/gim, "").trim();

function assertKind(job: RunnerJobRow, ...kinds: RunnerJobRow["kind"][]): void {
  if (!kinds.includes(job.kind)) throw badRequest(`A ${job.kind} job does not report this`);
}

async function applyStarted(w: Write, job: RunnerJobRow, execution: ExecutionRow, baseSha: string): Promise<void> {
  if (!job.payload.startedAt) {
    const payload = { ...job.payload, startedAt: new Date().toISOString() };
    await w.tx.update(schema.runnerJobs).set({ payload }).where(eq(schema.runnerJobs.id, job.id));
  }
  if (execution.state === "running" && execution.baseSha === baseSha) return;
  const { issue, agent } = await loadSubject(w, execution);
  const running = await moveExecution(w, execution, "running", {
    baseSha,
    startedAt: execution.startedAt ?? new Date(),
    currentActivity: `${agent.name} started`,
  });
  // A resumed run was announced when it first started.
  if (execution.startedAt) return;
  await recordRunActivity(w, running, "execution.started", {}, agentActor(agent));
  await runEvent(w, "execution.started", running, issue);
}

async function applyEvents(
  w: Write,
  job: RunnerJobRow,
  execution: ExecutionRow,
  { events, activity, sessionRef }: Body<"events">,
): Promise<void> {
  // A second job for the same execution may count from zero again. Its numbers are shifted past what is stored, by an
  // offset fixed with its first batch, so repeating a batch still changes nothing.
  const known = job.payload.eventOffset as number | undefined;
  const first = Math.min(...events.map((event) => event.seq));
  const shift = known ?? Math.max(0, (await nextEventSeq(w.tx, execution.id)) - first);
  // Kept on the job, because a runner that is lost never gets to send its total.
  const reported = job.kind === "execute" ? newestReport(job, events) : null;
  if (known === undefined || reported)
    await w.tx
      .update(schema.runnerJobs)
      .set({ payload: { ...job.payload, eventOffset: shift, ...(reported ? { reported } : {}) } })
      .where(eq(schema.runnerJobs.id, job.id));
  const stored = await w.tx
    .insert(schema.executionEvents)
    .values(
      events.map((event) => ({
        executionId: execution.id,
        workspaceId: w.workspaceId,
        seq: event.seq + shift,
        ...cleanEvent(event),
      })),
    )
    .onConflictDoNothing()
    .returning({ seq: schema.executionEvents.seq });
  if (stored.length > 0) {
    const numbers = stored.map((row) => row.seq);
    await announceEvents(w, execution.id, Math.min(...numbers), Math.max(...numbers));
  }
  if (sessionRef && sessionRef !== execution.sessionRef)
    await w.tx.update(schema.executions).set({ sessionRef }).where(eq(schema.executions.id, execution.id));
  // While a pause or cancel is on its way, that is what people need to see. Otherwise only a new text is synced.
  const text = activity === null ? null : clean(activity, 300);
  if (text && text !== execution.currentActivity && job.control === "continue" && isActive(execution))
    await updateExecution(w, execution.id, { currentActivity: text });
}

/** Stores commits and what they change on their run, judged by HELIX and not by the runner that sent them. */
async function storeWork(
  w: Write,
  execution: ExecutionRow,
  body: RunnerWork & { repeatedActions: boolean; packageScripts?: PackageScripts | undefined },
  more: Partial<Pick<ExecutionRow, "usage" | "agentSummary">> = {},
) {
  const [repository] = await w.tx
    .select({ config: schema.repositories.config, provider: schema.repositories.provider })
    .from(schema.repositories)
    .where(and(eq(schema.repositories.workspaceId, w.workspaceId), eq(schema.repositories.id, execution.repositoryId)));
  const { config, provider } = found(repository, "Repository");
  const { permissions } = execution;
  const files = classifyFiles(body.files, { permissions, protectedPaths: config.protectedPaths });
  const flags = computeFlags({
    files,
    config,
    repeatedActions: body.repeatedActions,
    packageScripts: body.packageScripts,
    ...(provider === "github" ? { commitMessages: body.commits.map(({ message }) => message) } : {}),
  });
  const commits = body.commits.map((commit) => ({ ...commit, message: storable(commit.message).slice(0, 10_000) }));
  const sum = (pick: (file: (typeof files)[number]) => number) => files.reduce((total, file) => total + pick(file), 0);
  const saved = await updateExecution(w, execution.id, {
    headSha: body.headSha,
    commits,
    filesChanged: files.length,
    additions: sum((file) => file.additions),
    deletions: sum((file) => file.deletions),
    flags,
    ...more,
  });
  const shown = files.map((file) =>
    file.patch !== null && file.patch.length > CAP.patch ? { ...file, patch: null, truncated: true } : file,
  );
  await storeFiles(w, "execution", execution.id, shown);
  await indexChanges(w, { type: "execution", id: execution.id }, shown, commits);
  // Said beside the results of the checks, which come later. Not a warning: most often nothing is wrong.
  const { unfollowed } = inspectCheckScripts(files, config, body.packageScripts);
  return { saved, files, unfollowed };
}

/**
 * What a run had changed when it ended early. It is shown and can be gone on from. It gets no evidence and never
 * becomes ready, so nobody can approve it.
 */
async function applyUnfinished(w: Write, leased: Leased, body: Body<"finish">): Promise<Leased> {
  const { job, execution } = leased;
  const { unfinished: work, outcome, failureReason } = body;
  if (!work || work.files.length === 0 || job.kind !== "execute") return leased;
  assertCommit(work.headSha, "headSha");
  const isKept =
    outcome === "failed" &&
    failureReason !== "policy_violation" &&
    job.control !== "cancel" &&
    // A run that was resumed can fail before its agent starts again, with the work from before the pause.
    (execution.state === "running" || (execution.state === "preparing" && execution.baseSha !== null)) &&
    execution.permissions.editFiles;
  if (!isKept) return leased;
  const repeatedActions = failureReason === "loop_detected";
  const { saved } = await storeWork(w, execution, { ...work, repeatedActions });
  return { job, execution: saved };
}

async function applyProposal(
  w: Write,
  job: RunnerJobRow,
  execution: ExecutionRow,
  body: Body<"proposal">,
): Promise<void> {
  // The answer to the first attempt was lost.
  if (execution.headSha === body.headSha && execution.state !== "running") return;
  if (execution.state !== "running") throw wrongState(execution, "receive a proposal");
  const { permissions } = execution;
  const agentSummary = body.agentSummary === null ? null : clean(body.agentSummary, 50_000);
  const { saved, files, unfollowed } = await storeWork(w, execution, body, {
    usage: totalUsage(job, body.usage),
    agentSummary,
  });

  const { agent } = await loadSubject(w, execution);
  const claim = body.agentClaimsSuccess;
  const said =
    claim === null
      ? `${agent.name} did not say whether it succeeded.`
      : `${agent.name} says it ${claim ? "succeeded" : "did not succeed"}.`;
  const { execution: reported } = await recordEvidence(w, saved, {
    level: "agent_report",
    status: claim === null ? "skipped" : claim ? "passed" : "failed",
    source: "agent",
    actor: agentActor(agent),
    headSha: body.headSha,
    summary: agentSummary ? `${said} ${excerpt(agentSummary, 500)}` : said,
  });

  // Without a change there is nothing to review, whatever the agent claims. A follow-up can start on commits of the run
  // before, so its files alone would look like new work. Commits that nobody judged yet are a proposal all the same:
  // the agent may be right that nothing is missing, and the checks and a person decide about that.
  const start = job.payload.resume as ResumePoint | undefined;
  if (permissions.editFiles && (files.length === 0 || start?.headSha === body.headSha)) {
    // It says itself that it is not done, and why. That is a question to a person and not a fault.
    const question = claim === false ? withoutOutcome(agentSummary ?? "") : "";
    if (question) return rejectProposal(w, job, reported, "needs_answer", question);
    if (files.length === 0) return rejectProposal(w, job, reported, "no_changes", null);
    if (!job.payload.isUnreviewed)
      return rejectProposal(
        w,
        job,
        reported,
        "no_changes",
        "This run changed nothing since the commit it started from.",
      );
  }
  if (!permissions.editFiles && files.length > 0)
    return rejectProposal(
      w,
      job,
      reported,
      "policy_violation",
      `This run was only allowed to investigate, but ${files.length} ${files.length === 1 ? "file was" : "files were"} changed.`,
    );
  // The agent is done, so there is nothing left to pause.
  const payload = { ...job.payload, unfollowed: unfollowed.map((command) => clean(command, 200)) };
  await w.tx
    .update(schema.runnerJobs)
    .set({ payload, ...(job.control === "pause" ? { control: "continue" as const } : {}) })
    .where(eq(schema.runnerJobs.id, job.id));
  await moveExecution(w, reported, "verifying", { currentActivity: `${agent.name} finished` });
}

/** Ends the run while its runner still holds the job, and tells that runner to stop. */
async function rejectProposal(
  w: Write,
  job: RunnerJobRow,
  execution: ExecutionRow,
  reason: FailureReason,
  detail: string | null,
): Promise<void> {
  await failExecution(w, execution, reason, detail);
  // The failure took the next number in the event log, so what the runner still sends moves up by one.
  const offset = job.payload.eventOffset as number | undefined;
  await w.tx
    .update(schema.runnerJobs)
    .set({
      control: "cancel",
      ...(offset === undefined ? {} : { payload: { ...job.payload, eventOffset: offset + 1 } }),
    })
    .where(eq(schema.runnerJobs.id, job.id));
}

async function applyChecks(
  w: Write,
  job: RunnerJobRow,
  execution: ExecutionRow,
  body: Body<"checks">,
  actor: Actor,
): Promise<void> {
  // The run ended while the runner was still checking. There is nothing left to add evidence to.
  if (!isActive(execution)) return;
  if (execution.state !== "verifying") throw wrongState(execution, "receive checks before a proposal");
  if (body.headSha !== execution.headSha)
    throw stale("These checks are for another commit than the one this execution proposes");
  const checks = body.checks.map(cleanCheck);
  const started = body.phase === "started";
  const judged = judgeChecks(checks);
  const note = clean(body.summary, 1_000).trim();
  // The clean checkout runs the same commands, but only the job of the agent knows what was read about them.
  const agentJob = job.kind === "execute" ? job : await latestJob(w.tx, execution, "execute");
  const unknown = describeUnfollowed((agentJob?.payload.unfollowed as string[] | undefined) ?? []);
  await recordEvidence(w, execution, {
    level: job.kind === "execute" ? "automated_tests" : "independent",
    status: started ? "running" : judged.status,
    source: "runner",
    actor,
    headSha: body.headSha,
    // The runner describes the same results. HELIX words its own judgement, so it is said once.
    summary: started
      ? note || "The checks are running."
      : [judged.summary.slice(0, 1400), checks.length > 0 && unknown].filter(Boolean).join(" "),
    checks,
  });
  if (started && job.control === "continue")
    await updateExecution(w, execution.id, {
      currentActivity: job.kind === "execute" ? "Running the checks" : "Running the checks in a clean checkout",
    });
}

/** What runners call: hello, claim, heartbeat, events, proposal, checks, finish. */
export async function registerRunnerProtocol(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const authenticated = new WeakMap<FastifyRequest, RunnerRow>();

  const authenticateRunner = async (request: FastifyRequest): Promise<RunnerRow> => {
    const result = await authenticateToken(ctx, request, ["runner"]);
    if (!result) throw unauthorized("Send the runner's token as a bearer token");
    const { runners: r } = schema;
    const [runner] = await ctx.db
      .select()
      .from(r)
      .where(and(eq(r.workspaceId, result.token.workspaceId), eq(r.tokenId, result.token.id)));
    if (!runner) throw unauthorized("This runner was removed from HELIX");
    return runner;
  };

  function route<N extends RunnerRouteName>(
    name: N,
    handler: (input: RouteInput<N>) => Promise<RunnerResponse<N>>,
    bodyLimit?: number,
  ): void {
    const { path, body, response } = runnerRoutes[name];
    app.route({
      method: "POST",
      url: `${RUNNER_PREFIX}${path}`,
      ...(bodyLimit ? { bodyLimit } : {}),
      // Several busy runners may share one address, and each streams its events.
      config: { rateLimit: { max: ctx.config.env === "test" ? 1_000_000 : 6_000, timeWindow: "1 minute" } },
      schema: { hide: true, body, response: { 200: response } },
      onRequest: async (request) => void authenticated.set(request, await authenticateRunner(request)),
      handler: async (request, reply) =>
        handler({
          body: request.body as Body<N>,
          jobId: (request.params as { jobId?: string }).jobId ?? "",
          runner: authenticated.get(request) as RunnerRow,
          request,
          reply,
        }),
    });
  }

  route("hello", async ({ body, runner }) => {
    const { checking, ...hello } = body;
    if (!checking) await touchRunner(ctx, runner, hello);
    return {
      runnerId: runner.id,
      name: runner.name,
      environment: runner.environment,
      leaseSeconds: RUNNER_LEASE_SECONDS,
    };
  });

  const bell = new JobBell();
  const stopListening = await ctx.handle.listen(RUNNER_JOB_CHANNEL, (workspaceId) => bell.ring(workspaceId));
  app.addHook("onClose", async () => stopListening());

  route("claim", async ({ body, runner, reply }) => {
    const deadline = Date.now() + body.waitSeconds * 1000;
    let wake = () => {};
    let gone = false;
    // A job handed to a closed connection would sit there until its lease ran out.
    reply.raw.on("close", () => {
      gone = true;
      wake();
    });
    await touchRunner(ctx, runner);
    while (!gone) {
      const left = deadline - Date.now();
      const waiting = left > 0 ? bell.wait(runner.workspaceId, Math.min(left, POLL_MS)) : null;
      if (waiting) wake = waiting.stop;
      try {
        const job = await claimJob(ctx, runner, body.kinds);
        if (job || !waiting) return { job };
        await waiting.done;
      } finally {
        waiting?.stop();
      }
    }
    return { job: null };
  });

  route("heartbeat", async ({ body, jobId, runner }) => {
    const control = await withLease(ctx, runner, jobId, body.leaseToken, (w, { job }) => extendLease(w, job));
    await touchRunner(ctx, runner);
    return { control };
  });

  // Not one of `runnerRoutes`, because it answers with a file.
  app.post(
    `${RUNNER_PREFIX}${runnerFileRoute.path}`,
    {
      schema: { hide: true, body: runnerFileRoute.body },
      onRequest: async (request) => void authenticated.set(request, await authenticateRunner(request)),
    },
    async (request, reply) => {
      const { jobId, fileId } = request.params as { jobId: string; fileId: string };
      const { leaseToken } = request.body as { leaseToken: string };
      const runner = authenticated.get(request) as RunnerRow;
      const { attachments: a } = schema;
      const [file] = await withLease(ctx, runner, jobId, leaseToken, async (w, { job, execution }) => {
        assertKind(job, "execute");
        // Only what the brief names. A runner has no business with anything else people attached.
        if (!execution.files.some(({ id }) => id === fileId)) return [];
        return w.tx
          .select({ blobKey: a.blobKey })
          .from(a)
          .where(and(eq(a.workspaceId, w.workspaceId), eq(a.id, fileId)));
      });
      const object = await ctx.storage.get(found(file, "File").blobKey);
      if (!object) throw notFound("The content of this file");
      return reply
        .headers({ "content-type": "application/octet-stream", "content-length": object.size })
        .send(object.stream);
    },
  );

  route("started", ({ body, jobId, runner }) =>
    withLease(ctx, runner, jobId, body.leaseToken, async (w, { job, execution }) => {
      assertKind(job, "execute");
      assertCommit(body.baseSha, "baseSha");
      await applyStarted(w, job, execution, body.baseSha);
      return OK;
    }),
  );

  route(
    "events",
    ({ body, jobId, runner }) =>
      withLease(ctx, runner, jobId, body.leaseToken, async (w, { job, execution }) => {
        await applyEvents(w, job, execution, body);
        return { ...OK, control: job.control };
      }),
    8 * 1024 * 1024,
  );

  route(
    "proposal",
    ({ body, jobId, runner }) =>
      withLease(ctx, runner, jobId, body.leaseToken, async (w, { job, execution }) => {
        assertKind(job, "execute");
        assertCommit(body.headSha, "headSha");
        await applyProposal(w, job, execution, body);
        return OK;
      }),
    64 * 1024 * 1024,
  );

  route(
    "checks",
    ({ body, jobId, runner }) =>
      withLease(ctx, runner, jobId, body.leaseToken, async (w, { job, execution }) => {
        assertKind(job, "execute", "verify");
        await applyChecks(w, job, execution, body, runnerActor(runner));
        return OK;
      }),
    8 * 1024 * 1024,
  );

  route(
    "finish",
    ({ body, jobId, runner }) =>
      withLease(
        ctx,
        runner,
        jobId,
        body.leaseToken,
        async (w, leased) => {
          if (body.mergeSha !== null) assertCommit(body.mergeSha, "mergeSha");
          const detail = body.failureDetail === null ? null : clean(body.failureDetail, 5_000);
          await finishJob(w, await applyUnfinished(w, leased, body), runner, { ...body, failureDetail: detail });
          return OK;
        },
        () => OK,
      ),
    64 * 1024 * 1024,
  );

  ctx.jobs.every("expire-runner-leases", 15_000, () => expireLeases(ctx));
  const told = new Map<string, number>();
  ctx.jobs.every("announce-offline-runners", 15_000, () => announceOfflineRunners(ctx, told));
}
