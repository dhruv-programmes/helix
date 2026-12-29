import {
  type Actor,
  type AgentKind,
  CHECK_INTERRUPTED,
  createId,
  type ExecutionUsage,
  type FailureReason,
  LONG_JOB_KINDS,
  type MergeProblem,
  RUNNER_LEASE_SECONDS,
  type RunnerExecuteJob,
  type RunnerJob,
  type RunnerJobKind,
  SHORT_JOB_KINDS,
  SHORT_JOB_SLOTS,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { type AppContext, type Caller, systemCaller } from "../kernel/context.ts";
import { createSecret, safeEqual, sha256 } from "../kernel/crypto.ts";
import { found, stale, unauthorized } from "../kernel/errors.ts";
import { isRunnerOnline, RUNNER_ONLINE_MS, toRunner } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { abandonEvidence, type ExecutionRow, recordEvidence } from "./evidence.ts";
import {
  appendEvent,
  cancelExecution,
  enqueueVerification,
  failExecution,
  isActive,
  loadSubject,
  lockExecution,
  moveExecution,
  pauseExecution,
  type ResumePoint,
  RUNNER_JOB_CHANNEL,
  type RunnerJobRow,
  type RunnerRow,
  readyExecution,
  recordRunActivity,
  resumeAfterRestart,
  stopChecks,
  storable,
  updateExecution,
} from "./executions.ts";
import { connectedGitHub, gitTokenFor } from "./github.ts";
import {
  lastSignOfLife,
  remainingLimits,
  spentAfter,
  spentBefore,
  totalUsage,
  unknownSpending,
  usageSoFar,
} from "./limits.ts";
import { markMerged, openAfterPush, reportFollowThroughFailure, savePullRequest } from "./pull-requests.ts";

const j = schema.runnerJobs;
const LEASE_MS = RUNNER_LEASE_SECONDS * 1000;
const MAX_ATTEMPTS = 3;
const TOUCH_MS = 20_000;
/** Long enough for the longest run allowed, and the token is revoked when the job ends anyway. */
const EXECUTION_TOKEN_MS = 12 * 3600_000;

/** Work caused by a rule stays marked as such through the whole run, so rules cannot feed themselves. */
const jobCaller = (workspaceId: string, payload: Record<string, unknown>): Caller => ({
  ...systemCaller(workspaceId),
  automationDepth: typeof payload.automationDepth === "number" ? payload.automationDepth : 0,
});

export const runnerActor = (runner: RunnerRow): Actor => ({ type: "integration", id: runner.id, name: runner.name });

/* ───────────── Presence ───────────── */

/** Sends clients the current state of a runner. */
async function syncRunner(w: Write, id: string): Promise<void> {
  const [runner] = await w.tx
    .select()
    .from(schema.runners)
    .where(and(eq(schema.runners.workspaceId, w.workspaceId), eq(schema.runners.id, id)));
  if (runner) w.upsert("runners", toRunner(runner, await countClaimed(w.tx, runner)));
}

/** Agents and checks only, unless asked otherwise: pushing and merging do not take a place from them. */
async function countClaimed(
  db: Database,
  runner: RunnerRow,
  kinds: readonly RunnerJobKind[] = LONG_JOB_KINDS,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(j)
    .where(
      and(
        eq(j.workspaceId, runner.workspaceId),
        eq(j.claimedBy, runner.id),
        eq(j.state, "claimed"),
        inArray(j.kind, kinds),
      ),
    );
  return row?.n ?? 0;
}

/** Notes that a runner is alive. Clients hear about it only when it was offline before, or announced itself. */
export async function touchRunner(
  ctx: AppContext,
  runner: RunnerRow,
  hello?: Pick<RunnerRow, "version" | "platform" | "capabilities" | "maxConcurrency"> & { starting: boolean },
): Promise<void> {
  const wasOnline = isRunnerOnline(runner.lastSeenAt);
  const { starting = false, ...announced } = hello ?? {};
  if (!hello && wasOnline && Date.now() - (runner.lastSeenAt?.getTime() ?? 0) < TOUCH_MS) return;
  await write(ctx, systemCaller(runner.workspaceId), async (w) => {
    await w.tx
      .update(schema.runners)
      .set({ ...announced, lastSeenAt: new Date() })
      .where(and(eq(schema.runners.workspaceId, w.workspaceId), eq(schema.runners.id, runner.id)));
    if (hello || !wasOnline) await syncRunner(w, runner.id);
    if (!wasOnline) await describeWaitingFor(w, runner.id);
    if (hello) await askAgain(w, runner, starting || !wasOnline);
  });
  if (starting) await goOnAfterRestart(ctx, runner);
}

/** Runs that only stopped because this runner did go on by themselves. */
async function goOnAfterRestart(ctx: AppContext, runner: RunnerRow): Promise<void> {
  const x = schema.executions;
  const stopped = await ctx.db
    .select({ id: x.id, payload: j.payload })
    .from(x)
    .innerJoin(j, and(eq(j.workspaceId, x.workspaceId), eq(j.executionId, x.id)))
    .where(
      and(
        eq(x.workspaceId, runner.workspaceId),
        eq(x.state, "paused"),
        sql`${j.payload}->>'stoppedWith' = ${runner.id}::text`,
      ),
    )
    .orderBy(asc(x.id));
  // Only the first of several marks on a run finds it paused.
  for (const { id, payload } of stopped)
    await write(ctx, jobCaller(runner.workspaceId, payload), (w) => resumeAfterRestart(w, id, runner));
}

/**
 * Offers runs a runner declined to it once more. After a start, because it may be allowed to use more folders now. Later
 * only when nobody else is left who could take them: declining then ends the run with the reason, where it would
 * otherwise wait for ever.
 */
async function askAgain(w: Write, runner: RunnerRow, started: boolean): Promise<void> {
  const declined = await w.tx
    .select()
    .from(j)
    .where(
      and(
        eq(j.workspaceId, w.workspaceId),
        eq(j.state, "queued"),
        sql`coalesce(${j.payload}->'declinedBy', '[]'::jsonb) ? ${runner.id}::text`,
      ),
    )
    .orderBy(asc(j.id))
    .for("update");
  let asked = false;
  for (const job of declined) {
    const declinedBy = job.payload.declinedBy as string[];
    if (!started && (await othersFor(w, job, declinedBy)).length > 0) continue;
    const payload = { ...job.payload, declinedBy: declinedBy.filter((id) => id !== runner.id) };
    await w.tx.update(j).set({ payload }).where(eq(j.id, job.id));
    asked = true;
  }
  if (asked) await w.tx.execute(sql`select pg_notify(${RUNNER_JOB_CHANNEL}, ${w.workspaceId})`);
}

/** Runners that are online, could do this job, and have not declined it. */
async function othersFor(w: Write, job: RunnerJobRow, declinedBy: string[]): Promise<RunnerRow[]> {
  const r = schema.runners;
  const others = await w.tx
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, w.workspaceId), eq(r.environment, job.environment), notInArray(r.id, declinedBy)));
  return others.filter(
    (other) =>
      isRunnerOnline(other.lastSeenAt) &&
      (job.requiresAgent === null || other.capabilities.some((c) => c.available && c.kind === job.requiresAgent)),
  );
}

