import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  LONG_JOB_KINDS,
  type RunnerBody,
  type RunnerJob,
  type RunnerJobKind,
  type RunnerWork,
  SHORT_JOB_KINDS,
  SHORT_JOB_SLOTS,
} from "@helix/contracts";
import { type Capability, detectAgents } from "./agents/index.ts";
import { Api, ApiFailure, backoff, explainFailure, isRefusal, isTransient } from "./api.ts";
import type { Config } from "./config.ts";
import { JobControl, JobFailure } from "./control.ts";
import { withinBudget } from "./diff.ts";
import { type Env, secretValues } from "./env.ts";
import { EventStream } from "./events.ts";
import { Queues } from "./files.ts";
import { GitError } from "./git.ts";
import { type JobContext, jobApi, type Outcome } from "./jobs/context.ts";
import { execute, SMALL_PROPOSAL_BYTES } from "./jobs/execute.ts";
import { MergeRefused, merge } from "./jobs/merge.ts";
import { push } from "./jobs/push.ts";
import { verify } from "./jobs/verify.ts";
import { lockWorkDir } from "./lock.ts";
import { createLogger, type Logger } from "./log.ts";
import { Redactor } from "./redact.ts";
import { storable } from "./text.ts";
import { VERSION } from "./version.ts";
import { whyNoJobs } from "./windows-jobs.ts";
import { Workspaces } from "./workspaces.ts";

const HEARTBEAT_TIMEOUT_MS = 15_000;

export interface Timing {
  claimSeconds: number;
  heartbeatMs: number;
  helloMs: number;
  eventsMs: number;
  retryMs: number;
  minuteMs: number;
  /** How long jobs may take to report and tidy up once the runner is asked to stop. */
  shutdownMs: number;
}

export const TIMING: Timing = {
  claimSeconds: 25,
  // Also how long a quiet agent may go on after someone stopped it.
  heartbeatMs: 5_000,
  helloMs: 5 * 60_000,
  eventsMs: 400,
  retryMs: 500,
  minuteMs: 60_000,
  shutdownMs: 20_000,
};

export interface RunnerOptions {
  config: Config;
  env: Env;
  timing?: Partial<Timing>;
  /** Where log lines go. Defaults to stderr. */
  write?: (line: string) => void;
}

/** Waits, unless the signal ends it early. */
const pause = (ms: number, signal: AbortSignal): Promise<void> => delay(ms, undefined, { signal }).catch(() => {});

export const platformName = (): string => `${process.platform} ${process.arch}`;

/** Works on jobs until the signal fires, then stops them cleanly. Rejects when HELIX refuses the token. */
export async function runRunner(options: RunnerOptions, signal: AbortSignal): Promise<void> {
  const { config, env } = options;
  await mkdir(config.workDir, { recursive: true, mode: 0o700 });
  const unlock = await lockWorkDir(config.workDir);
  try {
    await new Runner(options, { ...TIMING, ...options.timing }, env).run(signal);
  } finally {
    await unlock();
  }
}

class Runner {
  private readonly redactor: Redactor;
  private readonly log: Logger;
  private readonly api: Api;
  private readonly workspaces: Workspaces;
  private readonly active = new Map<Promise<void>, JobControl>();
  /** Several loops ask HELIX for work, and one line about a lost connection is enough. */
  private isCutOff = false;
  /** Fires with the error when HELIX refuses the token, whichever part of the runner hears of it first. */
  private readonly refusal = new AbortController();
  /** A run that comes back while its previous job is still tidying up waits for that. */
  private readonly perExecution = new Queues();

  constructor(
    private readonly options: RunnerOptions,
    private readonly timing: Timing,
    private readonly env: Env,
  ) {
    const { url, token, workDir, allowPaths } = options.config;
    this.redactor = new Redactor([token, ...secretValues(env)]);
    this.log = createLogger(this.redactor, options.write);
    this.api = new Api({ url, token, retryMs: timing.retryMs });
    this.workspaces = new Workspaces({ workDir, allowPaths, env, log: this.log });
  }

