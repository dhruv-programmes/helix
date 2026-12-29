import { z } from "zod";
import type { IssueStatus } from "./enums.ts";

/**
 * Execution lifecycle: what one agent run is doing. It never decides an issue's status by itself;
 * an issue only moves when a person or an automation rule moves it.
 */
export const EXECUTION_STATES = [
  "queued",
  "preparing",
  "running",
  "paused",
  "verifying",
  "ready",
  "completed",
  "failed",
  "canceled",
] as const;
export const executionStateSchema = z.enum(EXECUTION_STATES);
export type ExecutionState = z.infer<typeof executionStateSchema>;

export const EXECUTION_STATE_LABEL: Record<ExecutionState, string> = {
  queued: "Queued",
  preparing: "Preparing",
  running: "Running",
  paused: "Paused",
  verifying: "Verifying",
  ready: "Ready for review",
  completed: "Completed",
  failed: "Failed",
  canceled: "Canceled",
};

export const EXECUTION_TRANSITIONS: Record<ExecutionState, readonly ExecutionState[]> = {
  queued: ["preparing", "paused", "canceled", "failed"],
  preparing: ["running", "paused", "queued", "failed", "canceled"],
  running: ["verifying", "paused", "queued", "failed", "canceled"],
  paused: ["queued", "canceled"],
  verifying: ["ready", "paused", "queued", "failed", "canceled"],
  ready: ["completed", "verifying"],
  completed: [],
  failed: [],
  canceled: [],
};
export const canTransition = (from: ExecutionState, to: ExecutionState) => EXECUTION_TRANSITIONS[from].includes(to);

export const ACTIVE_EXECUTION_STATES: readonly ExecutionState[] = [
  "queued",
  "preparing",
  "running",
  "paused",
  "verifying",
];
export const TERMINAL_EXECUTION_STATES: readonly ExecutionState[] = ["completed", "failed", "canceled"];
/** Not over yet. That includes runs nobody is working on: see `isWorkingExecution` before calling them "at work". */
export const isActiveExecution = (state: ExecutionState) => ACTIVE_EXECUTION_STATES.includes(state);
/** An agent or HELIX is busy with it right now. A queued run waits for a runner and a paused one for a person. */
export const isWorkingExecution = (state: ExecutionState) =>
  state === "preparing" || state === "running" || state === "verifying";

export const FAILURE_REASONS = [
  "no_changes",
  "needs_answer",
  "agent_error",
  "agent_missing",
  "setup_failed",
  "timeout",
  "budget_exceeded",
  "loop_detected",
  "policy_violation",
  "runner_lost",
  "internal",
] as const;
export const failureReasonSchema = z.enum(FAILURE_REASONS);
export type FailureReason = z.infer<typeof failureReasonSchema>;
export const FAILURE_REASON_LABEL: Record<FailureReason, string> = {
  no_changes: "The agent finished without changing any code",
  needs_answer: "The agent needs an answer",
  agent_error: "The agent exited with an error",
  agent_missing: "The agent is not installed on this runner",
  setup_failed: "The repository could not be prepared",
  timeout: "The time limit was reached",
  budget_exceeded: "The spending limit was reached",
  loop_detected: "The agent kept repeating the same action",
  policy_violation: "The agent tried something its permissions do not allow",
  runner_lost: "The runner stopped responding",
  internal: "HELIX hit an internal error",
};
/**
 * The agent changed nothing, says itself that it is not done, and left a message. The run is over, but nothing broke:
 * a person answers, and a new run goes on from there. `failureDetail` is then what the agent said, which is a claim.
 */
export const needsAnswer = (run: { state: string; failureReason: string | null }) =>
  run.state === "failed" && run.failureReason === "needs_answer";

/** These end a run with nothing worth going on from: no change of its own, or one that was not allowed. */
const NOTHING_TO_GO_ON_FROM: readonly (string | null)[] = ["no_changes", "needs_answer", "policy_violation"];
/**
 * The run ended early, and what it had changed until then was kept. It is no proposal: nobody can approve it, and no
 * check says anything about it. A new run can go on from it.
 */
export const hasUnfinishedWork = (run: {
  state: string;
  failureReason: string | null;
  headSha: string | null;
  filesChanged: number;
}) =>
  run.state === "failed" &&
  run.headSha !== null &&
  run.filesChanged > 0 &&
  !NOTHING_TO_GO_ON_FROM.includes(run.failureReason);

/** It is over and left no commit of its own, so whatever it was to go on from is still where it was. */
export const leftNothing = (run: { state: string; headSha: string | null }) =>
  (run.state === "failed" || run.state === "canceled") && run.headSha === null;

export const REVIEW_DECISIONS = ["approved", "changes_requested", "rejected"] as const;
export const reviewDecisionSchema = z.enum(REVIEW_DECISIONS);
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;

/**
 * Evidence, from weakest to strongest. Each level is a separate record with its own source.
 * No level is ever inferred from another, and an agent can only ever produce `agent_report`.
 */
export const EVIDENCE_LEVELS = [
  "agent_report",
  "automated_tests",
  "independent",
  "human_approval",
  "deployment",
  "confirmed_resolution",
] as const;
export const evidenceLevelSchema = z.enum(EVIDENCE_LEVELS);
export type EvidenceLevel = z.infer<typeof evidenceLevelSchema>;