/**
 * Nobody calls in to say they are gone, so this looks for runners that went quiet and tells clients once per absence.
 * `told` remembers for which last sign of life that happened. After a restart each absent runner is announced again,
 * which covers those that disappeared while HELIX was down.
 */
export async function announceOfflineRunners(ctx: AppContext, told: Map<string, number>): Promise<void> {
  const r = schema.runners;
  const quiet = await ctx.db
    .select()
    .from(r)
    .where(and(isNotNull(r.lastSeenAt), lt(r.lastSeenAt, new Date(Date.now() - RUNNER_ONLINE_MS))));
  for (const runner of quiet) {
    const seen = runner.lastSeenAt?.getTime() ?? 0;
    if (told.get(runner.id) === seen) continue;
    await write(ctx, systemCaller(runner.workspaceId), async (w) => {
      await syncRunner(w, runner.id);
      await describeWaitingFor(w, runner.id);
    });
    told.set(runner.id, seen);
  }
}

/* ───────────── Claiming ───────────── */

/** Which of the kinds a runner asks for it has a free place for. */
async function kindsWithRoom(db: Database, runner: RunnerRow, asked?: readonly RunnerJobKind[]) {
  const hasRoom = async (kinds: readonly RunnerJobKind[], slots: number) =>
    (await countClaimed(db, runner, kinds)) < slots ? kinds : [];
  const free = [
    ...(await hasRoom(LONG_JOB_KINDS, runner.maxConcurrency)),
    ...(await hasRoom(SHORT_JOB_KINDS, SHORT_JOB_SLOTS)),
  ];
  return asked ? free.filter((kind) => asked.includes(kind)) : free;
}