  async run(signal: AbortSignal): Promise<void> {
    const { config } = this.options;
    await this.workspaces.create();
    await this.workspaces.prune();
    const agents = await detectAgents(this.env, config.workDir, config.agents);
    for (const { kind, available, version, note } of agents)
      this.log.info(`${kind}: ${available ? (version ?? note) : note}`);
    // Not waited for, because it takes a moment and only the first agent needs it.
    if (process.platform === "win32")
      void whyNoJobs().then((why) => {
        if (why)
          this.log.warn(
            `Windows does not let HELIX keep an agent's programs together, so what an agent starts in the background may stay behind: ${why}`,
          );
      });
    if (!(await this.greet(agents, signal))) return;

    // A refused token ends the runner, whichever of the loops finds out first.
    const ending = new AbortController();
    const either = AbortSignal.any([signal, ending.signal, this.refusal.signal]);
    const loop = (task: Promise<void>) => task.finally(() => ending.abort());
    // Each asks for its own kinds of jobs, so approved work is pushed and merged while an agent is still busy.
    const ended = await Promise.allSettled([
      loop(this.claimJobs(LONG_JOB_KINDS, config.concurrency, either)),
      loop(this.claimJobs(SHORT_JOB_KINDS, SHORT_JOB_SLOTS, either)),
      loop(this.keepGreeting(either)),
    ]);
    await this.stopJobs();
    this.refusal.signal.throwIfAborted();
    for (const result of ended) if (result.status === "rejected") throw result.reason;
  }

  private hello(agents: Capability[], starting: boolean): RunnerBody<"hello"> {
    return {
      starting,
      version: VERSION,
      platform: platformName(),
      capabilities: agents,
      maxConcurrency: this.options.config.concurrency,
    };
  }

