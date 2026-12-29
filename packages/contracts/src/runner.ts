import { z } from "zod";
import {
  changedFileSchema,
  checkResultSchema,
  commitSchema,
  executionEventSchema,
  executionUsageSchema,
  repositoryConfigSchema,
  runnerCapabilitySchema,
} from "./entities.ts";
import { agentKindSchema, repositoryProviderSchema } from "./enums.ts";
import { failureReasonSchema } from "./lifecycle.ts";
import { agentPermissionsSchema, executionLimitsSchema } from "./permissions.ts";

/**
 * Runner protocol, under /runner/v1. Authentication: `Authorization: Bearer hlx_run_...`.
 * The runner only ever calls out, so it works behind NAT and needs no open port.
 *
 * A runner holds a lease on a job. It must heartbeat within `leaseSeconds`; otherwise the API requeues
 * the job (up to 3 attempts) or fails it with `runner_lost`. Every call carries the lease token, so a
 * runner that lost its lease cannot write to a job someone else now owns (409 `stale`).
 */
export const RUNNER_PREFIX = "/runner/v1";
export const RUNNER_LEASE_SECONDS = 60;
/** In the agent's working copy. The runner puts the pictures and files of the issue there, and keeps git away from it. */
export const AGENT_FILES_FOLDER = ".helix-files";

export const runnerHelloSchema = z.object({
  version: z.string(),
  platform: z.string(),
  capabilities: z.array(runnerCapabilitySchema),
  maxConcurrency: z.number().int().min(1).max(32),
  /** The first hello after a start. Runs this runner could not take before are offered to it again. */
  starting: z.boolean().default(false),
  /** Only asks whether the address and the token are right. The runner does not count as online because of it. */
  checking: z.boolean().default(false),
});

export const agentFileSchema = z.object({
  id: z.string(),
  /** From the top of the working copy, with forward slashes. */
  path: z.string(),
  size: z.number().int(),
});
export type AgentFile = z.infer<typeof agentFileSchema>;

const repositoryRef = z.object({
  id: z.string(),
  provider: repositoryProviderSchema,
  name: z.string(),
  location: z.string(),
  defaultBranch: z.string(),
  config: repositoryConfigSchema,
});

/** execute: run an agent, then its checks. verify: checks in a clean checkout. merge / push: act on an approved commit. */
export const runnerJobSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("execute"),
    jobId: z.string(),
    leaseToken: z.string(),
    executionId: z.string(),
    executionNumber: z.number().int(),
    issueIdentifier: z.string(),
    issueTitle: z.string(),
    repository: repositoryRef,
    baseBranch: z.string(),
    headBranch: z.string(),
    /**
     * Set when continuing a paused or lost run, or an earlier one. Without `baseSha` only the session goes on, from
     * where the base branch is now.
     */
    resume: z
      .object({ sessionRef: z.string().nullable(), baseSha: z.string().nullable(), headSha: z.string().nullable() })
      .nullable(),
    agent: z.object({ kind: agentKindSchema, model: z.string().nullable(), command: z.array(z.string()) }),
    prompt: z.string(),
    /** What the brief says is in AGENT_FILES_FOLDER. Fetched one by one with `runnerFileRoute`. */
    files: z.array(agentFileSchema).default([]),
    permissions: agentPermissionsSchema,
    /** What is left for this job. */
    limits: executionLimitsSchema,
    /** What was set for the whole run and what earlier jobs used of it, so that messages name numbers people know. */
    whole: z.object({ limits: executionLimitsSchema, usage: executionUsageSchema, minutes: z.number() }).optional(),
    /** Short-lived, read-only by default, for git over HTTPS and for the HELIX MCP server. Never written to disk or logs. */
    credentials: z.object({
      gitToken: z.string().nullable(),
      mcpToken: z.string().nullable(),
    }),
  }),
  z.object({
    kind: z.literal("verify"),
    jobId: z.string(),
    leaseToken: z.string(),
    executionId: z.string(),
    repository: repositoryRef,
    baseSha: z.string(),
    headSha: z.string(),
    headBranch: z.string(),
    credentials: z.object({ gitToken: z.string().nullable() }),
  }),
  z.object({
    kind: z.literal("push"),
    jobId: z.string(),
    leaseToken: z.string(),
    executionId: z.string(),
    repository: repositoryRef,
    headBranch: z.string(),
    headSha: z.string(),
    credentials: z.object({ gitToken: z.string().nullable() }),
  }),
  z.object({
    kind: z.literal("merge"),
    jobId: z.string(),
    leaseToken: z.string(),
    executionId: z.string(),
    pullRequestId: z.string(),
    repository: repositoryRef,
    baseBranch: z.string(),
    headBranch: z.string(),
    headSha: z.string(),
    method: z.enum(["merge", "squash"]),
    message: z.string(),
    credentials: z.object({ gitToken: z.string().nullable() }),
  }),
]);
export type RunnerJob = z.infer<typeof runnerJobSchema>;
export type RunnerExecuteJob = Extract<RunnerJob, { kind: "execute" }>;
export type RunnerVerifyJob = Extract<RunnerJob, { kind: "verify" }>;
export type RunnerPushJob = Extract<RunnerJob, { kind: "push" }>;
export type RunnerMergeJob = Extract<RunnerJob, { kind: "merge" }>;