/**
 * Gives the runner the oldest job it can do, or null. Two runners asking at once never get the same one. `asked` limits
 * it to some kinds of jobs.
 */
export async function claimJob(
  ctx: AppContext,
  runner: RunnerRow,
  asked?: readonly RunnerJobKind[],
): Promise<RunnerJob | null> {
  return write(ctx, systemCaller(runner.workspaceId), async (w) => {
    const { runners: r, executions: x } = schema;
    // Holding the runner's row makes its own simultaneous claims take turns, so maxConcurrency holds.
    const [current] = await w.tx
      .select()
      .from(r)
      .where(and(eq(r.workspaceId, w.workspaceId), eq(r.id, runner.id)))
      .for("update");
    if (!current) throw unauthorized("This runner was removed from HELIX");
    const room = await kindsWithRoom(w.tx, current, asked);
    if (room.length === 0) return null;
    const agents = current.capabilities.filter((c) => c.available).map((c) => c.kind);
    const [next] = await w.tx
      .select({ job: j, execution: x })
      .from(j)
      .innerJoin(x, and(eq(x.workspaceId, j.workspaceId), eq(x.id, j.executionId)))
      .where(
        and(
          eq(j.workspaceId, w.workspaceId),
          eq(j.state, "queued"),
          inArray(j.kind, room),
          eq(j.environment, current.environment),
          or(isNull(j.runnerId), eq(j.runnerId, current.id)),
          or(isNull(j.requiresAgent), inArray(j.requiresAgent, agents)),
          sql`not (coalesce(${j.payload}->'declinedBy', '[]'::jsonb) ? ${current.id}::text)`,
        ),
      )
      .orderBy(asc(j.createdAt), asc(j.id))
      .limit(1)
      // Skipping instead of waiting also means this can never deadlock with a write that holds the execution.
      .for("update", { of: [j, x], skipLocked: true });
    if (!next) return null;

    const leaseToken = createSecret("hlx_lse");
    const { eventOffset: _offset, startedAt: _startedAt, reported: _reported, ...payload } = next.job.payload;
    const [claimed] = await w.tx
      .update(j)
      .set({
        state: "claimed",
        control: "continue",
        claimedBy: current.id,
        leaseTokenHash: sha256(leaseToken),
        leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        attempts: next.job.attempts + 1,
        payload,
      })
      .where(eq(j.id, next.job.id))
      .returning();
    const job = found(claimed, "Job");
    const answer = await describeJob(w, job, next.execution, current, leaseToken);
    if (job.kind === "execute")
      await moveExecution(w, next.execution, "preparing", {
        runnerId: current.id,
        currentActivity: `Preparing the repository on ${current.name}`,
      });
    if (job.kind === "verify")
      await updateExecution(w, next.execution.id, {
        currentActivity: `Running the checks in a clean checkout on ${current.name}`,
      });
    await syncRunner(w, current.id);
    return answer;
  });
}

/** Everything the runner needs, with credentials made for this lease. Never store or log the result. */
async function describeJob(
  w: Write,
  job: RunnerJobRow,
  execution: ExecutionRow,
  runner: RunnerRow,
  leaseToken: string,
): Promise<RunnerJob> {
  const [row] = await w.tx
    .select()
    .from(schema.repositories)
    .where(and(eq(schema.repositories.workspaceId, w.workspaceId), eq(schema.repositories.id, execution.repositoryId)));
  const { id, provider, name, location, defaultBranch, config } = found(row, "Repository");
  const gitToken = provider === "github" ? await gitTokenOf(w, location) : null;
  const common = {
    jobId: job.id,
    leaseToken,
    executionId: execution.id,
    repository: { id, provider, name, location, defaultBranch, config },
    headBranch: found(execution.headBranch, "Branch"),
  };
  if (job.kind === "execute") {
    const { issue, agent } = await loadSubject(w, execution);
    return {
      kind: "execute",
      ...common,
      executionNumber: execution.number,
      issueIdentifier: issue.identifier,
      issueTitle: issue.title,
      baseBranch: execution.baseBranch,
      resume: resumeInfo(job, execution, runner),
      agent: { kind: agent.kind as AgentKind, model: agent.model, command: agent.command },
      prompt: execution.prompt,
      files: execution.files,
      permissions: execution.permissions,
      limits: remainingLimits(execution.limits, spentBefore(job)),
      whole: { limits: execution.limits, ...spentBefore(job) },
      credentials: {
        gitToken,
        mcpToken: await issueExecutionToken(w, execution, agent.name),
      },
    } satisfies RunnerExecuteJob;
  }
  const headSha = found(execution.headSha, "Proposed commit");
  const credentials = { gitToken };
  if (job.kind === "verify")
    return { kind: "verify", ...common, baseSha: found(execution.baseSha, "Base commit"), headSha, credentials };
  if (job.kind === "push") return { kind: "push", ...common, headSha, credentials };
  const { pullRequestId, method, message } = job.payload as { pullRequestId: string; method: "merge"; message: string };
  return {
    kind: "merge",
    ...common,
    pullRequestId,
    baseBranch: execution.baseBranch,
    headSha,
    method,
    message,
    credentials,
  };
}

