import { isDeepStrictEqual } from "node:util";
import {
  type Actor,
  type CheckResult,
  createId,
  EVIDENCE_ALLOWED_SOURCES,
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type EvidenceSource,
  type EvidenceStatus,
  openChecks,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, inArray, isNotNull, ne, notExists, or } from "drizzle-orm";
import { forbidden, found } from "../kernel/errors.ts";
import { toExecution } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";

export type ExecutionRow = typeof schema.executions.$inferSelect;
export type VerificationRow = typeof schema.verifications.$inferSelect;

export interface NewEvidence {
  level: EvidenceLevel;
  status: Exclude<EvidenceStatus, "stale">;
  source: EvidenceSource;
  actor: Actor;
  headSha: string | null;
  summary: string;
  checks?: CheckResult[];
}

const UNFINISHED: EvidenceStatus[] = ["pending", "running"];
const isUnfinished = (status: string) => UNFINISHED.includes(status as EvidenceStatus);
/** When HELIX and GitHub both verified a commit, the worse answer is the one people see. */
const WORST_FIRST: EvidenceStatus[] = ["failed", "running", "pending", "passed", "skipped", "stale"];

/** Copies the latest status of each level onto the execution, where lists and gates read it. */
async function refreshSummary(w: Write, executionId: string): Promise<ExecutionRow> {
  const v = schema.verifications;
  const newestFirst = await w.tx
    .select({ level: v.level, source: v.source, status: v.status })
    .from(v)
    .where(and(eq(v.workspaceId, w.workspaceId), eq(v.executionId, executionId)))
    .orderBy(desc(v.createdAt), desc(v.id));
  const evidence: Record<string, string | null> = {};
  for (const level of EVIDENCE_LEVELS) {
    const rows = newestFirst.filter((row) => row.level === level);
    // A person's or GitHub's newer word replaces an older one, but one verifier never overrules another.
    const latest =
      level === "independent"
        ? rows.filter((row, i) => rows.findIndex((other) => other.source === row.source) === i)
        : rows.slice(0, 1);
    evidence[level] = WORST_FIRST.find((status) => latest.some((row) => row.status === status)) ?? null;
  }
  const [execution] = await w.tx
    .update(schema.executions)
    .set({ evidence, updatedAt: new Date() })
    .where(and(eq(schema.executions.workspaceId, w.workspaceId), eq(schema.executions.id, executionId)))
    .returning();
  const row = found(execution, "Execution");
  w.upsert("executions", toExecution(row));
  return row;
}

/** Returns whether any was still counted as passed. */
async function stalePasses(w: Write, executionId: string, headSha: string): Promise<boolean> {
  const { verifications: v, pullRequests: p, executions: x } = schema;
  // Deployments are often reported for the merge commit, which is another commit but the same change. A pull request
  // names only the last run that worked on it, while each of these runs names the pull request.
  const pullRequestOfThis = w.tx
    .select({ id: x.pullRequestId })
    .from(x)
    .where(and(eq(x.workspaceId, w.workspaceId), eq(x.id, executionId)));
  const mergeOfThis = w.tx
    .select({ id: p.id })
    .from(p)
    .where(
      and(
        eq(p.workspaceId, w.workspaceId),
        or(eq(p.executionId, executionId), inArray(p.id, pullRequestOfThis)),
        eq(p.mergeSha, v.headSha),
      ),
    );
  const changed = await w.tx
    .update(v)
    .set({ status: "stale" })
    .where(
      and(
        eq(v.workspaceId, w.workspaceId),
        eq(v.executionId, executionId),
        eq(v.status, "passed"),
        isNotNull(v.headSha),
        ne(v.headSha, headSha),
        notExists(mergeOfThis),
      ),
    )
    .returning({ id: v.id });
  return changed.length > 0;
}

/** The proposal moved to another commit: what passed before says nothing about this one. */
export async function markStale(w: Write, executionId: string, headSha: string): Promise<ExecutionRow> {
  await stalePasses(w, executionId, headSha);
  return refreshSummary(w, executionId);
}

/**
 * The only way evidence is written. Refuses sources that may not vouch for a level, so an agent can never produce
 * anything stronger than its own report. An unfinished record of the same level and source is completed in place.
 * The caller holds the lock on the execution.
 */
