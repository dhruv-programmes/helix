import { isDeepStrictEqual } from "node:util";
import {
  type Actor,
  type ChangedFile,
  type CheckResult,
  type Commit,
  createId,
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  EXECUTION_FLAG_LABEL,
  type ExecutionFlag,
  excerpt,
  inert,
  parseReferences,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { type AppContext, type Caller, systemCaller } from "../kernel/context.ts";
import { conflict, forbidden, found, HelixError, stale } from "../kernel/errors.ts";
import { toExecution, toIssue, toPullRequest } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { addOutsideComments } from "./comments.ts";
import { markStale, recordEvidence } from "./evidence.ts";
import {
  agentActor,
  type ExecutionRow,
  enqueuePush,
  enqueueRunnerJob,
  homeRunner,
  indexChanges,
  latestJob,
  loadSubject,
  lockExecution,
  recordRunActivity,
  storable,
  storeFiles,
  updateExecution,
  watchers,
} from "./executions.ts";
import * as github from "./github.ts";

export type PullRequestRow = typeof schema.pullRequests.$inferSelect;
type RepositoryRow = typeof schema.repositories.$inferSelect;
type IssueRow = typeof schema.issues.$inferSelect;
type RemoteReviewer = schema.RemoteReviewer;

export const OPEN_PULL_REQUEST_JOB = "pull_request.open";
export const SYNC_PULL_REQUEST_JOB = "pull_request.sync";
export const REFRESH_CHECKS_JOB = "pull_request.checks";
export const REFRESH_PULL_REQUESTS_JOB = "pull_requests.refresh";

const p = schema.pullRequests;
const GITHUB: Actor = { type: "integration", id: null, name: "GitHub" };
const HELIX: Actor = { type: "system", id: null, name: "HELIX" };

export async function loadPullRequest(db: Database, workspaceId: string, id: string): Promise<PullRequestRow> {
  const [row] = await db
    .select()
    .from(p)
    .where(and(eq(p.workspaceId, workspaceId), eq(p.id, id)));
  return found(row, "Pull request");
}

async function loadRepository(db: Database, workspaceId: string, id: string): Promise<RepositoryRow> {
  const r = schema.repositories;
  const [row] = await db
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.id, id)));
  return found(row, "Repository");
}

/** Locks a pull request after its execution, the order every write uses. */
async function lockPullRequest(
  w: Write,
  id: string,
): Promise<{ pullRequest: PullRequestRow; execution: ExecutionRow | null }> {
  const { executionId } = await loadPullRequest(w.tx, w.workspaceId, id);
  const execution = executionId ? await lockExecution(w, executionId) : null;
  const [row] = await w.tx
    .select()
    .from(p)
    .where(and(eq(p.workspaceId, w.workspaceId), eq(p.id, id)))
    .for("update");
  return { pullRequest: found(row, "Pull request"), execution };
}

export async function savePullRequest(
  w: Write,
  id: string,
  patch: Partial<typeof p.$inferInsert>,
): Promise<PullRequestRow> {
  const [row] = await w.tx
    .update(p)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(p.workspaceId, w.workspaceId), eq(p.id, id)))
    .returning();
  const saved = found(row, "Pull request");
  w.upsert("pullRequests", toPullRequest(saved));
  return saved;
}

/** Shown on the pull request and on the issue it belongs to. */
async function recordActivity(
  w: Write,
  pr: PullRequestRow,
  verb: string,
  data: Record<string, unknown> = {},
  actor: Actor = w.caller.actor,
  isForIssue = true,
) {
  const subjects = [
    { type: "pull_request" as const, id: pr.id },
    ...(pr.issueId && isForIssue ? [{ type: "issue" as const, id: pr.issueId }] : []),
  ];
  for (const subject of subjects)
    await w.activity({
      subject,
      projectId: pr.projectId,
      verb,
      data: { pullRequestId: pr.id, number: pr.number, title: pr.title, ...data },
      actor,
    });
}

/** Tells whoever is waiting for this change: the people of its run, or whoever has its issue. */
async function tellPeople(
  w: Write,
  pr: PullRequestRow,
  execution: ExecutionRow | null,
  entry: { kind: "comment" | "status"; title: string; body: string; commentId?: string | undefined },
): Promise<void> {
  if (!pr.issueId) return;
  const i = schema.issues;
  const [issue] = await w.tx
    .select()
    .from(i)
    .where(and(eq(i.workspaceId, w.workspaceId), eq(i.id, pr.issueId)));
  if (!issue) return;
  await w.notify(execution ? [...watchers(execution, issue), execution.reviewedBy] : [issue.assigneeId], {
    ...entry,
    subject: { type: "pull_request", id: pr.id },
  });
}

/** A person's approval in HELIX covers one commit. It carries over to the pull request only while that is its head. */
const approvalFor = (execution: ExecutionRow | null, headSha: string | null) =>
  execution?.review === "approved" && execution.headSha === headSha ? "approved" : null;

/**
 * An approval is about one commit. A request for changes stays open whatever is pushed, until the same person decides
 * again or it is dismissed, so nobody else on GitHub can approve it away. Somebody who looks at the current commit in
 * HELIX after it was made can decide that it is dealt with.
 */
function reviewFor(execution: ExecutionRow | null, headSha: string | null, reviewers: readonly RemoteReviewer[]) {
  const approvedHere = approvalFor(execution, headSha) ? (execution?.reviewedAt?.getTime() ?? 0) : null;
  // GitHub counts in whole seconds. When both happened in the same one, the request stands.
  const isOpen = ({ decision, submittedAt }: RemoteReviewer) =>
    decision === "changes_requested" &&
    (approvedHere === null || Date.parse(submittedAt) >= Math.floor(approvedHere / 1000) * 1000);
  if (reviewers.some(isOpen)) return "changes_requested";
  const isApproved = reviewers.some((each) => each.decision === "approved" && each.headSha === headSha);
  return isApproved || approvedHere !== null ? "approved" : null;
}

/**
 * Before HELIX kept who decided what, it only stored that somebody had asked for changes. That stays until all reviews
 * were read, because nothing that arrives later can say whether that person was satisfied.
 */
const isUnexplained = (pr: PullRequestRow) =>
  pr.review === "changes_requested" && !pr.reviewers.some((each) => each.decision === "changes_requested");

async function announceMerge(w: Write, pr: PullRequestRow, execution: ExecutionRow | null): Promise<void> {
  const [issue] = pr.issueId
    ? await w.tx
        .select()
        .from(schema.issues)
        .where(and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, pr.issueId)))
    : [];
  await recordActivity(w, pr, "pull_request.merged", { mergeSha: pr.mergeSha });
  await w.event({
    name: "pull_request.merged",
    subject: { type: "pull_request", id: pr.id },
    projectId: pr.projectId,
    payload: {
      pullRequest: toPullRequest(pr),
      issue: issue ? toIssue(issue) : null,
      execution: execution ? toExecution(execution) : null,
    },
  });
}

/** Records a merge once, whoever reports it first: the merge call, a runner, a webhook or a sync. */
export async function markMerged(
  w: Write,
  id: string,
  merge: { mergeSha: string | null; mergedAt: Date },
): Promise<PullRequestRow> {
  const { pullRequest, execution } = await lockPullRequest(w, id);
  if (pullRequest.state === "merged")
    return pullRequest.mergeSha || !merge.mergeSha ? pullRequest : savePullRequest(w, id, { mergeSha: merge.mergeSha });
  const merged = await savePullRequest(w, id, { state: "merged", mergeRequestedAt: null, ...merge });
  await announceMerge(w, merged, execution);
  return merged;
}