async function gitTokenOf(w: Write, location: string): Promise<string | null> {
  try {
    return gitTokenFor(await connectedGitHub(w.ctx, w.workspaceId, w.tx), location);
  } catch (error) {
    // The token cannot be decrypted after the server's secret key changed. Failing here would block every job queued
    // behind this one. Without a token, a private repository fails to clone and the run says so.
    w.ctx.log.error({ err: error, workspace: w.workspaceId }, "the stored GitHub token cannot be read");
    return null;
  }
}

/**
 * Where to continue a paused, lost or follow-up run. The agent's session and any commits are on the machine that made
 * them, so another runner starts again from the same base commit, or from earlier commits that were pushed.
 */
function resumeInfo(job: RunnerJobRow, execution: ExecutionRow, runner: RunnerRow): ResumePoint | null {
  // Set for a follow-up. Unless its commits are on GitHub, the job only goes to the runner that has them.
  const start = (job.payload.resume as ResumePoint | undefined) ?? null;
  if (!execution.baseSha) return start;
  if (execution.runnerId !== runner.id) {
    const headSha = job.payload.resumeOnGitHub ? (start?.headSha ?? null) : null;
    return { sessionRef: null, baseSha: execution.baseSha, headSha };
  }
  return {
    sessionRef: execution.sessionRef ?? start?.sessionRef ?? null,
    baseSha: execution.baseSha,
    headSha: execution.headSha ?? start?.headSha ?? null,
  };
}

async function issueExecutionToken(w: Write, execution: ExecutionRow, agentName: string): Promise<string> {
  await revokeExecutionTokens(w, execution.id);
  const secret = createSecret("hlx_exe");
  await w.tx.insert(schema.apiTokens).values({
    id: createId("token"),
    workspaceId: w.workspaceId,
    kind: "execution",
    name: agentName,
    tokenHash: sha256(secret),
    scopes: ["workspace.read"],
    executionId: execution.id,
    expiresAt: new Date(Date.now() + EXECUTION_TOKEN_MS),
  });
  return secret;
}

async function revokeExecutionTokens(w: Write, executionId: string): Promise<void> {
  const t = schema.apiTokens;
  await w.tx
    .update(t)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(t.workspaceId, w.workspaceId),
        eq(t.kind, "execution"),
        eq(t.executionId, executionId),
        isNull(t.revokedAt),
      ),
    );
}

/* ───────────── Leases ───────────── */

export interface Leased {
  job: RunnerJobRow;
  execution: ExecutionRow;
}

async function lockJob(w: Write, jobId: string, executionId: string): Promise<Leased> {
  // Always the execution first: control and review lock in the same order.
  const execution = await lockExecution(w, executionId);
  const [job] = await w.tx
    .select()
    .from(j)
    .where(and(eq(j.workspaceId, w.workspaceId), eq(j.id, jobId)))
    .for("update");
  return { execution, job: found(job, "Job") };
}

/**
 * Runs `work` for the runner that holds the lease, or answers 409 `stale`. A lease that is past its time but was not
 * taken away yet still counts: the row lock decides, so either this call or the recovery task wins, never both.
 * `whenFinished` answers a repeated finish whose first response got lost.
 */
export async function withLease<T>(
  ctx: AppContext,
  runner: RunnerRow,
  jobId: string,
  leaseToken: string,
  work: (w: Write, leased: Leased) => Promise<T>,
  whenFinished?: () => T,
): Promise<T> {
  const [known] = await ctx.db
    .select({ executionId: j.executionId, payload: j.payload })
    .from(j)
    .where(and(eq(j.workspaceId, runner.workspaceId), eq(j.id, jobId)));
  const { executionId, payload } = found(known, "Job");
  return write(ctx, jobCaller(runner.workspaceId, payload), async (w) => {
    const leased = await lockJob(w, jobId, executionId);
    const { job } = leased;
    const holds =
      job.claimedBy === runner.id && job.leaseTokenHash !== null && safeEqual(sha256(leaseToken), job.leaseTokenHash);
    if (holds && job.state === "claimed") return work(w, leased);
    if (holds && whenFinished && job.state !== "queued") return whenFinished();
    throw stale("This job is no longer yours. Its lease ended, so stop working on it.");
  });
}