export async function recordEvidence(
  w: Write,
  execution: ExecutionRow,
  input: NewEvidence,
): Promise<{ execution: ExecutionRow; verification: VerificationRow }> {
  const { level, status, source, actor, headSha, summary, checks = [] } = input;
  if (!EVIDENCE_ALLOWED_SOURCES[level].includes(source))
    throw forbidden(`${EVIDENCE_LABEL[level]} cannot be recorded by this source (${source})`);
  const wasStaled = execution.headSha !== null && (await stalePasses(w, execution.id, execution.headSha));

  const v = schema.verifications;
  const now = new Date();
  const values = { status, actor, headSha, summary, checks, finishedAt: isUnfinished(status) ? null : now };
  const [latest] = await w.tx
    .select()
    .from(v)
    .where(
      and(eq(v.workspaceId, w.workspaceId), eq(v.executionId, execution.id), eq(v.level, level), eq(v.source, source)),
    )
    .orderBy(desc(v.createdAt), desc(v.id))
    .limit(1);

  // The same fact reported twice, for example a webhook GitHub delivered again. A check that is still running can
  // have more to show although its summary is the same.
  const isKnown =
    latest?.status === status &&
    latest.headSha === headSha &&
    latest.summary === summary &&
    (!isUnfinished(status) || isDeepStrictEqual(latest.checks, checks));
  // Nobody has to hear of it once more.
  if (latest && isKnown && !wasStaled) return { execution, verification: latest };

  let verification: VerificationRow | undefined;
  if (latest && isUnfinished(latest.status)) {
    const startedAt = latest.startedAt ?? (status === "pending" ? null : now);
    [verification] = await w.tx
      .update(v)
      .set({ ...values, startedAt })
      .where(eq(v.id, latest.id))
      .returning();
  } else if (isKnown) {
    verification = latest;
  } else {
    [verification] = await w.tx
      .insert(v)
      .values({
        id: createId("verification"),
        workspaceId: w.workspaceId,
        executionId: execution.id,
        issueId: execution.issueId,
        level,
        source,
        ...values,
        startedAt: status === "pending" ? null : now,
        createdAt: now,
      })
      .returning();
  }
  return {
    execution: await refreshSummary(w, execution.id),
    verification: found(verification, "Evidence"),
  };
}

/** Which of HELIX's own checks still leave a question open about the commit under review. */
export async function openChecksOf(w: Write, execution: ExecutionRow): Promise<ReturnType<typeof openChecks>> {
  const v = schema.verifications;
  const newestFirst = await w.tx
    .select({
      level: v.level,
      source: v.source,
      status: v.status,
      summary: v.summary,
      headSha: v.headSha,
      checks: v.checks,
    })
    .from(v)
    .where(and(eq(v.workspaceId, w.workspaceId), eq(v.executionId, execution.id)))
    .orderBy(desc(v.createdAt), desc(v.id));
  return openChecks(execution, newestFirst);
}

/** Closes checks that will never report, so nothing is shown as running after its runner stopped. */
export async function abandonEvidence(w: Write, execution: ExecutionRow, summary: string): Promise<ExecutionRow> {
  const v = schema.verifications;
  const closed = await w.tx
    .update(v)
    .set({ status: "skipped", summary, finishedAt: new Date() })
    .where(
      and(
        eq(v.workspaceId, w.workspaceId),
        eq(v.executionId, execution.id),
        eq(v.source, "runner"),
        inArray(v.status, UNFINISHED),
      ),
    )
    .returning({ id: v.id });
  return closed.length > 0 ? refreshSummary(w, execution.id) : execution;
}

const names = (checks: CheckResult[], describe = (check: CheckResult) => check.name) => checks.map(describe).join(", ");
const withExit = (check: CheckResult) =>
  `${check.name} (${check.exitCode === null ? "did not finish" : `exit code ${check.exitCode}`})`;

/**
 * Turns recorded exit codes into one status. Passing takes at least one real check that exited with 0. A check that
 * already failed on the base commit does not fail the change, but it is always named in the summary.
 */
export function judgeChecks(checks: readonly CheckResult[]): {
  status: "passed" | "failed" | "skipped";
  summary: string;
} {
  const ran = checks.filter((check) => check.status !== "skipped");
  const skipped = checks.filter((check) => check.status === "skipped");
  const passed = ran.filter((check) => check.exitCode === 0 && check.status !== "failed");
  const failing = ran.filter((check) => !passed.includes(check));
  const preExisting = failing.filter((check) => check.baseline === "failed");
  const caused = failing.filter((check) => check.baseline !== "failed");
  const proven = passed.some((check) => check.kind !== "setup");
  const status = caused.length > 0 ? "failed" : proven ? "passed" : "skipped";
  if (ran.length === 0 && skipped.length === 0)
    return { status, summary: "No check commands are configured, so nothing was tested." };
  const parts = [
    caused.length > 0 && `Failed: ${names(caused, withExit)}.`,
    passed.length > 0 && `Passed: ${names(passed)}.`,
    preExisting.length > 0 && `Already failing before this change: ${names(preExisting, withExit)}.`,
    skipped.length > 0 && `Skipped: ${names(skipped)}.`,
    status === "skipped" && "Nothing here shows whether the change works.",
  ];
  return { status, summary: parts.filter(Boolean).join(" ") };
}