/* ───────────── What GitHub reports ───────────── */

/** The issue a pull request made outside HELIX is about, from an identifier such as HEL-42 in its text or branch. */
async function mentionedIssue(w: Write, remote: github.RemotePullRequest): Promise<IssueRow | null> {
  const branch = remote.headBranch.toUpperCase().match(/(?<![A-Z0-9])[A-Z][A-Z0-9]{1,5}-[1-9]\d{0,8}(?!\d)/g) ?? [];
  const identifiers = [...parseReferences(`${remote.title}\n${remote.body}`).identifiers, ...branch].slice(0, 50);
  if (identifiers.length === 0) return null;
  const rows = await w.tx
    .select()
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, w.workspaceId), inArray(schema.issues.identifier, identifiers)));
  return rows.sort((a, b) => identifiers.indexOf(a.identifier) - identifiers.indexOf(b.identifier))[0] ?? null;
}

/**
 * The run a pull request comes from. A run that was sent back shares the branch of the one before it, so the run that
 * made the commit goes first.
 */
async function executionForBranch(w: Write, repositoryId: string, remote: github.RemotePullRequest) {
  // Anyone can open a pull request from a fork whose branch is named like one of ours.
  if (!remote.sameRepository) return null;
  const x = schema.executions;
  const rows = await w.tx
    .select({ id: x.id, headSha: x.headSha })
    .from(x)
    .where(and(eq(x.workspaceId, w.workspaceId), eq(x.repositoryId, repositoryId), eq(x.headBranch, remote.headBranch)))
    .orderBy(asc(x.createdAt), asc(x.id));
  return rows.find((row) => row.headSha === remote.headSha) ?? rows[0] ?? null;
}

/** Brings the stored pull request in line with what GitHub says, creating it when HELIX has not seen it before. */
export async function applyRemotePullRequest(
  w: Write,
  repository: RepositoryRow,
  remote: github.RemotePullRequest,
  more: { files?: ChangedFile[]; commits?: Commit[]; checks?: string | null; actor?: Actor } = {},
): Promise<PullRequestRow> {
  const key = and(eq(p.workspaceId, w.workspaceId), eq(p.repositoryId, repository.id), eq(p.number, remote.number));
  const [known] = await w.tx.select({ executionId: p.executionId }).from(p).where(key);
  const made = await executionForBranch(w, repository.id, remote);
  const executionId = known && made?.headSha !== remote.headSha ? known.executionId : (made?.id ?? null);
  const execution = executionId ? await lockExecution(w, executionId) : null;
  const subject = execution ? await loadSubject(w, execution) : null;
  const issue = known ? null : (subject?.issue ?? (await mentionedIssue(w, remote)));

  const facts = {
    executionId,
    title: remote.title,
    body: remote.body,
    url: remote.url,
    headBranch: remote.headBranch,
    baseBranch: remote.baseBranch,
    headSha: remote.headSha,
    additions: remote.additions,
    deletions: remote.deletions,
    filesChanged: remote.filesChanged,
    ...(more.commits ? { commits: more.commits } : {}),
    ...(more.checks === undefined ? {} : { checks: more.checks }),
  };
  const [created] = await w.tx
    .insert(p)
    .values({
      ...facts,
      id: createId("pullRequest"),
      workspaceId: w.workspaceId,
      projectId: repository.projectId,
      repositoryId: repository.id,
      issueId: issue?.id ?? null,
      provider: "github",
      number: remote.number,
      // A merge is recorded below, together with everything that follows from it.
      state: remote.state === "merged" ? "open" : remote.state,
      author:
        more.actor ?? (subject ? agentActor(subject.agent) : { type: "integration", id: null, name: remote.author }),
      review: approvalFor(execution, remote.headSha),
      createdAt: remote.createdAt,
    })
    .onConflictDoNothing({ target: [p.repositoryId, p.number] })
    .returning();
  const [locked] = created ? [created] : await w.tx.select().from(p).where(key).for("update");
  const before = found(locked, "Pull request");

  const moved = created !== undefined || before.headSha !== remote.headSha;
  const patch = {
    ...facts,
    ...((moved || before.executionId !== executionId) && !isUnexplained(before)
      ? { review: reviewFor(execution, remote.headSha, before.reviewers) }
      : {}),
    ...(moved && !created && more.checks === undefined ? { checks: null } : {}),
    // Merged is final, and a late webhook from before the merge must not undo it.
    ...(before.state === "merged" || remote.state === "merged" ? {} : { state: remote.state }),
  };
  // GitHub is asked again and again. Only something new is worth sending to every open page.
  const isNews =
    created !== undefined ||
    more.files !== undefined ||
    Object.entries(patch).some(([field, value]) => !isDeepStrictEqual(value, before[field as keyof PullRequestRow]));
  let row = isNews ? await savePullRequest(w, before.id, patch) : before;
  if (more.files) {
    await storeFiles(w, "pull_request", row.id, more.files);
    // What an execution made is already findable through it. A commit that somebody pushed later is not.
    const made = new Set(execution?.commits.map((commit) => commit.sha));
    const others = (more.commits ?? []).filter((commit) => !made.has(commit.sha));
    await indexChanges(w, { type: "pull_request", id: row.id }, execution ? [] : more.files, others);
  }
  if (created) await recordActivity(w, row, "pull_request.opened");
  else if (before.state !== row.state && [before.state, row.state].includes("closed")) {
    const isClosed = row.state === "closed";
    // A stranger can close and open their own pull request as often as they like, and name any issue in it.
    const isOurs = execution !== null || remote.isByMember;
    await recordActivity(w, row, isClosed ? "pull_request.closed" : "pull_request.reopened", {}, GITHUB, isOurs);
    if (isOurs)
      await tellPeople(w, row, execution, {
        kind: "status",
        title: `Pull request #${row.number} was ${isClosed ? "closed without merging" : "opened again"} on GitHub`,
        body: row.title,
      });
  }
  if (execution) {
    if (execution.pullRequestId === null)
      await updateExecution(w, execution.id, { pullRequestId: row.id, currentActivity: null });
    if (moved && execution.headSha && execution.headSha !== remote.headSha)
      await markStale(w, execution.id, remote.headSha);
  }
  if (created || before.title !== row.title || before.body !== row.body)
    await w.index({
      type: "pull_request",
      id: row.id,
      title: `#${row.number} ${row.title}`,
      body: row.body,
      parent: row.issueId ? { type: "issue", id: row.issueId } : null,
    });
  if (remote.state === "merged")
    row = await markMerged(w, row.id, { mergeSha: remote.mergeSha, mergedAt: remote.mergedAt ?? new Date() });
  return row;
}

const SYNC_TRIES = 4;
type SyncExtent = "full" | "routine" | "merge";
/** Whether somebody lost their access to a repository, by its name and theirs. */
type LostAccess = Map<string, boolean>;

/**
 * Fetches a pull request again: state, files, commits, reviews, checks and deployments. Local ones have nothing to
 * fetch. When a webhook changes it in the meantime, the answers may be older than what is stored, so they are fetched
 * once more. Only a full one reads the files and commits of a change that is still the same, and one for a merge reads
 * no more than what decides about it.
 */
export async function syncPullRequest(
  ctx: AppContext,
  caller: Caller,
  id: string,
  extent: SyncExtent = "full",
  /** Shared by the pull requests of one round, so that GitHub is asked about each person once. */
  lostAccess: LostAccess = new Map(),
): Promise<PullRequestRow> {
  for (let i = 0; i < SYNC_TRIES; i++) {
    const synced = await trySync(ctx, caller, id, extent, lostAccess);
    if (synced) return synced;
  }
  throw conflict("This pull request keeps changing on GitHub. Refresh it again in a moment.");
}

