import {
  type Actor,
  AGENT_KIND_LABEL,
  type AgentKind,
  type AgentPermissions,
  type BodyOf,
  type ChangedFile,
  type Commit,
  canTransition,
  createId,
  EVIDENCE_LABEL,
  EVIDENCE_STATUSES,
  type EvidenceStatus,
  EXECUTION_STATE_LABEL,
  type ExecutionEnvironment,
  type ExecutionEvent,
  type ExecutionFlag,
  type ExecutionLimits,
  type ExecutionState,
  excerpt,
  FAILURE_REASON_LABEL,
  type FailureReason,
  hasUnfinishedWork,
  type IssueStatus,
  isActiveExecution,
  leftNothing,
  needsAnswer,
  suggestedIssueStatus,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";
import { alreadyCreated, badRequest, conflict, forbidden, found, type HelixError, stale } from "../kernel/errors.ts";
import { isRunnerOnline, toExecution, toIssue } from "../kernel/serialize.ts";
import { EXECUTION_CHANNEL, type Write } from "../kernel/write.ts";
import { composePrompt, loadPreviousRun, loadReproduction, type PreviousRun } from "./agent-prompt.ts";
import { redactSecrets } from "./diff-flags.ts";
import { abandonEvidence, type ExecutionRow, openChecksOf, recordEvidence } from "./evidence.ts";
import { cannotPush } from "./integration-checks.ts";
import { lockIssue, updateIssue } from "./issues.ts";
import { spentAfter } from "./limits.ts";
import { canPushTo } from "./project-repositories.ts";
import { indexRunLog } from "./run-log.ts";

export type { ExecutionRow } from "./evidence.ts";

type IssueRow = typeof schema.issues.$inferSelect;
type AgentRow = typeof schema.agents.$inferSelect;
type RepositoryRow = typeof schema.repositories.$inferSelect;
export type RunnerRow = typeof schema.runners.$inferSelect;
export type RunnerJobRow = typeof schema.runnerJobs.$inferSelect;

/** Where to continue: the agent's session and the commits that exist so far. */
export interface ResumePoint {
  sessionRef: string | null;
  /** Null when there are no commits to go on from: the new run starts where the base branch is by then. */
  baseSha: string | null;
  headSha: string | null;
}

export const RUNNER_JOB_CHANNEL = "helix_runner_jobs";

export interface DispatchInput {
  id?: string;
  issueId: string;
  repositoryId: string;
  agentId: string;
  environment: ExecutionEnvironment;
  runnerId?: string | null;
  instructions?: string;
  baseBranch?: string;
  permissions: AgentPermissions;
  limits: ExecutionLimits;
  previousExecutionId?: string | null;
  /** Begin at the base branch, although the earlier run left commits. */
  startOver?: boolean | undefined;
  /** A person asked for the earlier work by name, so a run that had started over in between does not hide it. */
  goOn?: boolean | undefined;
}

/* ───────────── State ───────────── */

export async function lockExecution(w: Write, id: string): Promise<ExecutionRow> {
  const [row] = await w.tx
    .select()
    .from(schema.executions)
    .where(and(eq(schema.executions.workspaceId, w.workspaceId), eq(schema.executions.id, id)))
    .for("update");
  return found(row, "Execution");
}

export async function updateExecution(
  w: Write,
  id: string,
  patch: Partial<typeof schema.executions.$inferInsert>,
): Promise<ExecutionRow> {
  const [row] = await w.tx
    .update(schema.executions)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(schema.executions.workspaceId, w.workspaceId), eq(schema.executions.id, id)))
    .returning();
  const execution = found(row, "Execution");
  w.upsert("executions", toExecution(execution));
  return execution;
}

const stateOf = (execution: ExecutionRow) => execution.state as ExecutionState;
export const isActive = (execution: ExecutionRow) => isActiveExecution(stateOf(execution));

export function wrongState(execution: ExecutionRow, cannot: string): HelixError {
  const label = EXECUTION_STATE_LABEL[stateOf(execution)].toLowerCase();
  return conflict(`Run ${execution.number} is ${label}, so it cannot ${cannot}.`);
}

/** Every state change goes through here, so an illegal one is always refused. */
export async function moveExecution(
  w: Write,
  execution: ExecutionRow,
  to: ExecutionState,
  patch: Partial<typeof schema.executions.$inferInsert> = {},
): Promise<ExecutionRow> {
  if (!canTransition(stateOf(execution), to))
    throw wrongState(execution, `become ${EXECUTION_STATE_LABEL[to].toLowerCase()}`);
  const moved = await updateExecution(w, execution.id, { ...patch, state: to });
  await syncIssueStatus(w, moved);
  return moved;
}

async function workspaceSettings(w: Write) {
  const [workspace] = await w.tx
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, w.workspaceId));
  return found(workspace, "Workspace").settings;
}

/** Moves the issue only when the workspace asked for that. The two lifecycles are otherwise separate. */
async function syncIssueStatus(w: Write, execution: ExecutionRow): Promise<void> {
  if (!(await workspaceSettings(w)).syncIssueStatus) return;
  const issue = await lockIssue(w, execution.issueId);
  const status = suggestedIssueStatus(stateOf(execution), issue.status as IssueStatus);
  if (status) await updateIssue(w, issue.id, { status });
}

/**
 * Adds HELIX's own entry to the event log. Only while no runner holds a lease on the execution: the runner numbers
 * the events in between. The caller holds the lock on the execution.
 */
export async function appendEvent(
  w: Write,
  executionId: string,
  event: Pick<ExecutionEvent, "kind" | "level" | "title"> & { detail?: string | null; data?: ExecutionEvent["data"] },
): Promise<void> {
  const seq = await nextEventSeq(w.tx, executionId);
  await w.tx
    .insert(schema.executionEvents)
    .values({ executionId, seq, workspaceId: w.workspaceId, detail: null, at: new Date(), ...event });
  await announceEvents(w, executionId, seq, seq);
}