  /** The first contact. Keeps trying while HELIX is down, since both are often started together. */
  private async greet(agents: Capability[], signal: AbortSignal): Promise<boolean> {
    const { name, url, concurrency } = this.options.config;
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const answer = await this.api.call("hello", this.hello(agents, true), { signal });
        this.log.info(
          `${name} is connected to ${url} as "${answer.name}" (${answer.environment}), ready for ${concurrency} at a time`,
        );
        return true;
      } catch (error) {
        if (signal.aborted) break;
        if (!isTransient(error)) throw error;
        if (attempt === 0)
          this.log.warn(`HELIX at ${url} cannot be reached: ${explainFailure(error)}. Trying again until it answers.`);
        await pause(backoff(attempt, this.timing.retryMs), signal);
      }
    }
    return false;
  }

  /** Agents are installed and updated while the runner is up, so what it can do is announced again now and then. */
  private async keepGreeting(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await pause(this.timing.helloMs, signal);
      if (signal.aborted) return;
      try {
        const { workDir, agents } = this.options.config;
        const found = await detectAgents(this.env, workDir, agents);
        await this.api.call("hello", this.hello(found, false), { signal });
      } catch (error) {
        if (signal.aborted) return;
        if (isRefusal(error)) throw error;
        this.log.warn(`HELIX did not take the greeting: ${explainFailure(error)}`);
      }
    }
  }

  /**
   * Jobs of both loops can work in one repository at the same time. That is as safe as two agents at once: each has a
   * working copy of its own, `Workspaces` lets changes to a repository take turns, and a merge moves the base branch
   * only from where it began.
   */
  private async claimJobs(kinds: readonly RunnerJobKind[], slots: number, signal: AbortSignal): Promise<void> {
    const { claimSeconds, retryMs } = this.timing;
    const aborted = untilAborted(signal);
    const working = new Set<Promise<void>>();
    let failures = 0;
    while (!signal.aborted) {
      if (working.size >= slots) {
        await Promise.race([...working, aborted]);
        continue;
      }
      try {
        const timeoutMs = (claimSeconds + 15) * 1000;
        const { job } = await this.api.call(
          "claim",
          { waitSeconds: claimSeconds, kinds: [...kinds] },
          { signal, timeoutMs },
        );
        failures = 0;
        if (this.isCutOff) this.log.info("HELIX answers again");
        this.isCutOff = false;
        if (job) {
          const running = this.begin(job);
          working.add(running);
          void running.finally(() => working.delete(running));
        }
      } catch (error) {
        if (signal.aborted) return;
        if (isRefusal(error)) throw error;
        if (!this.isCutOff) this.log.warn(`No answer from HELIX: ${explainFailure(error)}. Trying again.`);
        this.isCutOff = true;
        await pause(backoff(failures++, retryMs), signal);
      }
    }
  }

  private begin(job: RunnerJob): Promise<void> {
    const control = new JobControl((error) => this.endRefused(error));
    const running = this.perExecution
      .run(job.executionId, () => this.work(job, control))
      .catch((error: unknown) =>
        this.log.error(`Job ${job.jobId} ended unexpectedly: ${error instanceof Error ? error.stack : String(error)}`),
      )
      .finally(() => this.active.delete(running));
    this.active.set(running, control);
    return running;
  }

  /** Somebody removed this runner, perhaps because of what an agent is doing, so every agent stops now. */
  private endRefused(error: unknown): void {
    if (this.refusal.signal.aborted) return;
    this.refusal.abort(error);
    for (const control of this.active.values()) control.halt("refused");
  }

  private async stopJobs(): Promise<void> {
    if (this.active.size === 0) return;
    this.log.info(`Stopping ${this.active.size} ${this.active.size === 1 ? "job" : "jobs"}`);
    for (const control of this.active.values()) control.halt("shutdown");
    const patience = new AbortController();
    await Promise.race([Promise.all(this.active.keys()), pause(this.timing.shutdownMs, patience.signal)]);
    patience.abort();
  }

  private async work(job: RunnerJob, control: JobControl): Promise<void> {
    const { jobId, leaseToken } = job;
    const mcpToken = "mcpToken" in job.credentials ? job.credentials.mcpToken : null;
    const redactor = this.redactor.with([leaseToken, job.credentials.gitToken, mcpToken]);
    const log = createLogger(redactor, this.options.write);
    const events = new EventStream({
      api: this.api,
      jobId,
      leaseToken,
      control,
      redactor,
      log,
      intervalMs: this.timing.eventsMs,
      firstSeq: 0,
    });
    const cleanups: (() => Promise<void>)[] = [];
    const context: JobContext = {
      api: jobApi(this.api, jobId, leaseToken, control),
      control,
      events,
      workspaces: this.workspaces,
      redactor,
      log,
      env: this.env,
      allowedAgents: this.options.config.agents,
      url: this.options.config.url,
      minuteMs: this.timing.minuteMs,
      usage: null,
      unfinished: null,
      isReported: false,
      afterwards: (task) => void cleanups.push(task),
    };
    const ended = new AbortController();
    const beating = this.heartbeat(job, control, log, ended.signal);
    const stopBeating = () => {
      ended.abort();
      return beating;
    };
    log.info(`Started ${job.kind} job ${jobId}`);
    try {
      const outcome = await this.outcomeOf(job, context);
      if (outcome) {
        await events.flush();
        // A heartbeat that overtakes the end of its job would be told that the lease is gone.
        await stopBeating();
        await this.finish(job, control, { ...outcome, usage: context.usage }, context.unfinished ?? null);
        context.isReported = true;
        log.info(
          `Finished ${job.kind} job ${jobId}: ${outcome.outcome}${outcome.failureDetail ? `. ${outcome.failureDetail}` : ""}`,
        );
      } else log.info(`Left ${job.kind} job ${jobId} for HELIX to hand out again`);
    } catch (error) {
      if (!control.lost.aborted) throw error;
      log.warn(
        control.haltReason === "stale"
          ? `Job ${jobId} now belongs to someone else, so this runner stopped working on it`
          : `HELIX no longer accepts this runner's token, so job ${jobId} was stopped`,
      );
    } finally {
      await stopBeating();
      events.close();
      for (const cleanup of cleanups)
        await cleanup().catch((error: unknown) =>
          log.warn(`Cleaning up after ${jobId} did not work: ${explainFailure(error)}`),
        );
    }
  }

  /** The end of a run counts more than the work it left, so work that HELIX refuses is sent smaller, then not at all. */
  private async finish(
    { jobId, leaseToken }: RunnerJob,
    control: JobControl,
    outcome: Outcome,
    unfinished: RunnerWork | null,
  ): Promise<void> {
    const attempts = unfinished
      ? [unfinished, { ...unfinished, files: withinBudget(unfinished.files, SMALL_PROPOSAL_BYTES) }, null]
      : [null];
    for (const work of attempts)
      try {
        await control.guard(
          this.api.call(
            "finish",
            { leaseToken, ...outcome, ...(work && { unfinished: work }) },
            { jobId, signal: control.lost, retryForMs: 10 * 60_000, ...(work && { timeoutMs: 120_000 }) },
          ),
        );
        return;
      } catch (error) {
        if (!work || !(error instanceof ApiFailure && [400, 413].includes(error.status))) throw error;
      }
  }

  /** What to tell HELIX. Null means nothing: the lease runs out and the job is handed out again. */
  private async outcomeOf(job: RunnerJob, context: JobContext): Promise<Outcome | null> {
    const failed = (failureReason: Outcome["failureReason"], detail: string): Outcome => ({
      outcome: "failed",
      failureReason,
      failureDetail: storable(context.redactor.text(detail)).slice(0, 5000),
      mergeSha: null,
    });
    try {
      switch (job.kind) {
        case "execute":
          return await execute(job, context);
        case "verify":
          return await verify(job, context);
        case "push":
          return await push(job, context);
        case "merge":
          return await merge(job, context);
      }
    } catch (error) {
      const { control, log } = context;
      if (control.lost.aborted) throw error;
      if (control.haltReason === "cancel")
        return { outcome: "canceled", failureReason: null, failureDetail: null, mergeSha: null };
      if (control.haltReason === "shutdown") return null;
      if (error instanceof MergeRefused) {
        const { problem } = error;
        const mergeProblem =
          problem.kind === "checked_out"
            ? { ...problem, path: storable(context.redactor.text(problem.path)).slice(0, 1000) }
            : problem;
        return { ...failed(error.reason, error.message), mergeProblem };
      }
      if (error instanceof JobFailure)
        return { ...failed(error.reason, error.message), outcome: error.elsewhere ? "declined" : "failed" };
      if (error instanceof GitError) return failed("internal", `git did not do what HELIX asked. ${error.message}`);
      log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
      return failed("internal", explainFailure(error));
    }
  }

  private async heartbeat(job: RunnerJob, control: JobControl, log: Logger, ended: AbortSignal): Promise<void> {
    const { jobId, leaseToken } = job;
    const { heartbeatMs, retryMs } = this.timing;
    let wait = heartbeatMs;
    while (!ended.aborted) {
      await pause(wait, ended);
      if (ended.aborted) return;
      try {
        const answer = await this.api.call(
          "heartbeat",
          { leaseToken },
          { jobId, signal: ended, timeoutMs: HEARTBEAT_TIMEOUT_MS },
        );
        wait = heartbeatMs;
        control.obey(answer.control);
      } catch (error) {
        if (ended.aborted) return;
        if (control.isOver(error)) return;
        if (wait === heartbeatMs) log.warn(`A heartbeat did not arrive: ${explainFailure(error)}`);
        // The lease only lasts a few heartbeats, so the next one comes sooner.
        wait = Math.min(heartbeatMs, retryMs * 4);
      }
    }
  }
}

const untilAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (signal.aborted) done();
    else signal.addEventListener("abort", () => done(), { once: true });
  });