/**
 * Pushing and merging take seconds. They have a slot of their own on every runner, next to `maxConcurrency`, so
 * approved work does not wait until an agent is done.
 */
export const LONG_JOB_KINDS = ["execute", "verify"] as const;
export const SHORT_JOB_KINDS = ["push", "merge"] as const;
export const SHORT_JOB_SLOTS = 1;
const jobKindSchema = z.enum([...LONG_JOB_KINDS, ...SHORT_JOB_KINDS]);
export type RunnerJobKind = z.infer<typeof jobKindSchema>;

/** Why a merge was refused, when a person can do something about it. The words are in `failureDetail`. */
export const mergeProblemSchema = z.discriminatedUnion("kind", [
  /** Moving the base branch would change files under whoever works in that folder. */
  z.object({ kind: z.literal("checked_out"), path: z.string().max(1000) }),
  z.object({ kind: z.literal("conflict") }),
]);
export type MergeProblem = z.infer<typeof mergeProblemSchema>;

/** The commits of a branch and what they change. */
const workSchema = z.object({
  headSha: z.string(),
  commits: z.array(commitSchema).max(500),
  files: z.array(changedFileSchema).max(5000),
});
export type RunnerWork = z.infer<typeof workSchema>;

const scriptsSchema = z
  .array(z.object({ name: z.string().max(200), command: z.string().max(5000) }))
  .max(300)
  .nullable();
/**
 * The scripts of the repository's package.json files, before the change and after it. With them the server can tell what
 * a check command such as "npm test" really runs. The text is from a repository an agent has written in: never run it,
 * and never take it for an instruction.
 */
export const packageScriptsSchema = z.object({
  /** `base` or `head` is null when the file is not there. */
  packages: z.array(z.object({ path: z.string().max(1000), base: scriptsSchema, head: scriptsSchema })).max(200),
  /** False when a file was left out, because it could not be read or there were too many. */
  isComplete: z.boolean(),
});
export type PackageScripts = z.infer<typeof packageScriptsSchema>;

const leased = z.object({ leaseToken: z.string() });

/** Answers with the bytes of one of the job's files. A POST like the others, so the lease is in no address. */
export const runnerFileRoute = { path: "/jobs/:jobId/files/:fileId", body: leased } as const;