export async function nextEventSeq(db: Database, executionId: string): Promise<number> {
  const [row] = await db
    .select({ next: sql<number>`coalesce(max(${schema.executionEvents.seq}) + 1, 0)::int` })
    .from(schema.executionEvents)
    .where(eq(schema.executionEvents.executionId, executionId));
  return row?.next ?? 0;
}

export async function announceEvents(w: Write, executionId: string, first: number, last: number): Promise<void> {
  await w.tx.execute(sql`select pg_notify(${EXECUTION_CHANNEL}, ${`${executionId}:${first}:${last}`})`);
}

/** The people, issue and agent an execution's news is about. */
export async function loadSubject(w: Write, execution: ExecutionRow): Promise<{ issue: IssueRow; agent: AgentRow }> {
  const [row] = await w.tx
    .select({ issue: schema.issues, agent: schema.agents })
    .from(schema.executions)
    .innerJoin(schema.issues, eq(schema.issues.id, schema.executions.issueId))
    .innerJoin(schema.agents, eq(schema.agents.id, schema.executions.agentId))
    .where(and(eq(schema.executions.workspaceId, w.workspaceId), eq(schema.executions.id, execution.id)));
  return found(row, "Execution");
}

export const agentActor = (agent: Pick<AgentRow, "id" | "name">): Actor => ({
  type: "agent",
  id: agent.id,
  name: agent.name,
});
export const watchers = (execution: ExecutionRow, issue: IssueRow) => [
  execution.createdBy.type === "user" ? execution.createdBy.id : null,
  issue.assigneeId,
];

/** Shown on the execution and on its issue. */
export async function recordRunActivity(
  w: Write,
  execution: ExecutionRow,
  verb: string,
  data: Record<string, unknown> = {},
  actor?: Actor,
): Promise<void> {
  for (const subject of [
    { type: "execution", id: execution.id },
    { type: "issue", id: execution.issueId },
  ] as const) {
    await w.activity({
      subject,
      projectId: execution.projectId,
      verb,
      data: { executionId: execution.id, number: execution.number, ...data },
      ...(actor ? { actor } : {}),
    });
  }
}

export async function runEvent(
  w: Write,
  name: string,
  execution: ExecutionRow,
  issue: IssueRow,
  more: Record<string, unknown> = {},
): Promise<void> {
  await w.event({
    name,
    subject: { type: "execution", id: execution.id },
    projectId: execution.projectId,
    payload: { ...more, execution: toExecution(execution), issue: toIssue(issue) },
  });
}

async function indexExecution(w: Write, execution: ExecutionRow, issue: IssueRow): Promise<void> {
  await w.index({
    type: "execution",
    id: execution.id,
    title: `Run ${execution.number} ${issue.identifier} ${issue.title}`,
    body: [execution.instructions, execution.agentSummary, execution.failureDetail].filter(Boolean).join("\n\n"),
    parent: { type: "issue", id: issue.id },
  });
}