export const EVIDENCE_LABEL: Record<EvidenceLevel, string> = {
  agent_report: "Agent report",
  automated_tests: "Automated tests",
  independent: "Checks in a clean checkout",
  human_approval: "Human approval",
  deployment: "Deployment",
  confirmed_resolution: "Confirmed resolution",
};
export const EVIDENCE_DESCRIPTION: Record<EvidenceLevel, string> = {
  agent_report: "What the agent says it did. A claim, not proof.",
  automated_tests: "HELIX ran the repository's checks in the agent's working copy and recorded the exit codes.",
  independent: "HELIX re-ran the checks in a clean checkout of the proposed commit, away from the agent.",
  human_approval: "A person reviewed the change and approved this exact commit.",
  deployment: "The change was reported as deployed.",
  confirmed_resolution: "Someone confirmed the original problem is gone.",
};

/** stale: it passed, but for an older commit than the one now proposed. */
export const EVIDENCE_STATUSES = ["pending", "running", "passed", "failed", "skipped", "stale"] as const;
export const evidenceStatusSchema = z.enum(EVIDENCE_STATUSES);
export type EvidenceStatus = z.infer<typeof evidenceStatusSchema>;

export const EVIDENCE_SOURCES = ["agent", "runner", "user", "webhook", "github"] as const;
export const evidenceSourceSchema = z.enum(EVIDENCE_SOURCES);
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;

/** Which sources may write which level. Enforced by the API on every evidence write. */
export const EVIDENCE_ALLOWED_SOURCES: Record<EvidenceLevel, readonly EvidenceSource[]> = {
  agent_report: ["agent"],
  automated_tests: ["runner"],
  independent: ["runner", "github"],
  human_approval: ["user"],
  deployment: ["user", "webhook", "github"],
  confirmed_resolution: ["user"],
};

/** The issue status HELIX suggests (never applies silently) as an execution moves. */
export function suggestedIssueStatus(state: ExecutionState, current: IssueStatus): IssueStatus | null {
  if (current === "resolved" || current === "closed") return null;
  if (state === "running" && current !== "in_progress" && current !== "in_review") return "in_progress";
  if (state === "ready" && current !== "in_review") return "in_review";
  return null;
}

/** What HELIX writes when a runner went away in the middle of a check. No runner and no person can write it. */
export const CHECK_INTERRUPTED = "The runner stopped before this check finished.";

interface CheckRecord {
  level: string;
  source: string;
  status: string;
  summary: string;
  headSha: string | null;
  checks?: readonly { exitCode: number | null; status: string }[];
}
/** Stricter than "passed", which allows for checks that failed before the change too, or that were skipped. */
const everyCheckPassed = ({ checks = [] }: CheckRecord) =>
  checks.length > 0 && checks.every((check) => check.status === "passed" && check.exitCode === 0);

/**
 * Which of HELIX's two rounds of checks still leave a question open. Normally each has to pass. A round in the agent's
 * working copy that was cut off by a lost runner said nothing about the change, and a runner has since run the same
 * commands on the same commit in a clean checkout: then that is enough, if every one of them ended with exit code 0.
 * Tests that failed, or were skipped for any other reason, stay open. `records` are newest first.
 */
export function openChecks(
  run: { evidence: Readonly<Record<string, string | null | undefined>>; headSha: string | null },
  records: readonly CheckRecord[],
): ("automated_tests" | "independent")[] {
  const { evidence, headSha } = run;
  const newest = (level: string) =>
    records.find((record) => record.level === level && record.source === "runner" && record.headSha === headSha);
  const tests = newest("automated_tests");
  const clean = newest("independent");
  const madeUpFor =
    headSha !== null &&
    evidence.automated_tests === "skipped" &&
    tests?.status === "skipped" &&
    tests.summary === CHECK_INTERRUPTED &&
    evidence.independent === "passed" &&
    clean?.status === "passed" &&
    everyCheckPassed(clean);
  return (["automated_tests", "independent"] as const).filter(
    (level) => evidence[level] !== "passed" && !(madeUpFor && level === "automated_tests"),
  );
}

/** Things worth a reviewer's attention. Computed by HELIX from the diff and the event stream, never by the agent. */
export const EXECUTION_FLAGS = [
  "check_script_changed",
  "tests_modified",
  "tests_deleted",
  "tests_untouched",
  "out_of_scope",
  "large_diff",
  "repeated_actions",
  "no_tests_run",
  "claims_unverified",
  "config_changed",
  "possible_secret",
  "dependency_changed",
  "commit_closes_issue",
] as const;
export const executionFlagSchema = z.enum(EXECUTION_FLAGS);
export type ExecutionFlag = z.infer<typeof executionFlagSchema>;
export const EXECUTION_FLAG_LABEL: Record<ExecutionFlag, string> = {
  check_script_changed: "A script that HELIX's checks run was changed",
  tests_modified: "Existing tests were changed",
  tests_deleted: "Tests were removed or skipped",
  tests_untouched: "No test file was added or changed",
  out_of_scope: "Files outside the allowed paths were changed",
  large_diff: "This is a large change to review",
  repeated_actions: "The agent repeated the same action several times",
  no_tests_run: "No test command is configured, so nothing was tested",
  claims_unverified: "The agent reported success, but HELIX's checks did not pass",
  config_changed: "Build or CI configuration was changed",
  possible_secret: "The diff may contain a credential",
  dependency_changed: "Dependencies were changed",
  commit_closes_issue: "A commit message can close issues on GitHub",
};
