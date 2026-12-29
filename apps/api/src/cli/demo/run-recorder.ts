import {
  type Actor,
  type CheckResult,
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type EvidenceSource,
  type EvidenceStatus,
  type ExecutionEvent,
  FAILURE_REASON_LABEL,
  type FailureReason,
  type Notification,
} from "@helix/contracts";
import { createSecret, sha256 } from "../../kernel/crypto.ts";
import { AGENTS, PROJECTS, type ProjectKey } from "./people.ts";
import type { Row } from "./rows.ts";
import { addActivity, addAudit, addNotification, type DemoRun, later, type World } from "./world.ts";

export const HELIX: Actor = { type: "system", id: null, name: "HELIX" };
const NO_EVIDENCE = Object.fromEntries(EVIDENCE_LEVELS.map((level) => [level, null]));

const CHECKS = [
  { kind: "setup", name: "Setup", command: "setupCommand", seconds: [14, 35] },
  { kind: "lint", name: "Lint", command: "lintCommand", seconds: [4, 12] },
  { kind: "build", name: "Build", command: "buildCommand", seconds: [28, 70] },
  { kind: "test", name: "Tests", command: "testCommand", seconds: [25, 75] },
] as const;
export type CheckKind = (typeof CHECKS)[number]["kind"];

/**
 * Writes down what happens to one run the way HELIX does. It keeps a clock that only the caller moves, and everything
 * is stored with the time it shows.
 */