export async function extendLease(w: Write, job: RunnerJobRow): Promise<RunnerJobRow["control"]> {
  await w.tx
    .update(j)
    .set({ leaseExpiresAt: new Date(Date.now() + LEASE_MS) })
    .where(eq(j.id, job.id));
  return job.control;
}

/** Ends a lease and everything that was only valid during it. */
async function endLease(w: Write, job: RunnerJobRow, patch: Partial<typeof j.$inferInsert>): Promise<void> {
  await w.tx
    .update(j)
    .set({ leaseExpiresAt: null, ...patch })
    .where(eq(j.id, job.id));
  if (job.kind === "execute") await revokeExecutionTokens(w, job.executionId);
  if (job.claimedBy) await syncRunner(w, job.claimedBy);
}

/* ───────────── How jobs end ───────────── */

export interface JobOutcome {
  outcome: "succeeded" | "failed" | "paused" | "canceled" | "declined";
  failureReason: FailureReason | null;
  failureDetail: string | null;
  mergeSha: string | null;
  mergeProblem?: MergeProblem | null | undefined;
  usage?: ExecutionUsage | null | undefined;
}

type EndJob = (w: Write, leased: Leased, result: JobOutcome, actor: Actor) => Promise<unknown>;
const HELIX: Actor = { type: "system", id: null, name: "HELIX" };
const JOB_STATE = { succeeded: "succeeded", failed: "failed", paused: "canceled", canceled: "canceled" } as const;

/** The runner says how its job went. What that means for the execution depends on the kind of job. */
export async function finishJob(w: Write, leased: Leased, runner: RunnerRow, answer: JobOutcome): Promise<void> {
  if (answer.outcome === "declined" && (await passOn(w, leased, runner))) return;
  const result = { ...answer, outcome: answer.outcome === "declined" ? "failed" : answer.outcome } as const;
  await endLease(w, leased.job, { state: JOB_STATE[result.outcome], finishedAt: new Date() });
  await END[leased.job.kind](w, leased, result, runnerActor(runner));
}

/** A folder is on one machine, so the wrong runner may take a run first. False when nobody else could do it now. */
async function passOn(w: Write, { job, execution }: Leased, runner: RunnerRow): Promise<boolean> {
  if (job.kind !== "execute" || job.runnerId !== null || job.control !== "continue" || !isActive(execution))
    return false;
  const declinedBy = [...((job.payload.declinedBy as string[] | undefined) ?? []), runner.id];
  if ((await othersFor(w, job, declinedBy)).length === 0) return false;
  await endLease(w, job, {
    state: "queued",
    claimedBy: null,
    leaseTokenHash: null,
    // It was only asked, so this does not use up an attempt.
    attempts: job.attempts - 1,
    payload: { ...job.payload, declinedBy },
  });
  const why = `${runner.name} does not have this repository. Waiting for another runner`;
  await moveExecution(w, execution, "queued", { currentActivity: why, runnerId: null });
  await appendEvent(w, execution.id, { kind: "state", level: "info", title: why, detail: null });
  await w.tx.execute(sql`select pg_notify(${RUNNER_JOB_CHANNEL}, ${w.workspaceId})`);
  return true;
}

const isOpen = (status: string | null | undefined) => !status || ["pending", "running", "stale"].includes(status);

/** For a job that ends without saying what it used. */
async function countReported(w: Write, { job, execution }: Leased): Promise<void> {
  if (job.payload.reported) await updateExecution(w, execution.id, { usage: usageSoFar(job, execution) });
}

/**
 * The checks run the code that the agent wrote. A run that may not run commands would do so all the same if HELIX
 * started them by itself, so that takes a person: "Verify again" on the run.
 */
async function skipChecks(w: Write, execution: ExecutionRow, actor: Actor): Promise<ExecutionRow> {
  let latest = execution;
  for (const level of ["automated_tests", "independent"] as const) {
    if (!isOpen(latest.evidence[level])) continue;
    const recorded = await recordEvidence(w, latest, {
      level,
      status: "skipped",
      source: "runner",
      actor,
      headSha: latest.headSha,
      summary: "Not run, because this run may not run commands.",
    });
    latest = recorded.execution;
  }
  return latest;
}