/** Postgres stores neither NUL nor half a surrogate pair, and agent output contains both. */
export const storable = (text: string) =>
  text
    .replaceAll("\0", "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

/** Replaces the stored diff of an execution or a pull request. */
export async function storeFiles(
  w: Write,
  ownerType: "execution" | "pull_request",
  ownerId: string,
  files: readonly ChangedFile[],
): Promise<void> {
  const c = schema.changedFiles;
  await w.tx.delete(c).where(and(eq(c.workspaceId, w.workspaceId), eq(c.ownerType, ownerType), eq(c.ownerId, ownerId)));
  const rows = files.map((file, position) => ({
    ownerType,
    ownerId,
    position,
    workspaceId: w.workspaceId,
    file: { ...file, patch: file.patch === null ? null : storable(file.patch) },
  }));
  for (let i = 0; i < rows.length; i += 200) await w.tx.insert(c).values(rows.slice(i, i + 200));
}

const INDEXED = { files: 200, commits: 100, patch: 20_000 };

/** Makes changed files and commits findable. Their ids are "<owner id>/<path or sha>", which clients turn into links. */
export async function indexChanges(
  w: Write,
  parent: { type: "execution" | "pull_request"; id: string },
  files: readonly ChangedFile[],
  commits: readonly Commit[],
): Promise<void> {
  const d = schema.searchDocuments;
  await w.tx
    .delete(d)
    .where(
      and(
        eq(d.workspaceId, w.workspaceId),
        eq(d.parentType, parent.type),
        eq(d.parentId, parent.id),
        inArray(d.type, ["file", "commit"]),
      ),
    );
  for (const file of files.slice(0, INDEXED.files))
    await w.index({
      type: "file",
      id: `${parent.id}/${file.path}`,
      title: file.path,
      body: (file.patch ?? "").slice(0, INDEXED.patch),
      parent,
    });
  for (const commit of commits.slice(0, INDEXED.commits)) {
    const [subject = "", ...rest] = commit.message.split("\n");
    await w.index({ type: "commit", id: `${parent.id}/${commit.sha}`, title: subject, body: rest.join("\n"), parent });
  }
}

/* ───────────── Runner jobs ───────────── */

export async function enqueueRunnerJob(
  w: Write,
  execution: ExecutionRow,
  kind: RunnerJobRow["kind"],
  options: { runnerId?: string | null; requiresAgent?: string; payload?: Record<string, unknown> } = {},
): Promise<void> {
  await w.tx.insert(schema.runnerJobs).values({
    id: createId("job"),
    workspaceId: w.workspaceId,
    executionId: execution.id,
    kind,
    environment: execution.environment,
    runnerId: options.runnerId ?? null,
    requiresAgent: options.requiresAgent ?? null,
    // Carried through the run, so a rule that dispatches agents cannot keep triggering itself.
    payload: { ...options.payload, automationDepth: w.caller.automationDepth },
    createdAt: new Date(),
  });
  await w.tx.execute(sql`select pg_notify(${RUNNER_JOB_CHANNEL}, ${w.workspaceId})`);
}

/** The runner whose clone holds this execution's commits, unless it was removed. */
export async function homeRunner(
  on: Database,
  execution: Pick<ExecutionRow, "workspaceId" | "runnerId">,
): Promise<RunnerRow | null> {
  if (!execution.runnerId) return null;
  const [runner] = await on
    .select()
    .from(schema.runners)
    .where(and(eq(schema.runners.workspaceId, execution.workspaceId), eq(schema.runners.id, execution.runnerId)));
  return runner ?? null;
}

/** Unfinished jobs of an execution, locked. The caller holds the lock on the execution. */
async function openJobs(w: Write, executionId: string): Promise<RunnerJobRow[]> {
  return w.tx
    .select()
    .from(schema.runnerJobs)
    .where(
      and(
        eq(schema.runnerJobs.workspaceId, w.workspaceId),
        eq(schema.runnerJobs.executionId, executionId),
        inArray(schema.runnerJobs.state, ["queued", "claimed"]),
      ),
    )
    .for("update");
}

async function withdrawJob(w: Write, id: string): Promise<void> {
  await w.tx
    .update(schema.runnerJobs)
    .set({ state: "canceled", finishedAt: new Date() })
    .where(eq(schema.runnerJobs.id, id));
}

/** Pushes the approved commit from the clone that holds it. Null when that runner was removed. */
export async function enqueuePush(
  w: Write,
  execution: ExecutionRow,
  payload: Record<string, unknown> = {},
): Promise<ExecutionRow | null> {
  const runner = await homeRunner(w.tx, execution);
  if (!runner) return null;
  await enqueueRunnerJob(w, execution, "push", { runnerId: runner.id, payload });
  return updateExecution(w, execution.id, { currentActivity: `Waiting for ${runner.name} to push the branch` });
}

/* ───────────── Dispatch ───────────── */

const hasAgent = (runner: RunnerRow, kind: string) =>
  runner.capabilities.some((capability) => capability.kind === kind && capability.available);

async function loadRunners(db: Database, workspaceId: string): Promise<RunnerRow[]> {
  return db.select().from(schema.runners).where(eq(schema.runners.workspaceId, workspaceId));
}

/** What a queued run is waiting for, as a fact that stays true while it waits. */
function describeWait(
  runners: RunnerRow[],
  kind: AgentKind,
  environment: ExecutionEnvironment,
  pinnedId: string | null,
): string {
  const label = AGENT_KIND_LABEL[kind];
  const pinned = runners.find((runner) => runner.id === pinnedId);
  if (pinned) {
    if (!isRunnerOnline(pinned.lastSeenAt)) return `Waiting for ${pinned.name}, which was offline when this was queued`;
    if (!hasAgent(pinned, kind)) return `Waiting for ${pinned.name}, which did not have ${label} when this was queued`;
    return `Waiting for ${pinned.name}`;
  }
  const ready = runners.some(
    (runner) => runner.environment === environment && isRunnerOnline(runner.lastSeenAt) && hasAgent(runner, kind),
  );
  return ready
    ? `Waiting for a ${environment} runner`
    : `Waiting for a ${environment} runner with ${label}. None was online when this was queued`;
}

interface Targets {
  repository: RepositoryRow;
  agent: AgentRow;
}

/** Shared by dispatch and preview, so a preview never shows a brief that dispatch would refuse. */
async function loadTargets(
  db: Database,
  issue: IssueRow,
  input: Pick<DispatchInput, "repositoryId" | "agentId" | "permissions">,
): Promise<Targets> {
  const { repositories: r, agents: a } = schema;
  const [repository] = await db
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, issue.workspaceId), eq(r.id, input.repositoryId)))
    .for("share");
  if (found(repository, "Repository").projectId !== issue.projectId)
    throw badRequest("That repository belongs to another project than the issue", {
      repositoryId: "Belongs to another project",
    });
  const [agent] = await db
    .select()
    .from(a)
    .where(and(eq(a.workspaceId, issue.workspaceId), eq(a.id, input.agentId)))
    .for("share");
  if (!found(agent, "Agent").enabled)
    throw badRequest(`${agent?.name} is turned off. Turn it on or choose another agent.`, { agentId: "Turned off" });
  assertPermissions(input.permissions);
  return { repository: repository as RepositoryRow, agent: agent as AgentRow };
}

export function assertPermissions(permissions: AgentPermissions): void {
  if (permissions.openPullRequest && !permissions.pushBranch)
    throw badRequest("Opening a pull request needs permission to push the branch", {
      "permissions.openPullRequest": "Also allow pushing the branch",
    });
}

/** Branch names reach git as arguments, so anything that could read as an option or a revision is refused. */
function assertBranch(name: string): void {
  if (!/^[\w][\w./+@-]*$/.test(name) || name.includes("..") || name.includes("@{") || /[/.]$|\.lock$/.test(name))
    throw badRequest(`"${name}" is not a branch name HELIX can use`, { baseBranch: "Not a valid branch name" });
}

function branchName(identifier: string, title: string, number: number): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return `helix/${[identifier.toLowerCase(), slug, number].filter(Boolean).join("-")}`;
}

interface FollowUp {
  run: PreviousRun;
  /** Set when the new run can start from the previous one's commits. Any runner can, when `runnerId` is null. */
  continueOn: { runnerId: string | null; resume: ResumePoint; resumeOnGitHub: boolean } | null;
  /** Nobody has judged those commits yet, so the new run may find that nothing is missing. */
  isUnreviewed: boolean;
  /** Set when those commits are on a branch that is already proposed on GitHub, so new ones belong there as well. */
  pushedTo: { headBranch: string; baseBranch: string } | null;
}

/** The pull request that is open on GitHub for the branch of this run. */
async function openProposal(on: Database, row: ExecutionRow) {
  if (!row.headBranch) return null;
  const p = schema.pullRequests;
  const [open] = await on
    .select()
    .from(p)
    .where(
      and(
        eq(p.workspaceId, row.workspaceId),
        eq(p.repositoryId, row.repositoryId),
        eq(p.provider, "github"),
        eq(p.headBranch, row.headBranch),
        inArray(p.state, ["open", "draft"]),
        // A fork can have a branch of the same name. HELIX links only its own.
        isNotNull(p.executionId),
      ),
    );
  return open ?? null;
}