/** Those whose stored request for changes is by somebody who looks like an outsider now, and really is one. */
async function whoLostAccess(
  connection: github.GitHub,
  repository: string,
  reviewers: readonly RemoteReviewer[],
  reviews: readonly github.RemoteReview[],
  known: LostAccess,
): Promise<Set<string>> {
  const lost = new Set<string>();
  for (const { id, reviewId, decision } of reviewers) {
    if (decision !== "changes_requested") continue;
    const listed = reviews.find((each) => each.id === reviewId && each.by.id === id);
    if (!listed || listed.isByMember || listed.decision === "dismissed") continue;
    const key = `${repository}/${id}`;
    const hasLost = known.get(key) ?? (await github.hasLostWriteAccess(connection, repository, listed.by));
    known.set(key, hasLost);
    if (hasLost) lost.add(id);
  }
  return lost;
}

async function trySync(
  ctx: AppContext,
  caller: Caller,
  id: string,
  extent: SyncExtent,
  lostAccess: LostAccess,
): Promise<PullRequestRow | null> {
  const pr = await loadPullRequest(ctx.db, caller.workspaceId, id);
  if (pr.provider === "local") return pr;
  const repository = await loadRepository(ctx.db, caller.workspaceId, pr.repositoryId);
  const connection = await github.requireGitHub(ctx, caller.workspaceId);
  const remote = await github.getPullRequest(connection, repository.name, pr.number);
  const { name } = repository;
  const isForMerge = extent === "merge";
  // The files also change without a new commit, when the pull request is pointed at another branch.
  const isSameChange = (["headSha", "baseBranch", "filesChanged", "additions", "deletions"] as const).every(
    (fact) => remote[fact] === pr[fact],
  );
  const [files, commits] =
    extent !== "full" && isSameChange
      ? []
      : await Promise.all([
          github.listPullRequestFiles(connection, name, pr.number),
          github.listPullRequestCommits(connection, name, pr.number),
        ]);
  const [reviews, comments] = await Promise.all([
    github.listReviews(connection, name, pr.number),
    isForMerge ? [] : github.listReviewComments(connection, name, pr.number),
  ]);
  const withoutAccess = await whoLostAccess(connection, name, pr.reviewers, reviews, lostAccess);
  const combined = isForMerge ? null : await readChecks(connection, name, remote.headSha);
  const deployments: github.RemoteDeployment[] = [];
  // GitHub lists the newest first. They are recorded in the order in which they happened.
  for (const sha of isForMerge ? [] : [remote.headSha, remote.mergeSha ?? pr.mergeSha])
    if (sha) deployments.push(...(await github.listDeployments(connection, name, sha)).reverse());
  // Whoever asked for it only looked. What changed was done on GitHub.
  return write(ctx, systemCaller(caller.workspaceId, GITHUB), async (w) => {
    const { pullRequest } = await lockPullRequest(w, id);
    if (pullRequest.updatedAt.getTime() !== pr.updatedAt.getTime()) return null;
    const row = await applyRemotePullRequest(w, repository, remote, {
      ...(files ? { files } : {}),
      ...(commits ? { commits } : {}),
      ...(combined ? { checks: combined.status } : {}),
    });
    await recordRemoteReviews(w, repository.id, pr.number, { reviews, comments, areAll: true, withoutAccess });
    if (combined) await recordGitHubChecks(w, repository.id, remote.headSha, combined);
    await recordGitHubDeployments(w, [repository.id], deployments);
    // Not a change anybody has to see.
    if (!isForMerge)
      await w.tx
        .update(p)
        .set({ refreshedAt: new Date() })
        .where(and(eq(p.workspaceId, w.workspaceId), eq(p.id, row.id)));
    return loadPullRequest(w.tx, w.workspaceId, row.id);
  });
}

/** How often an open pull request is looked at, and how many of a workspace at a time. */
const ROUTINE_MS = 5 * 60_000;
/**
 * The same where a webhook is at work. Its events can be lost, and it may not send reviews at all, so HELIX never stops
 * looking. After a day without an event it is taken to be gone.
 */
const ROUTINE_WITH_EVENTS_MS = 60 * 60_000;
const EVENTS_EXPIRE_MS = 24 * 3600_000;
const ROUTINE_SIZE = 15;
const FOLLOW_MERGED_MS = 24 * 3600_000;

const seenBefore = (ms: number) => lt(p.refreshedAt, new Date(Date.now() - ms + 30_000));

/**
 * Followed while they are open, and for a day after the merge, because that is when a change is deployed. One that was
 * never read as a whole is always due, because HELIX may have missed what was said about it before.
 */
const isDue = () => {
  const { lastEventAt } = schema.repositories;
  const hasNoEvents = or(isNull(lastEventAt), lt(lastEventAt, new Date(Date.now() - EVENTS_EXPIRE_MS)));
  return and(
    eq(p.provider, "github"),
    or(
      inArray(p.state, ["open", "draft"]),
      and(eq(p.state, "merged"), gt(p.mergedAt, new Date(Date.now() - FOLLOW_MERGED_MS))),
    ),
    or(isNull(p.refreshedAt), seenBefore(ROUTINE_WITH_EVENTS_MS), and(hasNoEvents, seenBefore(ROUTINE_MS))),
  );
};

/** GitHub often cannot reach HELIX, so HELIX asks as well. One job for each workspace. */
export async function queueRoutineRefreshes(ctx: AppContext): Promise<void> {
  const i = schema.integrations;
  const waiting = await ctx.db
    .selectDistinct({ workspaceId: i.workspaceId })
    .from(i)
    .innerJoin(p, eq(p.workspaceId, i.workspaceId))
    .innerJoin(schema.repositories, eq(schema.repositories.id, p.repositoryId))
    .where(and(eq(i.kind, "github"), eq(i.status, "connected"), isNotNull(i.secretCipher), isDue()));
  for (const { workspaceId } of waiting)
    await ctx.jobs.insert(ctx.db, {
      kind: REFRESH_PULL_REQUESTS_JOB,
      workspaceId,
      payload: {},
      dedupeKey: `${REFRESH_PULL_REQUESTS_JOB}:${workspaceId}`,
      // The next round is the next try.
      maxAttempts: 1,
    });
}

/** One after the other, the longest unseen first, and not a request more once GitHub does not answer. */
export async function refreshPullRequests(ctx: AppContext, workspaceId: string): Promise<void> {
  const due = await ctx.db
    .select({ id: p.id })
    .from(p)
    .innerJoin(schema.repositories, eq(schema.repositories.id, p.repositoryId))
    .where(and(eq(p.workspaceId, workspaceId), isDue()))
    .orderBy(sql`${p.refreshedAt} asc nulls first`, asc(p.id))
    .limit(ROUTINE_SIZE);
  const until = Date.now() + ROUTINE_MS / 2;
  const lostAccess: LostAccess = new Map();
  for (const { id } of due) {
    if (Date.now() > until) return;
    // Written first, so one that GitHub refuses does not keep the others waiting. Not a change anybody has to see.
    await ctx.db
      .update(p)
      .set({ refreshedAt: new Date() })
      .where(and(eq(p.workspaceId, workspaceId), eq(p.id, id)));
    try {
      await syncPullRequest(ctx, systemCaller(workspaceId, GITHUB), id, "routine", lostAccess);
    } catch (error) {
      ctx.log.warn({ err: error, pullRequestId: id }, "a pull request could not be refreshed");
      if (error instanceof github.GitHubError && (error.retryable || error.githubStatus === 401)) return;
    }
  }
}