const endExecute: EndJob = async (w, { job, execution }, result, actor) => {
  // A run that failed or was stopped cost something too.
  if (result.usage) await updateExecution(w, execution.id, { usage: totalUsage(job, result.usage) });
  else await countReported(w, { job, execution });
  // The proposal may have ended the run already, for example because nothing was changed.
  if (!isActive(execution)) return;
  if (job.control === "cancel" || result.outcome === "canceled")
    return execution.state === "verifying" ? stopChecks(w, execution) : cancelExecution(w, execution);
  if (result.outcome === "paused") {
    if (job.control === "pause") return pauseExecution(w, execution);
    const unknown = unknownSpending(job, execution, result.usage);
    // Going on with a full limit could cost a multiple of what somebody allowed, so a person decides.
    if (unknown)
      return pauseExecution(w, execution, {
        runner: actor.name,
        reason: `The runner was stopped. HELIX does not go on by itself, because it cannot know how much of the ${unknown} limit was used. Resume the run to go on.`,
      });
    // Nobody asked for this pause: the runner is closing. The mark is how the run finds its way back to it.
    const payload = { ...job.payload, stoppedWith: job.claimedBy };
    await w.tx.update(j).set({ payload }).where(eq(j.id, job.id));
    const reason = result.failureDetail ?? "The runner was stopped. The run goes on once it is back.";
    return pauseExecution(w, execution, { runner: actor.name, reason });
  }
  if (result.outcome === "failed")
    return failExecution(w, execution, result.failureReason ?? "agent_error", result.failureDetail);
  if (execution.state !== "verifying")
    return failExecution(w, execution, "internal", "The runner reported success without saying what the agent did.");
  if (execution.filesChanged === 0) return readyExecution(w, execution);
  if (!execution.permissions.runCommands) return readyExecution(w, await skipChecks(w, execution, actor));
  if (!isOpen(execution.evidence.automated_tests)) return enqueueVerification(w, execution);
  const recorded = await recordEvidence(w, execution, {
    level: "automated_tests",
    status: "skipped",
    source: "runner",
    actor,
    headSha: execution.headSha,
    summary: "The runner finished without reporting any check.",
  });
  return enqueueVerification(w, recorded.execution);
};

const endVerify: EndJob = async (w, { job, execution }, result, actor) => {
  if (execution.state !== "verifying") return;
  if (job.control === "cancel") return stopChecks(w, execution);
  const { independent } = execution.evidence;
  const failed = result.outcome === "failed";
  // Normally the checks were recorded already. This covers a checkout that never got that far.
  if (!isOpen(independent) && !(failed && independent === "passed")) return readyExecution(w, execution);
  const recorded = await recordEvidence(w, execution, {
    level: "independent",
    status: failed ? "failed" : "skipped",
    source: "runner",
    actor,
    headSha: execution.headSha,
    summary: `The checks did not run to the end in a clean checkout. ${result.failureDetail ?? ""}`
      .trim()
      .slice(0, 2000),
  });
  return readyExecution(w, recorded.execution);
};

const endPush: EndJob = async (w, { job, execution }, result) => {
  if (result.outcome !== "succeeded")
    return reportFollowThroughFailure(
      w,
      execution,
      "execution.push_failed",
      "the branch could not be pushed",
      result.failureDetail ?? "The runner did not say why.",
    );
  await recordRunActivity(w, execution, "execution.branch_pushed", { branch: execution.headBranch });
  const requested = job.payload.openPullRequest as { draft: boolean; again?: boolean } | undefined;
  if (!requested && !execution.permissions.openPullRequest)
    return updateExecution(w, execution.id, { currentActivity: null });
  return openAfterPush(w, execution, requested?.draft ?? false, requested?.again);
};

const endMerge: EndJob = async (w, { job, execution }, { outcome, mergeSha, failureDetail, mergeProblem }) => {
  if (outcome === "succeeded" && mergeSha)
    return markMerged(w, job.payload.pullRequestId as string, { mergeSha, mergedAt: new Date() });
  await savePullRequest(w, job.payload.pullRequestId as string, { mergeRequestedAt: null });
  return reportFollowThroughFailure(
    w,
    execution,
    "pull_request.merge_failed",
    "the change could not be merged",
    failureDetail ?? "The runner did not report a merge commit.",
    mergeProblem ? { problem: cleanProblem(mergeProblem) } : {},
  );
};

const cleanProblem = (problem: MergeProblem): MergeProblem =>
  problem.kind === "checked_out" ? { ...problem, path: storable(problem.path) } : problem;