/** A session that went in circles, crashed or broke the rules would do so again, so a new one takes over the work. */
const LEAVES_SESSION: readonly (string | null)[] = ["loop_detected", "agent_error", "policy_violation"];
const MAX_PASSED = 20;

/**
 * The run that `last` followed, when `last` ended and left nothing: a passing error must cost neither the work that was
 * paid for nor what a person said about it. `passed` are the runs in between, newest first.
 */
async function findWork(
  on: Database,
  last: ExecutionRow,
  goOn: boolean,
): Promise<{ row: ExecutionRow; passed: ExecutionRow[] }> {
  const x = schema.executions;
  const passed: ExecutionRow[] = [];
  let row = last;
  while (leftNothing(row) && row.previousExecutionId && passed.length < MAX_PASSED) {
    // One that started over left the earlier work behind on purpose.
    if (!goOn && (await latestJob(on, row, "execute"))?.payload.startedOver) break;
    const [before] = await on
      .select()
      .from(x)
      .where(and(eq(x.workspaceId, row.workspaceId), eq(x.id, row.previousExecutionId)));
    if (!before) break;
    passed.push(row);
    row = before;
  }
  return { row, passed };
}

/** After a question: whether the run had added something to what a reviewer sent back, if one did. */
async function addedToStart(on: Database, row: ExecutionRow): Promise<boolean> {
  const job = await latestJob(on, row, "execute");
  const start = job?.payload.resume as ResumePoint | undefined;
  return start?.headSha !== row.headSha || job?.payload.isUnreviewed === true;
}

/**
 * After "changes requested", or when a run ended early, the agent continues on its earlier commits. Until they are
 * pushed they exist only in one runner's clone. After a question it continues its session, which is on that machine
 * too. After any other outcome, or without that runner, the new run starts from the base branch and is told so.
 */
async function loadFollowUp(
  on: Database,
  issue: IssueRow,
  input: Pick<
    DispatchInput,
    "previousExecutionId" | "startOver" | "goOn" | "repositoryId" | "environment" | "runnerId" | "agentId"
  >,
): Promise<FollowUp | null> {
  if (!input.previousExecutionId) return null;
  const [previous] = await on
    .select()
    .from(schema.executions)
    .where(
      and(eq(schema.executions.workspaceId, issue.workspaceId), eq(schema.executions.id, input.previousExecutionId)),
    );
  const last = found(previous, "Previous execution");
  if (last.issueId !== issue.id)
    throw badRequest("The previous execution was for another issue", { previousExecutionId: "Another issue" });
  const { row, passed } = input.startOver ? { row: last, passed: [] } : await findWork(on, last, input.goOn ?? false);
  const proposal = await openProposal(on, row);
  const askedOnGitHub = proposal?.review === "changes_requested" ? proposal : null;
  const isUnfinished = hasUnfinishedWork(row);
  const goesOn =
    !input.startOver &&
    (row.review === "changes_requested" || askedOnGitHub !== null || needsAnswer(row) || isUnfinished);
  const home = goesOn && row.repositoryId === input.repositoryId ? await homeRunner(on, row) : null;
  const usable =
    home?.environment === input.environment && (!input.runnerId || input.runnerId === home.id) ? home : null;
  const chain = [...passed, row];
  const newest = chain.find((run) => run.sessionRef && run.runnerId === row.runnerId);
  const leavesSession = chain.some((run) => LEAVES_SESSION.includes(run.failureReason));
  const sessionRef = newest?.agentId === input.agentId && !leavesSession ? newest.sessionRef : null;
  // Others may have pushed to the branch since, and their commits are part of what was reviewed.
  const isProposed = askedOnGitHub?.executionId === row.id && row.repositoryId === input.repositoryId;
  const pushedSha = isProposed ? askedOnGitHub.headSha : null;
  const headSha = pushedSha ?? (row.filesChanged > 0 ? row.headSha : null);
  // A session alone is not worth waiting for a machine that nobody chose.
  const mayAsk = needsAnswer(row) && sessionRef && (input.runnerId || isRunnerOnline(usable?.lastSeenAt ?? null));
  const continueOn =
    usable && row.baseSha && (headSha || mayAsk)
      ? {
          runnerId: usable.id,
          // What people added to the base branch since can be the very answer.
          resume: { sessionRef, baseSha: headSha ? row.baseSha : null, headSha },
          resumeOnGitHub: pushedSha !== null,
        }
      : pushedSha && row.baseSha && !input.startOver
        ? {
            runnerId: null,
            resume: { sessionRef: null, baseSha: row.baseSha, headSha: pushedSha },
            resumeOnGitHub: true,
          }
        : null;
  const continues = Boolean(continueOn?.resume.headSha);
  return {
    // Also without its commits, the new run has to hear what was asked for, and not only that the last one broke down.
    run: await loadPreviousRun(on, goesOn ? row : last, continues, askedOnGitHub, goesOn ? passed : []),
    continueOn,
    isUnreviewed: continues && (isUnfinished || (needsAnswer(row) && (await addedToStart(on, row)))),
    pushedTo: continues ? proposal : null,
  };
}