/** Null when the token may not read checks. That is unknown, which is different from "no checks". */
async function readChecks(connection: github.GitHub, name: string, sha: string) {
  try {
    return await github.getChecks(connection, name, sha);
  } catch (error) {
    if (error instanceof github.GitHubError && error.githubStatus === 403 && !error.retryable) return null;
    throw error;
  }
}

function describeGitHubChecks(checks: CheckResult[]): string {
  const named = (label: string, statuses: string[]) => {
    const names = checks.filter((check) => statuses.includes(check.status)).map((check) => check.name);
    return names.length > 0 ? `${label}: ${names.join(", ")}.` : null;
  };
  return [
    "Checks on GitHub.",
    named("Failed", ["failed"]),
    named("Not finished", ["pending", "running"]),
    named("Passed", ["passed"]),
    named("Skipped", ["skipped"]),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 2000);
}

/** Checks GitHub ran on the exact proposed commit, away from the agent, count as independent verification. */
async function recordGitHubChecks(
  w: Write,
  repositoryId: string,
  sha: string,
  { status, checks }: github.CombinedChecks,
): Promise<void> {
  const x = schema.executions;
  const executions = await w.tx
    .select({ id: x.id })
    .from(x)
    .where(and(eq(x.workspaceId, w.workspaceId), eq(x.repositoryId, repositoryId), eq(x.headSha, sha)))
    .orderBy(asc(x.id));
  for (const { id } of executions) {
    const execution = await lockExecution(w, id);
    if (execution.headSha !== sha || status === null) continue;
    await recordEvidence(w, execution, {
      level: "independent",
      status,
      source: "github",
      actor: GITHUB,
      headSha: sha,
      summary: describeGitHubChecks(checks),
      checks: checks.slice(0, 100),
    });
  }
}

/** Reads the combined result of an exact commit and updates every pull request and execution that proposes it. */
export async function refreshChecks(
  ctx: AppContext,
  workspaceId: string,
  repositoryId: string,
  sha: string,
): Promise<void> {
  for (let i = 0; i < SYNC_TRIES; i++) if (await tryRefreshChecks(ctx, workspaceId, repositoryId, sha)) return;
  // Not one of HELIX's own refusals, which are final. The job tries again later.
  throw new Error(`The checks of ${sha} kept changing while they were read`);
}

/**
 * False when something was written about this commit while GitHub was asked: another job may have read a newer answer
 * and stored it first, and this one would put the old one back.
 */
async function tryRefreshChecks(
  ctx: AppContext,
  workspaceId: string,
  repositoryId: string,
  sha: string,
): Promise<boolean> {
  const x = schema.executions;
  const where = and(eq(p.workspaceId, workspaceId), eq(p.repositoryId, repositoryId), eq(p.headSha, sha));
  const proposed = and(eq(x.workspaceId, workspaceId), eq(x.repositoryId, repositoryId), eq(x.headSha, sha));
  const executionsOn = (on: Database) =>
    on.select({ id: x.id, updatedAt: x.updatedAt }).from(x).where(proposed).orderBy(asc(x.id));
  const pullRequestsOn = (on: Database) =>
    on.select({ id: p.id, updatedAt: p.updatedAt, checks: p.checks }).from(p).where(where).orderBy(asc(p.id));
  const before = [await executionsOn(ctx.db), await pullRequestsOn(ctx.db)];
  // Most commits in a repository have nothing to do with HELIX.
  if (before.every((rows) => rows.length === 0)) return true;
  const repository = await loadRepository(ctx.db, workspaceId, repositoryId);
  const connection = await github.requireGitHub(ctx, workspaceId);
  const combined = await github.getChecks(connection, repository.name, sha);
  return write(ctx, systemCaller(workspaceId), async (w) => {
    const executions = await executionsOn(w.tx).for("update");
    const rows = await pullRequestsOn(w.tx).for("update");
    if (!isDeepStrictEqual([executions, rows], before)) return false;
    await recordGitHubChecks(w, repositoryId, sha, combined);
    for (const row of rows)
      if (row.checks !== combined.status) await savePullRequest(w, row.id, { checks: combined.status });
    return true;
  });
}

export interface Deployment {
  sha: string;
  status: "success" | "failure";
  environment: string;
  url: string | null;
  /** Null when the reporter did not say. The name of the environment decides then. */
  isProduction: boolean | null;
}

const NOT_PRODUCTION =
  /(?:^|[^a-z])(?:previews?|staging|stage|tests?|testing|dev|develop|development|qa|uat|review|sandbox|canary|ci|pr)(?![a-z])/i;

/** Where deployments were heard of. */
type DeploymentReporter = { source: "github" | "webhook"; actor: Actor; repositoryIds?: string[] };

/** Records one deployment, and what it proves. */
export async function recordDeployment(
  w: Write,
  deployment: Deployment,
  by: DeploymentReporter,
): Promise<ExecutionRow[]> {
  const { matches, proven } = await noteDeployment(w, deployment, by);
  for (const execution of proven) await recordLiveDeployments(w, execution, by);
  return matches;
}

/**
 * Notes a deployment in the history of every execution whose proposed commit, or its merge commit, is the one deployed.
 * It proves something only when people can use the change: in production, after a person let it through. A preview of a
 * change nobody has looked at is worth knowing, and proves nothing.
 */
async function noteDeployment(
  w: Write,
  { sha, status, environment, url, isProduction }: Deployment,
  by: DeploymentReporter,
): Promise<{ matches: ExecutionRow[]; proven: ExecutionRow[] }> {
  const x = schema.executions;
  const merged = w.tx
    .select({ id: p.id })
    .from(p)
    .where(
      and(
        eq(p.workspaceId, w.workspaceId),
        eq(p.mergeSha, sha),
        or(eq(p.id, x.pullRequestId), eq(p.executionId, x.id)),
      ),
    );
  const matches = await w.tx
    .select({ execution: x, isMerge: sql<boolean>`exists ${merged}` })
    .from(x)
    .where(
      and(
        eq(x.workspaceId, w.workspaceId),
        by.repositoryIds ? inArray(x.repositoryId, by.repositoryIds) : undefined,
        or(eq(x.headSha, sha), exists(merged)),
      ),
    )
    .orderBy(asc(x.id))
    .for("update", { of: x });
  const isLive = isLiveName(environment, isProduction);
  const data = { environment, status, sha, url, isLive };
  for (const { execution } of matches)
    if (!(await isLastDeployment(w, execution, data)))
      await recordRunActivity(w, execution, "execution.deployed", data, by.actor);
  return {
    matches: matches.map(({ execution }) => execution),
    proven: matches
      .filter(({ execution, isMerge }) => isLive && (isMerge || execution.review === "approved"))
      .map(({ execution }) => execution),
  };
}

/** One result for all live environments. When it failed in one, the change is not live for everybody. */
async function recordLiveDeployments(w: Write, execution: ExecutionRow, by: DeploymentReporter): Promise<void> {
  const live = await liveDeployments(w, execution);
  const decisive = live.find((each) => each.status === "failure") ?? live[0];
  if (!decisive) return;
  const lines = live.map(
    ({ status, environment, url }) =>
      `${status === "success" ? "Deployed" : "Deployment failed"} to ${environment}${url ? `: ${url}` : ""}`,
  );
  await recordEvidence(w, execution, {
    level: "deployment",
    status: decisive.status === "success" ? "passed" : "failed",
    source: by.source,
    actor: by.actor,
    headSha: decisive.sha,
    summary: lines.join(". ").slice(0, 2000),
  });
}