const END: Record<RunnerJobRow["kind"], EndJob> = {
  execute: endExecute,
  verify: endVerify,
  push: endPush,
  merge: endMerge,
};

/** The runner that held or was meant to hold this job is gone. Try again if that can work, else settle it honestly. */
async function loseJob(w: Write, leased: Leased, why: string, runnerIsGone: boolean): Promise<void> {
  const { job, execution } = leased;
  // The agent had handed in its work, so only the checks are missing. Starting it again would cost money for nothing.
  if (job.kind === "execute" && job.control === "continue" && execution.state === "verifying" && execution.headSha) {
    await endLease(w, job, { state: "failed", leaseTokenHash: null, finishedAt: lastSignOfLife(job) });
    await appendEvent(w, execution.id, { kind: "state", level: "warn", title: why, detail: null });
    const settled = await abandonEvidence(w, execution, CHECK_INTERRUPTED);
    await (runnerIsGone || settled.filesChanged === 0 ? readyExecution : enqueueVerification)(w, settled);
    return;
  }
  // Starting again with a full limit could cost a multiple of what somebody allowed, so a person decides.
  const unknown = job.kind === "execute" ? unknownSpending(job, execution) : null;
  const mayRetry = !unknown && (!runnerIsGone || job.runnerId === null);
  if (mayRetry && job.control === "continue" && job.attempts < MAX_ATTEMPTS) return retryJob(w, leased, why);
  await endLease(w, job, {
    state: job.control === "continue" ? "failed" : "canceled",
    leaseTokenHash: null,
    finishedAt: lastSignOfLife(job),
  });
  const lost: JobOutcome = {
    // A verification that never finished is recorded as not run, which is what happened.
    outcome: job.kind === "verify" ? "canceled" : job.control === "pause" ? "paused" : "failed",
    failureReason: "runner_lost",
    failureDetail: [
      why,
      unknown &&
        `HELIX did not start the agent again by itself, because it cannot know how much of the ${unknown} limit was used.`,
      job.kind === "execute" && (await whereWorkIs(w, leased)),
    ]
      .filter(Boolean)
      .join(" "),
    mergeSha: null,
  };
  await END[job.kind](w, { job, execution }, lost, HELIX);
}

/** The one runner that can do this job, or null when any that fits may take it. */
async function tiedTo(w: Write, job: RunnerJobRow): Promise<RunnerRow | null> {
  if (!job.runnerId) return null;
  const r = schema.runners;
  const [runner] = await w.tx
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, w.workspaceId), eq(r.id, job.runnerId)));
  return runner ?? null;
}

const describeTie = (job: RunnerJobRow, { name, lastSeenAt }: RunnerRow): string =>
  !isRunnerOnline(lastSeenAt)
    ? `Waiting for ${name}, which is offline`
    : `Waiting for ${name}${job.kind === "verify" ? " to run the checks in a clean checkout" : ""}`;

/** What a run says it waits for has to stay true when the only runner that can take it goes away or comes back. */
async function describeWaitingFor(w: Write, runnerId: string): Promise<void> {
  const waiting = await w.tx
    .select({ id: j.id, executionId: j.executionId })
    .from(j)
    .where(
      and(
        eq(j.workspaceId, w.workspaceId),
        eq(j.runnerId, runnerId),
        eq(j.state, "queued"),
        inArray(j.kind, LONG_JOB_KINDS),
      ),
    )
    .orderBy(asc(j.executionId));
  for (const { id, executionId } of waiting) {
    const { job, execution } = await lockJob(w, id, executionId);
    const runner = job.state === "queued" ? await tiedTo(w, job) : null;
    const currentActivity = runner && describeTie(job, runner);
    if (currentActivity && currentActivity !== execution.currentActivity)
      await updateExecution(w, executionId, { currentActivity });
  }
}

/** A runner that is gone cannot say what the agent had changed, but people can go and look. */
async function whereWorkIs(w: Write, { job, execution }: Leased): Promise<string | null> {
  const r = schema.runners;
  if (!job.payload.startedAt || !execution.permissions.editFiles || !job.claimedBy) return null;
  const [runner] = await w.tx
    .select({ name: r.name })
    .from(r)
    .where(and(eq(r.workspaceId, w.workspaceId), eq(r.id, job.claimedBy)));
  if (!runner) return null;
  return `What the agent had changed until then did not reach HELIX. If there is any, it is on the machine of ${runner.name}, in ${execution.id} under "work" in the runner's own folder.`;
}