/** Creates an execution and the job a runner will claim. */
export async function dispatchExecution(w: Write, input: DispatchInput): Promise<ExecutionRow> {
  const x = schema.executions;
  // Holding the issue makes two simultaneous dispatches for it take turns.
  const issue = await lockIssue(w, input.issueId);
  const { repository, agent } = await loadTargets(w.tx, issue, input);
  const kind = agent.kind as AgentKind;
  const runners = await loadRunners(w.tx, w.workspaceId);
  const requested = input.runnerId
    ? found(
        runners.find((r) => r.id === input.runnerId),
        "Runner",
      )
    : null;
  if (requested && requested.environment !== input.environment)
    throw badRequest(`${requested.name} is a ${requested.environment} runner`, { runnerId: "Another environment" });
  const baseBranch = input.baseBranch?.trim() || repository.defaultBranch;
  assertBranch(baseBranch);
  const followUp = await loadFollowUp(w.tx, issue, input);

  const others = await w.tx
    .select({ id: x.id, number: x.number, state: x.state })
    .from(x)
    .where(and(eq(x.workspaceId, w.workspaceId), eq(x.issueId, issue.id), eq(x.agentId, agent.id)));
  // The same request sent twice must not find itself in the way.
  if (others.some((other) => other.id === input.id)) throw alreadyCreated("This execution was already started");
  const active = others.find((other) => isActiveExecution(other.state as ExecutionState));
  if (active)
    throw conflict(
      `${agent.name} is already working on ${issue.identifier} in run ${active.number}. Cancel it or wait for it to finish.`,
    );

  // A push only ever adds to a branch, so the new commits arrive in the pull request that is already open.
  const sharedBranch = followUp?.pushedTo?.baseBranch === baseBranch ? followUp.pushedTo.headBranch : null;
  if (sharedBranch) {
    const onBranch = await w.tx
      .select({ number: x.number, state: x.state })
      .from(x)
      .where(and(eq(x.workspaceId, w.workspaceId), eq(x.repositoryId, repository.id), eq(x.headBranch, sharedBranch)));
    const busy = onBranch.find((other) => isActiveExecution(other.state as ExecutionState));
    if (busy)
      throw conflict(`Run ${busy.number} is already working on ${sharedBranch}. Cancel it or wait for it to finish.`);
  }

  const instructions = input.instructions ?? "";
  const reproduction = await loadReproduction(w.tx, issue);
  const prompt = composePrompt({
    issue,
    repository,
    baseBranch,
    agentInstructions: agent.instructions,
    instructions,
    permissions: input.permissions,
    limits: input.limits,
    reproduction,
    previous: followUp?.run ?? null,
  });

  const [workspace] = await w.tx
    .update(schema.workspaces)
    .set({ nextExecutionNumber: sql`${schema.workspaces.nextExecutionNumber} + 1` })
    .where(eq(schema.workspaces.id, w.workspaceId))
    .returning({ next: schema.workspaces.nextExecutionNumber });
  const number = found(workspace, "Workspace").next - 1;
  const pinnedId = followUp?.continueOn?.runnerId ?? requested?.id ?? null;
  const [row] = await w.tx
    .insert(x)
    .values({
      id: input.id ?? createId("execution"),
      workspaceId: w.workspaceId,
      number,
      issueId: issue.id,
      projectId: issue.projectId,
      repositoryId: repository.id,
      agentId: agent.id,
      requestedRunnerId: requested?.id ?? null,
      environment: input.environment,
      state: "queued",
      currentActivity: describeWait(runners, kind, input.environment, pinnedId),
      instructions,
      prompt,
      files: reproduction.files.passed.map(({ id, path, size }) => ({ id, path, size })),
      permissions: input.permissions,
      limits: input.limits,
      baseBranch,
      headBranch: sharedBranch ?? branchName(issue.identifier, issue.title, number),
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
      previousExecutionId: input.previousExecutionId ?? null,
      createdBy: w.caller.actor,
    })
    .onConflictDoNothing({ target: x.id })
    .returning();
  if (!row) throw alreadyCreated("This execution was already started");
  await enqueueRunnerJob(w, row, "execute", {
    runnerId: pinnedId,
    requiresAgent: kind,
    payload: followUp?.continueOn
      ? {
          resume: followUp.continueOn.resume,
          resumeOnGitHub: followUp.continueOn.resumeOnGitHub,
          isUnreviewed: followUp.isUnreviewed,
        }
      : input.startOver
        ? { startedOver: true }
        : {},
  });

  const [updated] = await w.tx
    .update(schema.issues)
    .set({ latestExecutionId: row.id, updatedAt: new Date() })
    .where(eq(schema.issues.id, issue.id))
    .returning();
  w.upsert("issues", toIssue(found(updated, "Issue")));
  w.upsert("executions", toExecution(row));
  await indexExecution(w, row, issue);
  await recordRunActivity(w, row, "execution.dispatched", { agentId: agent.id, agent: agent.name });
  await w.audit(
    "execution.dispatched",
    { type: "execution", id: row.id },
    {
      issue: issue.identifier,
      agent: agent.name,
      repository: repository.name,
      environment: input.environment,
      permissions: input.permissions,
      limits: input.limits,
    },
  );
  return row;
}

/** Agents whose own sandbox always cuts commands off from the network. For the others it depends on the machine. */
const NETWORK_ENFORCED: ReadonlySet<AgentKind> = new Set(["codex"]);