const isLiveName = (environment: string, isProduction: boolean | null | undefined) =>
  isProduction ?? !NOT_PRODUCTION.test(environment);

/** How the last deployment of this change to each live environment went, sorted by name. */
async function liveDeployments(w: Write, execution: ExecutionRow): Promise<Omit<Deployment, "isProduction">[]> {
  const a = schema.activity;
  const merges = await w.tx
    .select({ sha: p.mergeSha })
    .from(p)
    .where(
      and(
        eq(p.workspaceId, w.workspaceId),
        execution.pullRequestId
          ? or(eq(p.id, execution.pullRequestId), eq(p.executionId, execution.id))
          : eq(p.executionId, execution.id),
      ),
    );
  // What went out before a person let the change through does not count.
  const shas = [...merges.map((each) => each.sha), execution.review === "approved" ? execution.headSha : null].flatMap(
    (sha) => sha ?? [],
  );
  if (shas.length === 0) return [];
  const rows = await w.tx
    .selectDistinctOn([sql`${a.data}->>'environment'`], { data: a.data })
    .from(a)
    .where(
      and(
        eq(a.workspaceId, w.workspaceId),
        eq(a.subjectType, "execution"),
        eq(a.subjectId, execution.id),
        eq(a.verb, "execution.deployed"),
        inArray(sql`${a.data}->>'sha'`, shas),
      ),
    )
    .orderBy(sql`${a.data}->>'environment'`, desc(a.id));
  return rows
    .map(({ data }) => data as unknown as Omit<Deployment, "isProduction"> & { isLive?: boolean })
    .filter((each) => isLiveName(each.environment, each.isLive));
}

/** The same report often arrives twice, for example when GitHub delivers an event again. */
async function isLastDeployment(w: Write, execution: ExecutionRow, data: Record<string, unknown>): Promise<boolean> {
  const a = schema.activity;
  const [last] = await w.tx
    .select({ status: sql<string>`${a.data}->>'status'` })
    .from(a)
    .where(
      and(
        eq(a.workspaceId, w.workspaceId),
        eq(a.subjectType, "execution"),
        eq(a.subjectId, execution.id),
        eq(a.verb, "execution.deployed"),
        sql`${a.data}->>'sha' = ${data.sha}`,
        sql`${a.data}->>'environment' = ${data.environment}`,
      ),
    )
    .orderBy(desc(a.id))
    .limit(1);
  return last?.status === data.status;
}

/**
 * What GitHub says about deployments, oldest first, whether a webhook brought it or HELIX asked. Several of the same
 * change come to one result.
 */
export async function recordGitHubDeployments(
  w: Write,
  repositoryIds: string[],
  deployments: readonly github.RemoteDeployment[],
): Promise<void> {
  const by: DeploymentReporter = { source: "github", actor: GITHUB, repositoryIds };
  const proven = new Map<string, ExecutionRow>();
  for (const deployment of deployments) {
    const noted = await noteDeployment(w, { ...deployment, environment: storable(deployment.environment) }, by);
    for (const execution of noted.proven) proven.set(execution.id, execution);
  }
  for (const execution of proven.values()) await recordLiveDeployments(w, execution, by);
}

/** Whether a decision says more than the one stored for the same person. Events can arrive late, or once more. */
function isNewer(next: RemoteReviewer, stored: RemoteReviewer | undefined): boolean {
  if (!stored) return true;
  // A dismissal keeps the id and the time of the review it takes back.
  if (next.reviewId === stored.reviewId) return next.decision === "dismissed" && stored.decision !== "dismissed";
  const [at, before] = [Date.parse(next.submittedAt), Date.parse(stored.submittedAt)];
  return at === before ? next.reviewId > stored.reviewId : at > before;
}

const DECIDED: Record<RemoteReviewer["decision"], string | null> = {
  approved: "approved",
  changes_requested: "asked for changes on",
  // Somebody else did this to the review, and nobody has to act on it.
  dismissed: null,
};
/** The lines of one review arrive as one event each. They are told about together. */
const SAME_REVIEW_MS = 10 * 60_000;
/** By then a review that GitHub does not list is gone. */
const LISTED_AFTER_MS = 10 * 60_000;

/** Takes over what people of the repository decided and wrote on GitHub. Safe to repeat, in any order. */
export async function recordRemoteReviews(
  w: Write,
  repositoryId: string,
  number: number,
  news: {
    reviews: readonly github.RemoteReview[];
    comments: readonly github.RemoteReviewComment[];
    /** Every review there is, not only what is new. */
    areAll?: boolean;
    /** From `whoLostAccess`. */
    withoutAccess?: ReadonlySet<string>;
  },
): Promise<void> {
  const [known] = await w.tx
    .select({ id: p.id })
    .from(p)
    .where(and(eq(p.workspaceId, w.workspaceId), eq(p.repositoryId, repositoryId), eq(p.number, number)));
  if (!known) return;
  const { pullRequest, execution } = await lockPullRequest(w, known.id);
  const nameOf = (by: { name: string }) => storable(by.name.slice(0, 100));

  const latest = new Map(pullRequest.reviewers.map((each) => [each.id, each]));
  // Who lost access or deleted their account has no say any more, and could not take back what they decided.
  const isStillThere = ({ id, decision, reviewId, submittedAt }: RemoteReviewer) => {
    const listed = news.reviews.find((each) => each.id === reviewId);
    // An event can be faster than GitHub's own list, and nothing may be unlocked because of that.
    if (!listed) return Date.parse(submittedAt) > Date.now() - LISTED_AFTER_MS;
    if (listed.isByMember || listed.decision === "dismissed") return true;
    // Looking like an outsider is not enough to unlock something. A deleted account has another id here.
    return decision === "changes_requested" && listed.by.id === id && !news.withoutAccess?.has(id);
  };
  const dropped = news.areAll
    ? pullRequest.reviewers.filter((each) => each.decision !== "dismissed" && !isStillThere(each))
    : [];
  for (const { id } of dropped) latest.delete(id);

  const decided = new Set<string>();
  for (const { id, by, decision, submittedAt, isByMember, ...review } of news.reviews) {
    // Somebody with a say dismissed it, whoever wrote it. By then the author can be unknown, so the review is matched.
    const stored = decision === "dismissed" ? [...latest.values()].find((each) => each.reviewId === id) : undefined;
    const headSha = review.headSha ?? stored?.headSha;
    if (!decision || !headSha || !(isByMember || stored)) continue;
    const next = {
      id: stored?.id ?? by.id,
      name: isByMember || !stored ? nameOf(by) : stored.name,
      decision,
      headSha,
      reviewId: id,
      submittedAt: submittedAt.toISOString(),
    };
    if (!isNewer(next, latest.get(next.id))) continue;
    latest.set(next.id, next);
    decided.add(next.id);
  }
  const reviewers = [...latest.values()];
  const isHeld = !news.areAll && isUnexplained(pullRequest);
  const review =
    !isHeld && (decided.size > 0 || news.areAll)
      ? reviewFor(execution, pullRequest.headSha, reviewers)
      : pullRequest.review;
  // Until everything was read once, somebody HELIX does not know of may have asked for changes.
  if (!news.areAll && (isHeld || pullRequest.refreshedAt === null))
    await w.enqueue(
      SYNC_PULL_REQUEST_JOB,
      { pullRequestId: pullRequest.id },
      { dedupeKey: `${SYNC_PULL_REQUEST_JOB}:${pullRequest.id}:${pullRequest.headSha}` },
    );
  const isNews = decided.size > 0 || dropped.length > 0 || review !== pullRequest.review;
  const row = isNews ? await savePullRequest(w, pullRequest.id, { reviewers, review }) : pullRequest;
  // An approval of an older commit says nothing about the current one.
  const counted = reviewers.filter(
    (each) => decided.has(each.id) && (each.decision !== "approved" || each.headSha === row.headSha),
  );
  for (const { id, name, decision } of dropped)
    if (decision === "changes_requested" && news.withoutAccess?.has(id))
      await recordActivity(w, row, "pull_request.request_dropped", { by: name }, HELIX);
  for (const { name, decision } of counted)
    await recordActivity(
      w,
      row,
      "pull_request.reviewed",
      { decision, by: name },
      { type: "integration", id: null, name },
    );

  const { added, hasChanged } = await addOutsideComments(w, row, [
    ...news.reviews.flatMap((review) =>
      review.body && review.isByMember
        ? {
            externalId: `github:review:${review.id}`,
            externalUrl: review.url,
            author: nameOf(review.by),
            body: storable(review.body),
            anchor: null,
            createdAt: review.submittedAt,
            updatedAt: review.submittedAt,
          }
        : [],
    ),
    ...news.comments.flatMap((comment) =>
      comment.body
        ? {
            externalId: `github:comment:${comment.id}`,
            externalUrl: comment.url,
            author: nameOf(comment.by),
            // A comment on a whole file has no line to stand beside.
            body: storable(comment.anchor ? comment.body : `${comment.path}: ${comment.body}`),
            anchor: comment.anchor && { ...comment.anchor, path: storable(comment.anchor.path) },
            createdAt: comment.createdAt,
            updatedAt: comment.updatedAt,
          }
        : [],
    ),
  ]);
  if (hasChanged && !isNews) w.upsert("pullRequests", toPullRequest(row));

  const about = `#${row.number} ${row.title}`;
  for (const name of new Set([...counted.map((each) => each.name), ...added.map((each) => each.author)])) {
    const said = added.find((each) => each.author === name);
    const verb = counted.map((each) => (each.name === name ? DECIDED[each.decision] : null)).find(Boolean);
    if (!verb && (!said || (said.anchor && (await wasJustTold(w, row, name))))) continue;
    await tellPeople(w, row, execution, {
      kind: verb ? "status" : "comment",
      title: `${name} ${verb ?? "commented on"} ${about}`,
      body: said ? excerpt(said.body) : "",
      commentId: said?.id,
    });
  }
}