async function retryJob(w: Write, { job, execution }: Leased, why: string): Promise<void> {
  const { startedAt: _, reported: _reported, ...payload } = job.payload;
  if (job.kind === "execute") {
    payload.spent = spentAfter(job, execution);
    await countReported(w, { job, execution });
  }
  await endLease(w, job, { state: "queued", claimedBy: null, leaseTokenHash: null, payload });
  const home = await tiedTo(w, job);
  const next = home ? describeTie(job, home) : `Trying again, attempt ${job.attempts + 1} of ${MAX_ATTEMPTS}`;
  const currentActivity = home ? next : `${why} ${next}`;
  if (job.kind === "execute" && isActive(execution)) {
    await abandonEvidence(w, execution, CHECK_INTERRUPTED);
    await moveExecution(w, execution, "queued", { currentActivity });
  }
  if (job.kind === "verify") {
    await updateExecution(w, execution.id, { currentActivity });
    await recordEvidence(w, execution, {
      level: "independent",
      status: "pending",
      source: "runner",
      actor: HELIX,
      headSha: execution.headSha,
      summary: currentActivity,
    });
  }
  await appendEvent(w, execution.id, { kind: "state", level: "warn", title: why, detail: next });
  await w.tx.execute(sql`select pg_notify(${RUNNER_JOB_CHANNEL}, ${w.workspaceId})`);
}

/** Takes jobs back from runners that stopped responding. Safe to run on several instances at once. */
export async function expireLeases(ctx: AppContext): Promise<void> {
  const expired = await ctx.db
    .select()
    .from(j)
    .where(and(eq(j.state, "claimed"), lt(j.leaseExpiresAt, new Date())))
    .orderBy(asc(j.leaseExpiresAt))
    .limit(200);
  for (const candidate of expired) {
    await write(ctx, jobCaller(candidate.workspaceId, candidate.payload), async (w) => {
      const leased = await lockJob(w, candidate.id, candidate.executionId);
      const { state, leaseExpiresAt } = leased.job;
      // A heartbeat may have arrived since.
      if (state !== "claimed" || !leaseExpiresAt || leaseExpiresAt > new Date()) return;
      await loseJob(w, leased, "The runner stopped responding.", false);
    });
  }
}

/** A person removes a runner: revoke its token and settle everything that depended on it. */
export async function removeRunner(w: Write, id: string): Promise<void> {
  const r = schema.runners;
  const [row] = await w.tx
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, w.workspaceId), eq(r.id, id)))
    .for("update");
  const runner = found(row, "Runner");
  const affected = await w.tx
    .select({ id: j.id, executionId: j.executionId })
    .from(j)
    .where(
      and(
        eq(j.workspaceId, w.workspaceId),
        or(and(eq(j.state, "claimed"), eq(j.claimedBy, id)), and(eq(j.state, "queued"), eq(j.runnerId, id))),
      ),
    )
    .orderBy(asc(j.executionId));
  for (const { id: jobId, executionId } of affected) {
    const leased = await lockJob(w, jobId, executionId);
    if (["queued", "claimed"].includes(leased.job.state)) await loseJob(w, leased, `${runner.name} was removed.`, true);
  }
  await w.tx.delete(r).where(eq(r.id, id));
  await w.tx
    .update(schema.apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.apiTokens.workspaceId, w.workspaceId), eq(schema.apiTokens.id, runner.tokenId)));
  w.remove("runners", id);
  await w.audit("runner.removed", { type: "runner", id }, { name: runner.name });
}

/* ───────────── Waiting for work ───────────── */

/** Wakes long polls the moment a job is queued, on whichever instance that happened. */
export class JobBell {
  private readonly waiting = new Map<string, Set<() => void>>();

  ring(workspaceId: string): void {
    for (const wake of this.waiting.get(workspaceId) ?? []) wake();
  }

  /** Resolves on the next ring or after `ms`. Start waiting before looking for work, or a ring in between is missed. */
  wait(workspaceId: string, ms: number): { done: Promise<void>; stop: () => void } {
    const set = this.waiting.get(workspaceId) ?? new Set();
    this.waiting.set(workspaceId, set);
    let stop = () => {};
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => stop(), ms);
      stop = () => {
        clearTimeout(timer);
        set.delete(stop);
        if (set.size === 0 && this.waiting.get(workspaceId) === set) this.waiting.delete(workspaceId);
        resolve();
      };
      set.add(stop);
    });
    return { done, stop };
  }
}