/** The brief an agent would get, and what the person dispatching should know first. */
export async function previewExecution(
  ctx: AppContext,
  workspaceId: string,
  input: BodyOf<"executions.preview">,
): Promise<{ prompt: string; warnings: string[] }> {
  const [row] = await ctx.db
    .select()
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, workspaceId), eq(schema.issues.id, input.issueId)));
  const issue = found(row, "Issue");
  const { repository, agent } = await loadTargets(ctx.db, issue, input);
  const { permissions } = input;
  const followUp = await loadFollowUp(ctx.db, issue, {
    ...input,
    environment: input.environment ?? "local",
    runnerId: input.runnerId ?? null,
  });
  const reproduction = await loadReproduction(ctx.db, issue);
  const prompt = composePrompt({
    issue,
    repository,
    baseBranch: input.baseBranch?.trim() || repository.defaultBranch,
    agentInstructions: agent.instructions,
    instructions: input.instructions ?? "",
    permissions,
    limits: input.limits ?? agent.limits,
    reproduction,
    previous: followUp?.run ?? null,
  });

  const kind = agent.kind as AgentKind;
  const runners = await loadRunners(ctx.db, workspaceId);
  const chosen = input.runnerId
    ? found(
        runners.find((runner) => runner.id === input.runnerId),
        "Runner",
      )
    : null;
  const usable = chosen ? [chosen] : runners.filter((r) => !input.environment || r.environment === input.environment);
  const online = usable.some((runner) => isRunnerOnline(runner.lastSeenAt) && hasAgent(runner, kind));
  const [github] = await ctx.db
    .select({
      status: schema.integrations.status,
      permissions: schema.integrations.permissions,
      updatedAt: schema.integrations.updatedAt,
    })
    .from(schema.integrations)
    .where(and(eq(schema.integrations.workspaceId, workspaceId), eq(schema.integrations.kind, "github")));
  const pushes = permissions.pushBranch && repository.provider === "github" && github?.status === "connected";
  const tokenCannotPush = pushes && cannotPush(github.permissions);
  const readOnly = pushes && !tokenCannotPush && (await canPushTo(ctx, repository, github)) === false;
  const fromCustomers = reproduction.files.passed.filter((file) => file.fromCustomer).length;
  const warnings = [
    !issue.description.trim() && "The issue has no description, so the agent only has its title and recorded evidence.",
    fromCustomers > 0 &&
      `${fromCustomers === 1 ? "A file that a customer sent goes" : `${fromCustomers} files that customers sent go`} to the agent, and with it to the model it uses.`,
    permissions.editFiles &&
      !repository.config.testCommand &&
      `No test command is configured for ${repository.name}, so HELIX cannot test the change.`,
    permissions.editFiles &&
      permissions.allowedPaths.length === 0 &&
      `The agent may change any file in ${repository.name}${repository.config.protectedPaths.length > 0 ? " except protected paths" : ""}.`,
    !online &&
      (chosen
        ? `${chosen.name} is not online with ${AGENT_KIND_LABEL[kind]}. The run will wait for it.`
        : `No ${input.environment ? `${input.environment} ` : ""}runner with ${AGENT_KIND_LABEL[kind]} is online. The run will wait until one connects.`),
    !permissions.network &&
      permissions.runCommands &&
      !NETWORK_ENFORCED.has(kind) &&
      `"No network" is advisory for ${AGENT_KIND_LABEL[kind]}: the agent is told, but HELIX may be unable to enforce it.`,
    permissions.pushBranch &&
      repository.provider === "github" &&
      github?.status !== "connected" &&
      "GitHub is not connected, so HELIX will not be able to push the branch.",
    tokenCannotPush &&
      "The connected GitHub token may not push branches, so HELIX will not be able to push this one. Connect a token that may under Integrations.",
    readOnly &&
      `GitHub says the connected account may not push to ${repository.name}, so HELIX will not be able to push the branch. Give the account write access there.`,
  ];
  return { prompt, warnings: warnings.filter((warning) => typeof warning === "string") };
}

/* ───────────── Outcomes ───────────── */

/** The run is over and its result can be reviewed, whether or not the checks passed. */
export async function readyExecution(w: Write, before: ExecutionRow): Promise<ExecutionRow> {
  const { evidence, filesChanged } = before;
  const proven = (await openChecksOf(w, before)).length === 0;
  const flags = new Set(before.flags as ExecutionFlag[]);
  flags.delete("claims_unverified");
  if (evidence.agent_report === "passed" && filesChanged > 0 && !proven) flags.add("claims_unverified");
  const execution = await moveExecution(w, before, "ready", {
    flags: [...flags],
    currentActivity: null,
    finishedAt: before.finishedAt ?? new Date(),
  });
  const { issue, agent } = await loadSubject(w, execution);
  await appendEvent(w, execution.id, { kind: "state", level: "success", title: "Ready for review" });
  await indexExecution(w, execution, issue);
  await indexRunLog(w, execution.id);
  await recordRunActivity(w, execution, "execution.ready", { filesChanged });
  await runEvent(w, "execution.ready", execution, issue);
  const status = (level: "automated_tests" | "independent") =>
    `${EVIDENCE_LABEL[level]}: ${evidence[level] ?? "not run"}`;
  await w.notify(watchers(execution, issue), {
    kind: "execution_ready",
    title: `${issue.identifier} is ready for review`,
    body:
      filesChanged > 0
        ? `${agent.name} changed ${filesChanged} ${filesChanged === 1 ? "file" : "files"}. ${status("automated_tests")}. ${status("independent")}.`
        : `${agent.name} finished investigating and changed nothing.`,
    subject: { type: "execution", id: execution.id },
  });
  return execution;
}

export async function failExecution(
  w: Write,
  before: ExecutionRow,
  reason: FailureReason,
  detail: string | null,
): Promise<ExecutionRow> {
  await abandonEvidence(w, before, "The run ended before this check finished.");
  const failureDetail = detail ? storable(redactSecrets(detail)).slice(0, 5000) : null;
  const execution = await moveExecution(w, before, "failed", {
    failureReason: reason,
    failureDetail,
    currentActivity: null,
    finishedAt: new Date(),
  });
  const { issue, agent } = await loadSubject(w, execution);
  const why = FAILURE_REASON_LABEL[reason];
  const asks = needsAnswer(execution);
  await appendEvent(w, execution.id, {
    kind: "state",
    level: asks ? "warn" : "error",
    title: why,
    detail: failureDetail,
  });
  await indexExecution(w, execution, issue);
  await indexRunLog(w, execution.id);
  await recordRunActivity(w, execution, "execution.failed", { reason });
  await runEvent(w, "execution.failed", execution, issue);
  await w.notify(watchers(execution, issue), {
    kind: "execution_failed",
    title: asks
      ? `${agent.name} needs an answer about ${issue.identifier}`
      : `${agent.name} did not finish ${issue.identifier}`,
    body: asks && failureDetail ? excerpt(failureDetail, 500) : `${why}.`,
    subject: { type: "execution", id: execution.id },
  });
  return execution;
}