export function createRecorder(world: World, run: DemoRun) {
  const { rows, random, workspaceId } = world;
  const { seed, issue, row } = run;
  const project = issue.seed.project;
  const { config } = PROJECTS[project];
  const runner = world.runners[row.environment];
  const subject = { type: "execution", id: row.id } as const;
  let clock = row.createdAt;
  let seq = 0;

  const recorder = {
    now: () => clock,
    /** Lets some seconds go by. */
    pass(from: number, to: number) {
      clock = later(clock, random.between(from, to) * 1000);
    },
    jumpTo(time: Date) {
      clock = time;
    },

    emit(
      kind: ExecutionEvent["kind"],
      title: string,
      more: { level?: ExecutionEvent["level"]; detail?: string | null; data?: Record<string, unknown> } = {},
    ) {
      rows.executionEvents.push({
        executionId: row.id,
        seq: seq++,
        workspaceId,
        kind,
        level: more.level ?? "info",
        title,
        detail: more.detail ?? null,
        data: more.data ?? {},
        at: clock,
      });
    },
    /** Shown on the execution and on its issue. */
    record(verb: string, data: Record<string, unknown> = {}, actor = HELIX) {
      for (const target of [subject, { type: "issue", id: issue.row.id } as const])
        addActivity(world, clock, actor, target, issue.projectId, verb, {
          executionId: row.id,
          number: row.number,
          ...data,
        });
    },
    audit(actor: Actor, action: string, data: Record<string, unknown>) {
      addAudit(world, clock, actor, action, subject, data);
    },
    /** Tells whoever started the run, and whoever the issue is assigned to. */
    notify(kind: Notification["kind"], title: string, body: string, actor = HELIX) {
      const watchers = [world.people[seed.by].id, issue.row.assigneeId];
      addNotification(world, clock, actor, watchers, { kind, title, body, subject });
    },

    prove(
      level: EvidenceLevel,
      status: EvidenceStatus,
      source: EvidenceSource,
      actor: Actor,
      summary: string,
      more: { checks?: CheckResult[]; startedAt?: Date } = {},
    ) {
      const startedAt = more.startedAt ?? clock;
      rows.verifications.push({
        id: random.id("verification", startedAt),
        workspaceId,
        executionId: row.id,
        issueId: issue.row.id,
        level,
        status,
        source,
        actor,
        headSha: row.headSha,
        summary,
        checks: more.checks ?? [],
        startedAt,
        finishedAt: status === "running" ? null : clock,
        createdAt: startedAt,
      });
      row.evidence = { ...NO_EVIDENCE, ...row.evidence, [level]: status };
    },

    fail(reason: FailureReason, detail: string | null) {
      Object.assign(row, {
        state: "failed",
        failureReason: reason,
        failureDetail: detail,
        currentActivity: null,
        finishedAt: clock,
      });
      const why = FAILURE_REASON_LABEL[reason];
      recorder.emit("state", why, { level: "error", detail });
      recorder.record("execution.failed", { reason });
      const { name } = world.agents[seed.agent];
      recorder.notify("execution_failed", `${name} did not finish ${issue.row.identifier}`, `${why}.`);
    },

    /** Work that no runner has picked up. */
    queueJob(more: Partial<Row<"runnerJobs">> = {}) {
      rows.runnerJobs.push({
        id: random.id("job", clock),
        workspaceId,
        executionId: row.id,
        kind: "execute",
        environment: row.environment,
        requiresAgent: AGENTS[seed.agent].kind,
        createdAt: row.createdAt,
        ...more,
      });
    },
    /**
     * Leaves the run in the middle of its work. No runner is behind it, so the lease lasts a year: the example company
     * keeps a few active runs to look at instead of losing them in the first minute.
     */
    leaveActive(state: "preparing" | "running" | "verifying", currentActivity: string) {
      Object.assign(row, { state, currentActivity });
      recorder.queueJob({
        ...(state === "verifying" ? { kind: "verify" as const, runnerId: runner.id, requiresAgent: null } : {}),
        state: "claimed",
        attempts: 3,
        claimedBy: runner.id,
        leaseTokenHash: sha256(createSecret("lease")),
        leaseExpiresAt: later(clock, 365 * 24 * 3600_000),
      });
    },

    /** The repository's own commands, as they look before they ran. */
    pendingChecks: (kinds?: CheckKind[]) =>
      CHECKS.flatMap((check): (CheckResult & { kind: CheckKind })[] => {
        const command = config[check.command];
        if (!command || (kinds && !kinds.includes(check.kind))) return [];
        const nothing = { exitCode: null, durationMs: null, output: null, baseline: null };
        return [{ name: check.name, kind: check.kind, command, status: "pending", ...nothing }];
      }),
    startCheck({ name, command }: Pick<CheckResult, "name" | "command">, where: string) {
      recorder.emit("check", `${[name, where].filter(Boolean).join(" ")}: ${command}`, {
        data: { check: name, command, ...(where ? { where } : {}), phase: "started" },
      });
    },
    runChecks(kinds?: CheckKind[], where = "", failing?: { kind: CheckKind; output: string }): CheckResult[] {
      return recorder.pendingChecks(kinds).map((check): CheckResult => {
        const { name, kind, command } = check;
        recorder.startCheck(check, where);
        const [from, to] = CHECKS.find((other) => other.kind === kind)?.seconds ?? [1, 2];
        const startedAt = clock;
        recorder.pass(from, to);
        const durationMs = clock.getTime() - startedAt.getTime();
        const failed = failing?.kind === kind;
        const exitCode = failed ? 1 : 0;
        const status = failed ? "failed" : "passed";
        const label = [name, where].filter(Boolean).join(" ");
        recorder.emit("check", `${label} ${status} in ${duration(durationMs)}${failed ? ", exit code 1" : ""}`, {
          level: failed ? "error" : "success",
          data: { check: name, command, ...(where ? { where } : {}), phase: "finished", exitCode, durationMs },
        });
        const output = failed ? failing.output : passingOutput(kind, project, durationMs);
        return { ...check, status, exitCode, durationMs, output };
      });
    },
  };
  return recorder;
}
export type Recorder = ReturnType<typeof createRecorder>;

/** The runner's wording. */
function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const SUITES = { SHOP: { files: 54, tests: 343 }, PAY: { files: 38, tests: 291 }, APP: { files: 31, tests: 188 } };

function passingOutput(kind: CheckKind, project: ProjectKey, durationMs: number): string {
  const seconds = ((durationMs - 700) / 1000).toFixed(1);
  const { files, tests } = SUITES[project];
  if (kind === "setup") return `Lockfile is up to date, resolution step is skipped\nDone in ${seconds}s`;
  if (kind === "lint") return `Checked ${files * 4} files in ${seconds}s. No fixes applied.`;
  if (kind === "build") return `✓ built in ${seconds}s`;
  // The app is tested with Jest, the others with Vitest.
  if (project === "APP")
    return `Test Suites: ${files} passed, ${files} total\nTests:       ${tests} passed, ${tests} total\nTime:        ${seconds} s`;
  return ` Test Files  ${files} passed (${files})\n      Tests  ${tests} passed (${tests})\n   Duration  ${seconds}s`;
}