async function wasJustTold(w: Write, pr: PullRequestRow, name: string): Promise<boolean> {
  const n = schema.notifications;
  const [told] = await w.tx
    .select({ id: n.id })
    .from(n)
    .where(
      and(
        eq(n.workspaceId, w.workspaceId),
        eq(n.subjectType, "pull_request"),
        eq(n.subjectId, pr.id),
        sql`starts_with(${n.title}, ${`${name} `})`,
        gt(n.createdAt, new Date(Date.now() - SAME_REVIEW_MS)),
      ),
    )
    .limit(1);
  return told !== undefined;
}

/* ───────────── Opening ───────────── */

function describePullRequest(ctx: AppContext, execution: ExecutionRow, issue: IssueRow, agent: string): string {
  const evidence = EVIDENCE_LEVELS.flatMap((level) => {
    // What the agent said about itself is quoted below, and must not stand beside what was checked.
    const status = level === "agent_report" ? null : execution.evidence[level];
    return status ? [`- ${EVIDENCE_LABEL[level]}: ${status}`] : [];
  });
  const flags = (execution.flags as ExecutionFlag[]).map((flag) => `- ${EXECUTION_FLAG_LABEL[flag]}`);
  const quoted = execution.agentSummary?.slice(0, 20_000).split("\n");
  return [
    `Proposed for ${issue.identifier}: ${inert(issue.title)}`,
    `Written by ${agent} in [HELIX run ${execution.number}](${ctx.config.publicUrl}/executions/${execution.id}), reviewed and approved by a person at ${execution.headSha}.`,
    `### Evidence\n\n${evidence.join("\n")}`,
    flags.length > 0 && `### Worth a look\n\n${flags.join("\n")}`,
    quoted && `### What the agent reported\n\n${quoted.map((line) => `> ${inert(line)}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const titleFor = (issue: IssueRow) => `${issue.identifier}: ${issue.title}`.slice(0, 250);

async function executionFiles(db: Database, execution: ExecutionRow): Promise<ChangedFile[]> {
  const c = schema.changedFiles;
  const rows = await db
    .select({ file: c.file })
    .from(c)
    .where(and(eq(c.workspaceId, execution.workspaceId), eq(c.ownerType, "execution"), eq(c.ownerId, execution.id)))
    .orderBy(asc(c.position));
  return rows.map((row) => row.file);
}

/** Records a pull request that lives only in HELIX, for a repository without a host. Its branch was already pushed. */
export async function openLocalPullRequest(w: Write, before: ExecutionRow, draft: boolean): Promise<PullRequestRow> {
  if (before.pullRequestId) return loadPullRequest(w.tx, w.workspaceId, before.pullRequestId);
  // Holding the repository makes numbering take turns.
  await w.tx
    .select({ id: schema.repositories.id })
    .from(schema.repositories)
    .where(eq(schema.repositories.id, before.repositoryId))
    .for("update");
  const [last] = await w.tx
    .select({ number: sql<number>`coalesce(max(${p.number}), 0)::int` })
    .from(p)
    .where(eq(p.repositoryId, before.repositoryId));
  const { issue, agent } = await loadSubject(w, before);
  const [row] = await w.tx
    .insert(p)
    .values({
      id: createId("pullRequest"),
      workspaceId: w.workspaceId,
      projectId: before.projectId,
      repositoryId: before.repositoryId,
      executionId: before.id,
      issueId: before.issueId,
      provider: "local",
      number: (last?.number ?? 0) + 1,
      title: titleFor(issue),
      body: describePullRequest(w.ctx, before, issue, agent.name),
      state: draft ? "draft" : "open",
      author: agentActor(agent),
      headBranch: before.headBranch ?? "",
      baseBranch: before.baseBranch,
      headSha: before.headSha,
      additions: before.additions,
      deletions: before.deletions,
      filesChanged: before.filesChanged,
      commits: before.commits,
      review: approvalFor(before, before.headSha),
    })
    .returning();
  const pr = found(row, "Pull request");
  w.upsert("pullRequests", toPullRequest(pr));
  await storeFiles(w, "pull_request", pr.id, await executionFiles(w.tx, before));
  await updateExecution(w, before.id, { pullRequestId: pr.id, currentActivity: null });
  await w.index({
    type: "pull_request",
    id: pr.id,
    title: `#${pr.number} ${pr.title}`,
    body: pr.body,
    parent: { type: "issue", id: issue.id },
  });
  await recordActivity(w, pr, "pull_request.opened");
  return pr;
}

async function loadExecution(ctx: AppContext, workspaceId: string, id: string): Promise<ExecutionRow> {
  const x = schema.executions;
  const [row] = await ctx.db
    .select()
    .from(x)
    .where(and(eq(x.workspaceId, workspaceId), eq(x.id, id)));
  return found(row, "Execution");
}

/** Opens the pull request on GitHub for a branch that was already pushed. Safe to repeat. */
export async function openGitHubPullRequest(
  ctx: AppContext,
  caller: Caller,
  executionId: string,
  draft: boolean,
): Promise<PullRequestRow> {
  const execution = await loadExecution(ctx, caller.workspaceId, executionId);
  if (execution.pullRequestId) return loadPullRequest(ctx.db, caller.workspaceId, execution.pullRequestId);
  const repository = await loadRepository(ctx.db, caller.workspaceId, execution.repositoryId);
  const connection = await github.requireGitHub(ctx, caller.workspaceId);
  const [subject] = await ctx.db
    .select({ issue: schema.issues, agent: schema.agents })
    .from(schema.issues)
    .innerJoin(schema.agents, eq(schema.agents.id, execution.agentId))
    .where(and(eq(schema.issues.workspaceId, caller.workspaceId), eq(schema.issues.id, execution.issueId)));
  const { issue, agent } = found(subject, "Issue");
  const remote = await github.createPullRequest(connection, repository.name, {
    title: `${issue.identifier}: ${inert(issue.title)}`.slice(0, 250),
    body: describePullRequest(ctx, execution, issue, agent.name),
    head: execution.headBranch ?? "",
    base: execution.baseBranch,
    draft,
  });
  const files = await executionFiles(ctx.db, execution);
  return write(ctx, caller, (w) =>
    applyRemotePullRequest(w, repository, remote, { files, commits: execution.commits, actor: agentActor(agent) }),
  );
}

/**
 * GitHub lost a branch that was pushed before. Pushes the approved commit again, after which the pull request opens by
 * itself. `again` keeps a branch that disappears every time from being pushed forever.
 */
export async function pushLostBranch(w: Write, executionId: string, draft: boolean): Promise<void> {
  const execution = await lockExecution(w, executionId);
  if (execution.pullRequestId) return;
  const push = await latestJob(w.tx, execution, "push");
  if (push && isUnfinished(push)) return;
  const queued = await enqueuePush(w, execution, { openPullRequest: { draft, again: true } });
  if (!queued)
    throw conflict(
      "The branch does not exist on GitHub any more, and the runner that holds the commits was removed. Start a new run.",
    );
  await updateExecution(w, executionId, {
    currentActivity: `The branch does not exist on GitHub any more. ${queued.currentActivity} again`,
  });
}

/** Tells the people involved that a step after approval did not work, and why. */
export async function reportFollowThroughFailure(
  w: Write,
  execution: ExecutionRow,
  verb: "execution.push_failed" | "pull_request.open_failed" | "pull_request.merge_failed",
  title: string,
  detail: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await recordRunActivity(w, execution, verb, { ...data, detail: storable(detail.slice(0, 2000)) });
  // Nothing else about the run changes. Sending it again is what makes an open page read the reason.
  await updateExecution(w, execution.id, { currentActivity: null });
  const { issue } = await loadSubject(w, execution);
  await w.notify([...watchers(execution, issue), execution.reviewedBy], {
    kind: "execution_failed",
    title: `${issue.identifier}: ${title}`,
    body: storable(detail.slice(0, 500)),
    subject: { type: "execution", id: execution.id },
  });
}

/** A person asks for a pull request. Needs an approved commit whose branch HELIX was allowed to push. */
export async function requestPullRequest(
  ctx: AppContext,
  caller: Caller,
  executionId: string,
  draft: boolean,
): Promise<PullRequestRow> {
  if (caller.executionId) throw forbidden("An agent cannot open a pull request");
  const execution = await loadExecution(ctx, caller.workspaceId, executionId);
  if (execution.pullRequestId) return loadPullRequest(ctx.db, caller.workspaceId, execution.pullRequestId);
  if (execution.review !== "approved")
    throw conflict("Approve this execution first. Only a reviewed commit can become a pull request.");
  if (execution.filesChanged === 0) throw conflict("This run changed nothing, so there is nothing to propose.");

  const push = await latestJob(ctx.db, execution, "push");
  if (push?.state !== "succeeded") {
    if (push && isUnfinished(push)) throw conflict("The branch is still being pushed. Try again when that is done.");
    if (!execution.permissions.pushBranch)
      throw conflict(
        "This run was not allowed to push its branch. A reviewer can push the approved commit from the page of the run.",
      );
    const queued = await write(ctx, caller, async (w) =>
      enqueuePush(w, await lockExecution(w, executionId), { openPullRequest: { draft } }),
    );
    throw conflict(
      queued
        ? "The branch was not pushed yet. HELIX is trying again now, and opens the pull request once that works."
        : "The runner that holds the commits was removed, so the branch cannot be pushed.",
    );
  }
  const repository = await loadRepository(ctx.db, caller.workspaceId, execution.repositoryId);
  const pr =
    repository.provider === "github"
      ? await openGitHubPullRequest(ctx, caller, executionId, draft).catch(async (error) => {
          if (!github.isMissingBranch(error)) throw error;
          await write(ctx, caller, (w) => pushLostBranch(w, executionId, draft));
          throw conflict(
            "The branch does not exist on GitHub any more. HELIX is pushing it again, and opens the pull request once that works.",
          );
        })
      : await write(ctx, caller, async (w) => openLocalPullRequest(w, await lockExecution(w, executionId), draft));
  await write(ctx, caller, (w) =>
    w.audit("pull_request.opened", { type: "pull_request", id: pr.id }, { headSha: pr.headSha, draft }),
  );
  return pr;
}

const isUnfinished = (job: { state: string }) => ["queued", "claimed"].includes(job.state);

/**
 * A reviewer takes an approved commit further: HELIX pushes exactly that commit and opens a pull request. What the
 * agent was allowed to do does not matter, because this is not the agent's decision, and its permissions stay as they
 * are. Safe to repeat, also after a step failed.
 */
export async function deliverExecution(
  w: Write,
  id: string,
  { headSha, draft }: { headSha: string; draft: boolean },
): Promise<ExecutionRow> {
  if (!w.caller.userId || w.caller.executionId)
    throw forbidden("Only a signed-in person can deliver a run. A token cannot decide that a commit is pushed.");
  const execution = await lockExecution(w, id);
  if (execution.state !== "completed" || execution.review !== "approved")
    throw conflict("Approve this run first. Only a commit that a person approved can be pushed.");
  if (execution.headSha !== headSha)
    throw stale("This is not the commit that was approved. Look at the current version of the run.");
  if (execution.filesChanged === 0) throw conflict("This run changed nothing, so there is nothing to propose.");
  if (execution.pullRequestId) return execution;

  await w.audit(
    "execution.delivered",
    { type: "execution", id },
    { headSha, branch: execution.headBranch, draft, agentMayPush: execution.permissions.pushBranch },
  );
  const push = await latestJob(w.tx, execution, "push");
  if (push && isUnfinished(push)) {
    const payload = { ...push.payload, openPullRequest: { draft } };
    await w.tx.update(schema.runnerJobs).set({ payload }).where(eq(schema.runnerJobs.id, push.id));
    return execution;
  }
  if (push?.state === "succeeded") {
    await openAfterPush(w, execution, draft);
    return lockExecution(w, id);
  }
  const queued = await enqueuePush(w, execution, { openPullRequest: { draft } });
  if (!queued)
    throw conflict("The runner that holds these commits was removed, so HELIX cannot push them. Start a new run.");
  return queued;
}

/** The branch is where it should be. Opens the pull request now, or lets a job do it when GitHub has to be asked. */
export async function openAfterPush(
  w: Write,
  execution: ExecutionRow,
  draft: boolean,
  pushedAgain = false,
): Promise<void> {
  const repository = await loadRepository(w.tx, w.workspaceId, execution.repositoryId);
  if (repository.provider === "local") {
    await openLocalPullRequest(w, execution, draft);
    return;
  }
  await updateExecution(w, execution.id, { currentActivity: "Opening the pull request on GitHub" });
  const dedupeKey = `${OPEN_PULL_REQUEST_JOB}:${execution.id}`;
  // One that waits for GitHub's request limit tries now instead, because somebody asked, and does what they asked for.
  // That the branch was pushed again stays known, so that it does not happen a second time.
  const asked = JSON.stringify({ draft, ...(pushedAgain ? { pushedAgain } : {}) });
  await w.tx
    .update(schema.jobs)
    .set({ runAt: new Date(), payload: sql`${schema.jobs.payload} || ${asked}::jsonb` })
    .where(and(eq(schema.jobs.dedupeKey, dedupeKey), eq(schema.jobs.state, "queued")));
  await w.enqueue(OPEN_PULL_REQUEST_JOB, { executionId: execution.id, draft, pushedAgain }, { dedupeKey });
}

/** Only for local repositories: GitHub decides about its own drafts, and tells HELIX when one becomes ready. */
export async function markReady(w: Write, id: string): Promise<PullRequestRow> {
  if (w.caller.executionId) throw forbidden("An agent cannot decide that its draft is ready");
  const { pullRequest } = await lockPullRequest(w, id);
  if (pullRequest.state === "open") return pullRequest;
  if (pullRequest.state !== "draft") throw conflict(`This pull request is already ${pullRequest.state}.`);
  if (pullRequest.provider !== "local") throw conflict("Mark this draft as ready on GitHub. HELIX follows it.");
  const row = await savePullRequest(w, id, { state: "open" });
  await recordActivity(w, row, "pull_request.ready");
  await w.audit("pull_request.ready", { type: "pull_request", id }, { headSha: row.headSha });
  return row;
}

/* ───────────── Merging ───────────── */

function assertMergeable(pr: PullRequestRow, headSha: string): void {
  if (pr.state === "merged") throw conflict("This pull request is already merged.");
  if (pr.state === "closed") throw conflict("This pull request is closed. Reopen it before merging.");
  if (pr.state === "draft") throw conflict("This pull request is a draft. Mark it as ready before merging.");
  if (pr.headSha !== headSha)
    throw stale("This pull request has new commits since you opened it. Look at them before merging.");
  if (pr.review !== "approved") throw conflict("This commit has not been approved. Review it before merging.");
}

/**
 * The pull request as GitHub has it now. HELIX may not have heard yet that somebody asked for changes, or that a commit
 * was pushed, so what is stored is never enough to merge on.
 */
async function readBeforeMerge(ctx: AppContext, caller: Caller, id: string): Promise<PullRequestRow> {
  try {
    return await syncPullRequest(ctx, caller, id, "merge");
  } catch (error) {
    if (!(error instanceof github.GitHubError)) throw error;
    throw new HelixError(
      error.code,
      `HELIX did not merge, because it could not check the latest reviews on GitHub first. ${error.message.replace(/[.\s]+$/, "")}. Try again once that works.`,
    );
  }
}

export async function mergePullRequest(
  ctx: AppContext,
  caller: Caller,
  id: string,
  input: { method: "merge" | "squash"; headSha: string },
): Promise<PullRequestRow> {
  if (caller.executionId) throw forbidden("An agent cannot merge");
  const { method, headSha } = input;
  const pr = await loadPullRequest(ctx.db, caller.workspaceId, id);
  // What else is stored about one on GitHub may be old, in both directions. It is read again below.
  if (pr.provider === "local" || pr.state === "merged") assertMergeable(pr, headSha);

  if (pr.provider === "local")
    return write(ctx, caller, async (w) => {
      const { pullRequest, execution } = await lockPullRequest(w, id);
      assertMergeable(pullRequest, headSha);
      if (!execution) throw conflict("This pull request has no execution, so no runner holds its commits.");
      const j = schema.runnerJobs;
      const [merging] = await w.tx
        .select({ id: j.id })
        .from(j)
        .where(and(eq(j.executionId, execution.id), eq(j.kind, "merge"), inArray(j.state, ["queued", "claimed"])));
      if (merging) throw conflict("This pull request is already being merged.");
      const runner = await homeRunner(w.tx, execution);
      if (!runner) throw conflict("The runner that holds these commits was removed, so HELIX cannot merge them.");
      await enqueueRunnerJob(w, execution, "merge", {
        runnerId: runner.id,
        payload: { pullRequestId: id, method, message: `${inert(pullRequest.title)} (#${pullRequest.number})` },
      });
      await w.audit("pull_request.merge_requested", { type: "pull_request", id }, { headSha, method });
      return savePullRequest(w, id, { mergeRequestedAt: new Date() });
    });

  const repository = await loadRepository(ctx.db, caller.workspaceId, pr.repositoryId);
  const connection = await github.requireGitHub(ctx, caller.workspaceId);
  const latest = await readBeforeMerge(ctx, caller, id);
  if (latest.state === "merged" && latest.headSha === headSha) {
    await write(ctx, caller, (w) =>
      w.audit(
        "pull_request.merged",
        { type: "pull_request", id },
        { headSha: latest.headSha, method, mergeSha: latest.mergeSha, foundMerged: true },
      ),
    );
    return latest;
  }
  assertMergeable(latest, headSha);
  let mergeSha: string;
  try {
    mergeSha = await github.mergePullRequest(connection, repository.name, pr.number, { sha: headSha, method });
  } catch (error) {
    // GitHub can merge and still answer with an error, or somebody merged there and no webhook said so.
    const remote = await github.getPullRequest(connection, repository.name, pr.number).catch(() => null);
    if (remote?.state !== "merged") throw error;
    return write(ctx, caller, async (w) => {
      await w.audit(
        "pull_request.merged",
        { type: "pull_request", id },
        { headSha: remote.headSha, method, mergeSha: remote.mergeSha, foundMerged: true },
      );
      return applyRemotePullRequest(w, repository, remote);
    });
  }
  return write(ctx, caller, async (w) => {
    await w.audit("pull_request.merged", { type: "pull_request", id }, { headSha, method, mergeSha });
    return markMerged(w, id, { mergeSha, mergedAt: new Date() });
  });
}

/** GitHub repositories of a workspace with this name, oldest first. Names are case-insensitive on GitHub. */
export async function repositoriesNamed(db: Database, workspaceId: string, name: string): Promise<RepositoryRow[]> {
  const r = schema.repositories;
  return db
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.provider, "github"), sql`lower(${r.name}) = ${name.toLowerCase()}`))
    .orderBy(asc(r.createdAt), asc(r.id));
}

/**
 * Which copy of a repository a pull request belongs to, when several projects use the same one: where it is already
 * known, else where its branch was made, else the oldest.
 */
export async function repositoryForPullRequest(
  db: Database,
  candidates: RepositoryRow[],
  remote: github.RemotePullRequest,
): Promise<RepositoryRow | null> {
  const [first] = candidates;
  if (!first || candidates.length === 1) return first ?? null;
  const ids = candidates.map((repository) => repository.id);
  const [known] = await db
    .select({ id: p.repositoryId })
    .from(p)
    .where(and(inArray(p.repositoryId, ids), eq(p.number, remote.number)));
  const x = schema.executions;
  const [made] = await db
    .select({ id: x.repositoryId })
    .from(x)
    .where(and(inArray(x.repositoryId, ids), eq(x.headBranch, remote.headBranch)))
    .orderBy(desc(x.createdAt));
  return candidates.find((repository) => repository.id === (known ?? made)?.id) ?? first;
}