export async function cancelExecution(w: Write, before: ExecutionRow): Promise<ExecutionRow> {
  await abandonEvidence(w, before, "The run was canceled before this check finished.");
  const execution = await moveExecution(w, before, "canceled", { currentActivity: null, finishedAt: new Date() });
  await appendEvent(w, execution.id, { kind: "state", level: "info", title: "Canceled" });
  await indexRunLog(w, execution.id);
  await recordRunActivity(w, execution, "execution.canceled");
  return execution;
}

/** Without `why`, a person asked for it and knows. */
export async function pauseExecution(
  w: Write,
  before: ExecutionRow,
  why: { runner: string; reason: string } | null = null,
): Promise<ExecutionRow> {
  await abandonEvidence(w, before, "The run was paused before this check finished.");
  const execution = await moveExecution(w, before, "paused", { currentActivity: why?.reason.slice(0, 300) ?? null });
  await appendEvent(w, execution.id, {
    kind: "state",
    level: why ? "warn" : "info",
    title: "Paused",
    detail: why?.reason ?? null,
  });
  if (why && execution.createdBy.type === "user") {
    const { issue } = await loadSubject(w, execution);
    await w.notify([execution.createdBy.id], {
      kind: "status",
      title: `${issue.identifier} is paused, because ${why.runner} was stopped`,
      body: why.reason,
      subject: { type: "execution", id: execution.id },
    });
  }
  return execution;
}

/** Hands a paused run out again, from where it stopped. */
async function resumeExecution(w: Write, execution: ExecutionRow): Promise<ExecutionRow> {
  const { agent } = await loadSubject(w, execution);
  const last = await latestJob(w.tx, execution, "execute");
  // The unfinished work is in one runner's clone. Any runner can start over if that one was removed. A run that never
  // began goes back to the runner it waited for, which has the work to go on from or was chosen by a person.
  const runnerId = execution.runnerId ?? last?.runnerId ?? execution.requestedRunnerId;
  const pinnedId = (await homeRunner(w.tx, { workspaceId: w.workspaceId, runnerId }))?.id ?? null;
  const start = last?.payload.resume as ResumePoint | undefined;
  // Its brief says that those commits are there, and no other runner has them.
  if (!pinnedId && start?.headSha && !last?.payload.resumeOnGitHub)
    throw conflict(
      `Run ${execution.number} cannot go on. It builds on commits that were only on a runner that was removed. Cancel it, then run it again to start from ${execution.baseBranch}.`,
    );
  const runners = await loadRunners(w.tx, w.workspaceId);
  const resumed = await moveExecution(w, execution, "queued", {
    currentActivity: describeWait(runners, agent.kind as AgentKind, execution.environment, pinnedId),
  });
  await enqueueRunnerJob(w, resumed, "execute", {
    runnerId: pinnedId,
    requiresAgent: agent.kind,
    payload: {
      ...((pinnedId || last?.payload.resumeOnGitHub) && last?.payload.resume
        ? {
            resume: last.payload.resume,
            resumeOnGitHub: last.payload.resumeOnGitHub,
            isUnreviewed: last.payload.isUnreviewed,
          }
        : {}),
      ...(last?.payload.startedOver ? { startedOver: true } : {}),
      ...(last ? { spent: spentAfter(last, execution) } : {}),
    },
  });
  await recordRunActivity(w, resumed, "execution.resumed");
  return resumed;
}

/** Only for a run that this runner paused by being stopped, and that nobody resumed or ended since. */
export async function resumeAfterRestart(w: Write, id: string, runner: RunnerRow): Promise<void> {
  const execution = await lockExecution(w, id);
  if (execution.state !== "paused") return;
  const last = await latestJob(w.tx, execution, "execute");
  if (last?.payload.stoppedWith !== runner.id) return;
  await resumeExecution(w, execution);
  await appendEvent(w, id, { kind: "state", level: "info", title: `Going on, because ${runner.name} is back` });
}

/** Someone does not want to wait for the checks. The proposal is finished, so it stays and can be reviewed without them. */
export async function stopChecks(w: Write, before: ExecutionRow): Promise<ExecutionRow> {
  const execution = await abandonEvidence(w, before, "This check was stopped before it finished.");
  await appendEvent(w, execution.id, { kind: "state", level: "info", title: "Checks stopped" });
  return readyExecution(w, execution);
}

/* ───────────── Control ───────────── */

export async function controlExecution(
  w: Write,
  id: string,
  action: "pause" | "resume" | "cancel",
): Promise<ExecutionRow> {
  const execution = await lockExecution(w, id);
  const [job] = await openJobs(w, id);
  const state = stateOf(execution);
  const allowed =
    action === "pause"
      ? ["queued", "preparing", "running"].includes(state)
      : action === "resume"
        ? state === "paused"
        : isActiveExecution(state);
  if (!allowed) throw wrongState(execution, action === "cancel" ? "be canceled" : `${action}`);
  await w.audit(`execution.${action}`, { type: "execution", id }, { state });

  if (action === "resume") return resumeExecution(w, execution);

  if (job?.state === "claimed") {
    if (job.control === "cancel" && action === "pause") throw conflict("This execution is already being canceled.");
    await w.tx.update(schema.runnerJobs).set({ control: action }).where(eq(schema.runnerJobs.id, job.id));
    return updateExecution(w, id, {
      currentActivity:
        action === "pause"
          ? "Waiting for the runner to pause"
          : state === "verifying"
            ? "Waiting for the runner to stop the checks"
            : "Waiting for the runner to stop",
    });
  }
  if (job) await withdrawJob(w, job.id);
  if (state === "verifying") return stopChecks(w, execution);
  return action === "pause" ? pauseExecution(w, execution) : cancelExecution(w, execution);
}

/** Starts another clean-checkout run of the checks on the commit under review. */
export async function reverifyExecution(w: Write, id: string): Promise<ExecutionRow> {
  const execution = await lockExecution(w, id);
  if (execution.state !== "ready") throw wrongState(execution, "be verified again");
  if (!execution.headSha || execution.filesChanged === 0) throw conflict("This run changed nothing to verify.");
  await w.audit("execution.reverify", { type: "execution", id }, { headSha: execution.headSha });
  return enqueueVerification(w, execution);
}