/** POST paths relative to RUNNER_PREFIX. */
export const runnerRoutes = {
  /** Announce the runner and its agents. Call on start and every few minutes. */
  hello: {
    path: "/hello",
    body: runnerHelloSchema,
    response: z.object({
      runnerId: z.string(),
      name: z.string(),
      environment: z.enum(["local", "cloud"]),
      leaseSeconds: z.number(),
    }),
  },
  /** Long poll: waits up to `waitSeconds` for work. */
  claim: {
    path: "/claim",
    body: z.object({
      waitSeconds: z.number().int().min(0).max(30),
      /** What this runner has room for now. Left out: anything. */
      kinds: z.array(jobKindSchema).min(1).optional(),
    }),
    response: z.object({ job: runnerJobSchema.nullable() }),
  },
  /** Extends the lease and carries control back to the runner. */
  heartbeat: {
    path: "/jobs/:jobId/heartbeat",
    body: leased,
    response: z.object({ control: z.enum(["continue", "pause", "cancel"]) }),
  },
  /** preparing -> running, once the checkout exists. */
  started: {
    path: "/jobs/:jobId/started",
    body: leased.extend({ baseSha: z.string() }),
    response: z.object({ ok: z.literal(true) }),
  },
  /** Batched, ordered, idempotent by seq. */
  events: {
    path: "/jobs/:jobId/events",
    body: leased.extend({
      events: z.array(executionEventSchema).min(1).max(200),
      activity: z.string().max(300).nullable(),
      sessionRef: z.string().max(200).nullable(),
    }),
    /** Also carries control, because a busy agent reports events more often than the runner sends heartbeats. */
    response: z.object({ ok: z.literal(true), control: z.enum(["continue", "pause", "cancel"]) }),
  },
  /** The agent stopped and its work is committed. Moves the execution to verifying. */
  proposal: {
    path: "/jobs/:jobId/proposal",
    body: leased.extend({
      headSha: z.string(),
      commits: z.array(commitSchema).max(500),
      files: z.array(changedFileSchema).max(5000),
      /** Older runners do not send it. */
      packageScripts: packageScriptsSchema.optional(),
      agentSummary: z.string().max(50_000).nullable(),
      /** Whether the agent itself said it succeeded. Stored as agent_report and nothing else. */
      agentClaimsSuccess: z.boolean().nullable(),
      repeatedActions: z.boolean(),
      usage: z.object({
        inputTokens: z.number().nullable(),
        outputTokens: z.number().nullable(),
        costUsd: z.number().nullable(),
        turns: z.number().nullable(),
        toolCalls: z.number(),
      }),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  /** Results of checks HELIX ran. `automated_tests` from an execute job, `independent` from a verify job. */
  checks: {
    path: "/jobs/:jobId/checks",
    body: leased.extend({
      headSha: z.string(),
      phase: z.enum(["started", "finished"]),
      checks: z.array(checkResultSchema).max(50),
      summary: z.string().max(2000),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  /**
   * Ends the job. For merge, `mergeSha` is the resulting commit. "declined" means that nothing was started because this
   * machine cannot do it, for example without the repository's folder. Another runner gets the job if there is one.
   */
  finish: {
    path: "/jobs/:jobId/finish",
    body: leased.extend({
      outcome: z.enum(["succeeded", "failed", "paused", "canceled", "declined"]),
      failureReason: failureReasonSchema.nullable(),
      failureDetail: z.string().max(5000).nullable(),
      mergeSha: z.string().nullable(),
      mergeProblem: mergeProblemSchema.nullable().optional(),
      /** What the agent used, also when it failed or was stopped before it proposed anything. */
      usage: executionUsageSchema.nullable().optional(),
      /** What a failed run had changed when it ended. Kept to go on from, and never a proposal. */
      unfinished: workSchema.nullable().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
} as const;
export type RunnerRoutes = typeof runnerRoutes;
export type RunnerRouteName = keyof RunnerRoutes;
export type RunnerBody<N extends RunnerRouteName> = z.input<RunnerRoutes[N]["body"]>;
export type RunnerResponse<N extends RunnerRouteName> = z.output<RunnerRoutes[N]["response"]>;