/** The commits exist only in the clone of the runner that made them, so only that runner can check them out. */
export async function enqueueVerification(w: Write, execution: ExecutionRow): Promise<ExecutionRow> {
  const runner = await homeRunner(w.tx, execution);
  if (!runner) throw conflict("The runner that holds these commits was removed, so they cannot be verified.");
  const patch = { currentActivity: `Waiting for ${runner.name} to run the checks in a clean checkout` };
  const verifying =
    execution.state === "verifying"
      ? await updateExecution(w, execution.id, patch)
      : await moveExecution(w, execution, "verifying", patch);
  await enqueueRunnerJob(w, verifying, "verify", { runnerId: runner.id });
  const recorded = await recordEvidence(w, verifying, {
    level: "independent",
    status: "pending",
    source: "runner",
    actor: { type: "integration", id: runner.id, name: runner.name },
    headSha: verifying.headSha,
    summary: "Waiting to run the checks in a clean checkout.",
  });
  return recorded.execution;
}

/* ───────────── Review ───────────── */

const REVIEW_WORDS = { approved: "Approved", rejected: "Rejected", changes_requested: "Changes requested" } as const;

/** What HELIX's own checks say, in words, or null when they leave nothing open about the current commit. */
async function failingChecks(w: Write, execution: ExecutionRow): Promise<string | null> {
  if ((await openChecksOf(w, execution)).length === 0) return null;
  const levels = (["automated_tests", "independent"] as const).map((level) => {
    const status = EVIDENCE_STATUSES.find((known) => known === execution.evidence[level]) as EvidenceStatus | undefined;
    return { level, status };
  });
  return levels.map(({ level, status }) => `${EVIDENCE_LABEL[level].toLowerCase()} ${status ?? "not run"}`).join(", ");
}

export async function reviewExecution(
  w: Write,
  id: string,
  input: Required<BodyOf<"executions.review">>,
): Promise<{ execution: ExecutionRow; followUpId: string | null }> {
  const { decision, headSha, overrideFailingChecks, redispatch } = input;
  const reviewer = w.caller.userId;
  if (!reviewer || w.caller.executionId)
    throw forbidden("Only a signed-in person can review an execution. A token cannot approve code.");
  const before = await lockExecution(w, id);
  if (before.state !== "ready") throw wrongState(before, "be reviewed");
  if (before.headSha !== headSha)
    throw stale("This proposal has changed since you opened it. Look at the current version and decide again.");

  const failing = before.filesChanged > 0 ? await failingChecks(w, before) : null;
  const overridden = decision === "approved" && failing !== null;
  if (overridden && !overrideFailingChecks && (await workspaceSettings(w)).requirePassingChecks)
    throw conflict(`HELIX's checks have not passed: ${failing}. Confirm the override to approve anyway.`);

  const note = input.note.trim();
  const who = w.caller.actor.name;
  const summary = [
    `${REVIEW_WORDS[decision]} by ${who}${overridden ? ` although HELIX's checks had not passed (${failing})` : ""}${note ? ":" : "."}`,
    note,
  ]
    .filter(Boolean)
    .join(" ");
  const recorded = await recordEvidence(w, before, {
    level: "human_approval",
    status: decision === "approved" ? "passed" : "failed",
    source: "user",
    actor: w.caller.actor,
    headSha,
    summary,
  });
  const execution = await moveExecution(w, recorded.execution, "completed", {
    review: decision,
    reviewedBy: reviewer,
    reviewedAt: new Date(),
  });
  await appendEvent(w, id, {
    kind: "review",
    level: decision === "approved" ? "success" : "warn",
    title: `${REVIEW_WORDS[decision]} by ${who}`,
    detail: note || null,
    data: { decision, headSha },
  });
  const { issue } = await loadSubject(w, execution);
  await recordRunActivity(w, execution, "execution.reviewed", {
    decision,
    note: storable(note.slice(0, 1000)),
    headSha,
  });
  await w.audit(
    "execution.reviewed",
    { type: "execution", id },
    { decision, headSha, overrodeFailingChecks: overridden, checks: failing },
  );
  await runEvent(w, "execution.reviewed", execution, issue, { decision, headSha });
  await w.notify(watchers(execution, issue), {
    kind: "status",
    title: `${issue.identifier}: ${REVIEW_WORDS[decision].toLowerCase()} by ${who}`,
    body: storable(note.slice(0, 300)),
    subject: { type: "execution", id },
  });

  if (decision === "approved" && execution.permissions.pushBranch && execution.filesChanged > 0) {
    const pushing = await enqueuePush(w, execution);
    if (pushing) return { execution: pushing, followUpId: null };
    await recordRunActivity(w, execution, "execution.push_failed", {
      detail: "The runner that holds the commits was removed, so the branch cannot be pushed.",
    });
  }
  if (decision !== "changes_requested" || !redispatch) return { execution, followUpId: null };
  const followUp = await dispatchExecution(w, {
    issueId: execution.issueId,
    repositoryId: execution.repositoryId,
    agentId: execution.agentId,
    environment: execution.environment,
    runnerId: execution.requestedRunnerId,
    instructions: execution.instructions,
    baseBranch: execution.baseBranch,
    permissions: execution.permissions,
    limits: execution.limits,
    previousExecutionId: execution.id,
  });
  return { execution, followUpId: followUp.id };
}

export async function latestJob(
  db: Database,
  execution: ExecutionRow,
  kind: RunnerJobRow["kind"],
): Promise<RunnerJobRow | null> {
  const [job] = await db
    .select()
    .from(schema.runnerJobs)
    .where(
      and(
        eq(schema.runnerJobs.workspaceId, execution.workspaceId),
        eq(schema.runnerJobs.executionId, execution.id),
        eq(schema.runnerJobs.kind, kind),
      ),
    )
    .orderBy(desc(schema.runnerJobs.createdAt), desc(schema.runnerJobs.id))
    .limit(1);
  return job ?? null;
}
