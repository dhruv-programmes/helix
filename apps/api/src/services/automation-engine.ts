import {
  ACTIVE_EXECUTION_STATES,
  type Actor,
  AUTOMATION_TRIGGERS,
  type Automation,
  type AutomationAction,
  type AutomationCondition,
  can,
  ID_PREFIX,
  type IdKind,
  ISSUE_STATUS_LABEL,
  type IssuePatch,
  needsAnswer,
  PRIORITY_LABEL,
  type Role,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { type AppContext, type Caller, MAX_AUTOMATION_DEPTH, systemCaller } from "../kernel/context.ts";
import { sha256 } from "../kernel/crypto.ts";
import { badRequest, forbidden, found, HelixError } from "../kernel/errors.ts";
import type { Job } from "../kernel/jobs.ts";
import {
  toAutomation,
  toCustomer,
  toErrorGroup,
  toExecution,
  toFeedback,
  toIssue,
  toPullRequest,
} from "../kernel/serialize.ts";
import { type DomainEvent, type Write, write } from "../kernel/write.ts";
import { createComment } from "./comments.ts";
import { dispatchExecution } from "./executions.ts";
import { convertFeedback } from "./feedback.ts";
import { convertErrorGroup } from "./fingerprint.ts";
import { lockIssue, updateIssue } from "./issues.ts";

const s = schema;
type Rule = typeof s.automations.$inferSelect;
type IssueRow = typeof s.issues.$inferSelect;

/** A domain event as its job delivers it. `id` is the job's, so it is the same however often the job is retried. */
export interface RecordedEvent extends DomainEvent {
  id: string;
  workspaceId: string;
  actor: Actor;
  automationDepth: number;
}

export function readEvent(job: Job): RecordedEvent {
  if (!job.workspaceId) throw new Error("A domain event needs a workspace");
  return { ...(job.payload as unknown as RecordedEvent), id: job.id, workspaceId: job.workspaceId };
}

/**
 * The same event and target always give the same id, so a retried job finds what it already did instead of doing it
 * twice. The time part is the job's, so these ids sort like any other.
 */
export function derivedId(kind: IdKind, jobId: string, target: string): string {
  return `${ID_PREFIX[kind]}_${jobId.slice(4, 13)}${sha256(`${jobId}:${target}`).slice(0, 13)}`;
}

/* ───────────── Conditions ───────────── */

function valueAt(source: unknown, path: string): unknown {
  let value = source;
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Numbers arrive as text from some forms. Anything that is not a number compares as NaN, which never matches. */
const toNumber = (value: unknown) =>
  typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
const same = (a: unknown, b: unknown) =>
  a === null || b === null ? a === b : typeof a !== "object" && String(a) === String(b);

/**
 * Whether one condition holds. A list field such as `issue.labelIds` is compared item by item. A field that is not
 * there never matches, except for "exists: false"; one that is known to be empty (null) can still be compared.
 */
export function conditionHolds({ field, op, value }: AutomationCondition, facts: Record<string, unknown>): boolean {
  const actual = valueAt(facts, field);
  if (op === "exists") return (actual !== undefined && actual !== null) === (value !== false);
  if (actual === undefined) return false;
  const items = Array.isArray(actual) ? actual : [actual];
  switch (op) {
    case "is":
      return items.some((item) => same(item, value));
    case "is_not":
      return !items.some((item) => same(item, value));
    case "in":
      return Array.isArray(value) && items.some((item) => value.some((option) => same(item, option)));
    case "contains":
      if (Array.isArray(actual)) return items.some((item) => same(item, value));
      return typeof actual === "string" && actual.toLowerCase().includes(String(value ?? "\0").toLowerCase());
    case "gt":
      return toNumber(actual) > toNumber(value);
    case "lt":
      return toNumber(actual) < toNumber(value);
  }
}

/**
 * Which rules an event starts. A review is one event for webhooks, but rules care only about approvals. A run that ended
 * with a question waits for a person: a rule that tries again would pay for the same question.
 */
function triggerOf({ name, payload }: RecordedEvent): Automation["trigger"] | null {
  if (name === "execution.reviewed") {
    const decision = payload.decision ?? (payload.execution as { review?: unknown } | undefined)?.review;
    return decision === "approved" ? "execution.approved" : null;
  }
  const run = payload.execution as Parameters<typeof needsAnswer>[0] | undefined;
  if (name === "execution.failed" && run && needsAnswer(run)) return null;
  return AUTOMATION_TRIGGERS.find((trigger) => trigger === name) ?? null;
}

/** The event's own payload, completed with what it is about, so a rule can ask for `customer.plan` on any feedback. */
async function factsOf(ctx: AppContext, { subject, workspaceId, payload }: RecordedEvent) {
  const facts: Record<string, unknown> = {};
  const about = <T extends typeof s.feedback | typeof s.errorGroups | typeof s.executions | typeof s.pullRequests>(
    table: T,
  ) => and(eq(table.workspaceId, workspaceId), eq(table.id, subject.id));
  let issueId: string | null | undefined = subject.type === "issue" ? subject.id : null;
  if (subject.type === "feedback") {
    const [row] = await ctx.db
      .select({ feedback: s.feedback, customer: s.customers })
      .from(s.feedback)
      .leftJoin(
        s.customers,
        and(eq(s.customers.workspaceId, s.feedback.workspaceId), eq(s.customers.id, s.feedback.customerId)),
      )
      .where(about(s.feedback));
    if (row) facts.feedback = toFeedback(row.feedback);
    if (row?.customer) facts.customer = toCustomer(row.customer);
    issueId = row?.feedback.issueId;
  } else if (subject.type === "error_group") {
    const [row] = await ctx.db.select().from(s.errorGroups).where(about(s.errorGroups));
    if (row) facts.errorGroup = toErrorGroup(row);
    issueId = row?.issueId;
  } else if (subject.type === "execution") {
    const [row] = await ctx.db.select().from(s.executions).where(about(s.executions));
    if (row) facts.execution = toExecution(row);
    issueId = row?.issueId;
  } else if (subject.type === "pull_request") {
    const [row] = await ctx.db.select().from(s.pullRequests).where(about(s.pullRequests));
    if (row) facts.pullRequest = toPullRequest(row);
    issueId = row?.issueId;
  }
  if (issueId) {
    const [row] = await ctx.db
      .select()
      .from(s.issues)
      .where(and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, issueId)));
    if (row) facts.issue = toIssue(row);
  }
  // The payload wins: it says how things were when the event happened.
  return { ...facts, ...payload };
}

/* ───────────── Actions ───────────── */

/** The issue the event is about, locked, or null when there is none (yet). */
async function subjectIssue(w: Write, { subject }: RecordedEvent): Promise<IssueRow | null> {
  if (subject.type === "issue") return lockIssue(w, subject.id);
  const table = {
    feedback: s.feedback,
    error_group: s.errorGroups,
    execution: s.executions,
    pull_request: s.pullRequests,
  }[subject.type as "feedback"];
  if (!table) return null;
  const [row] = await w.tx
    .select({ issueId: table.issueId })
    .from(table)
    .where(and(eq(table.workspaceId, w.workspaceId), eq(table.id, subject.id)));
  return row?.issueId ? lockIssue(w, row.issueId) : null;
}

async function convert(w: Write, event: RecordedEvent, projectId: string | null): Promise<IssueRow> {
  const { type, id } = event.subject;
  let issue: IssueRow;
  if (type === "feedback") issue = await convertFeedback(w, id);
  else if (type === "error_group") issue = await convertErrorGroup(w, id);
  else throw badRequest("Only feedback and errors can be turned into an issue");
  return projectId && projectId !== issue.projectId ? updateIssue(w, issue.id, { projectId }) : issue;
}

/** Whoever last saved the rule answers for the agents it starts, so it stops when they may no longer start any. */
async function assertAuthorMayDispatch(w: Write, rule: Rule): Promise<void> {
  const [author] = await w.tx
    .select({ role: s.memberships.role })
    .from(s.memberships)
    .where(
      and(
        eq(s.memberships.workspaceId, w.workspaceId),
        eq(s.memberships.userId, rule.createdBy ?? ""),
        eq(s.memberships.active, true),
      ),
    );
  if (!can(author?.role as Role | undefined, "executions.dispatch"))
    throw forbidden(
      "The person who last saved this rule can no longer start agents. Someone who can should open the rule and save it again.",
    );
}

type DispatchAction = Extract<AutomationAction, { type: "dispatch_agent" }>;

/** Starts the agent, or returns why it did not. */
async function dispatch(
  w: Write,
  event: RecordedEvent,
  rule: Rule,
  issue: IssueRow,
  action: DispatchAction,
): Promise<{ done: string } | { skipped: string }> {
  await assertAuthorMayDispatch(w, rule);
  const [row] = await w.tx
    .select()
    .from(s.agents)
    .where(and(eq(s.agents.workspaceId, w.workspaceId), eq(s.agents.id, action.agentId)));
  const agent = found(row, "The agent this rule starts");
  if (!agent.enabled) return { skipped: `Did not start ${agent.name}: it is turned off` };

  const repositories = await w.tx
    .select({ id: s.repositories.id })
    .from(s.repositories)
    .where(and(eq(s.repositories.workspaceId, w.workspaceId), eq(s.repositories.projectId, issue.projectId)));
  const [repository, second] = repositories;
  if (!repository) return { skipped: `Did not start ${agent.name}: the project has no repository` };
  if (second)
    return {
      skipped: `Did not start ${agent.name}: the project has several repositories, so the choice needs a person`,
    };

  const x = s.executions;
  const runs = await w.tx
    .select({ state: x.state, createdBy: x.createdBy })
    .from(x)
    .where(and(eq(x.workspaceId, w.workspaceId), eq(x.issueId, issue.id)));
  if (runs.some((run) => (ACTIVE_EXECUTION_STATES as readonly string[]).includes(run.state)))
    return { skipped: `Did not start ${agent.name}: an agent is already working on ${issue.identifier}` };
  // A run reports back as itself, not as this rule, so the depth limit cannot see "failed, so run it again" loops.
  if (runs.filter((run) => run.createdBy.id === rule.id).length >= MAX_AUTOMATION_DEPTH)
    return {
      skipped: `Did not start ${agent.name}: this rule already started ${MAX_AUTOMATION_DEPTH} runs on ${issue.identifier}`,
    };

  const execution = await dispatchExecution(w, {
    issueId: issue.id,
    repositoryId: repository.id,
    agentId: agent.id,
    environment: action.environment,
    permissions: agent.permissions,
    limits: agent.limits,
    previousExecutionId: event.subject.type === "execution" ? event.subject.id : null,
  });
  return { done: `Started ${agent.name} as run ${execution.number}` };
}

/** Applies every action of a rule. Whatever it throws undoes all of them. */
async function applyActions(w: Write, event: RecordedEvent, rule: Rule): Promise<{ applied: boolean; detail: string }> {
  const done: string[] = [];
  const skipped: string[] = [];
  let issue = await subjectIssue(w, event);
  const change = async (patch: IssuePatch, changes: boolean, what: string) => {
    if (!issue) skipped.push(`${what}: there is no issue to change`);
    else if (!changes) skipped.push(`${what}: it already was`);
    else {
      issue = await updateIssue(w, issue.id, patch);
      done.push(what);
    }
  };
  // Creating the issue comes first, wherever it stands in the rule, because the other actions are about that issue.
  const creating = rule.actions.filter((action) => action.type === "create_issue");
  for (const action of [...creating, ...rule.actions.filter((action) => action.type !== "create_issue")]) {
    switch (action.type) {
      case "create_issue":
        if (issue) skipped.push(`Already linked to ${issue.identifier}`);
        else {
          issue = await convert(w, event, action.projectId);
          done.push(`Created ${issue.identifier}`);
        }
        break;
      case "set_status":
        await change(
          { status: action.status },
          issue?.status !== action.status,
          `Status set to ${ISSUE_STATUS_LABEL[action.status]}`,
        );
        break;
      case "set_priority":
        await change(
          { priority: action.priority },
          issue?.priority !== action.priority,
          `Priority set to ${PRIORITY_LABEL[action.priority]}`,
        );
        break;
      case "assign":
        await change(
          { assigneeId: action.userId },
          issue?.assigneeId !== action.userId,
          action.userId ? "Assigned" : "Unassigned",
        );
        break;
      case "add_label": {
        const labelIds: string[] = issue?.labelIds ?? [];
        await change({ labelIds: [...labelIds, action.labelId] }, !labelIds.includes(action.labelId), "Label added");
        break;
      }
      case "add_comment":
        if (!issue) skipped.push("Comment: there is no issue to comment on");
        else {
          await createComment(w, { subjectType: "issue", subjectId: issue.id, body: action.body });
          done.push("Commented");
        }
        break;
      case "dispatch_agent": {
        if (!issue) {
          skipped.push("Did not start an agent: there is no issue to work on");
          break;
        }
        const result = await dispatch(w, event, rule, issue, action);
        if ("done" in result) done.push(result.done);
        else skipped.push(result.skipped);
        break;
      }
      case "notify":
        await w.notify(action.userIds, {
          kind: "system",
          title: rule.name,
          body: action.message,
          subject: issue ? { type: "issue", id: issue.id } : event.subject,
        });
        done.push(`Notified ${action.userIds.length === 1 ? "1 person" : `${action.userIds.length} people`}`);
        break;
    }
  }
  return { applied: done.length > 0, detail: `${[...done, ...skipped].join(". ")}.` };
}

/* ───────────── Running rules ───────────── */

async function runRule(ctx: AppContext, event: RecordedEvent, rule: Rule, isLastTry: boolean): Promise<void> {
  const runId = derivedId("automationRun", event.id, rule.id);
  const caller: Caller = {
    ...systemCaller(rule.workspaceId, { type: "automation", id: rule.id, name: rule.name }),
    automationDepth: event.automationDepth + 1,
  };
  type Outcome = { status: "succeeded" | "skipped" | "failed"; detail: string };
  /** Holding the rule's row makes a second worker with the same event wait, and then find the finished run. */
  const attempt = (work: (w: Write, current: Rule) => Promise<Outcome>) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(s.automations.workspaceId, w.workspaceId), eq(s.automations.id, rule.id));
      const [current] = await w.tx.select().from(s.automations).where(where).for("update");
      const [finished] = await w.tx
        .select({ id: s.automationRuns.id })
        .from(s.automationRuns)
        .where(eq(s.automationRuns.id, runId));
      // Deleted or turned off a moment ago, or already done.
      if (!current?.enabled || finished) return;
      const { status, detail } = await work(w, current);
      await w.tx.insert(s.automationRuns).values({
        id: runId,
        workspaceId: w.workspaceId,
        automationId: rule.id,
        status,
        subjectType: event.subject.type,
        subjectId: event.subject.id,
        detail,
      });
      if (status === "skipped") return;
      const [counted] = await w.tx
        .update(s.automations)
        .set({ runCount: sql`${s.automations.runCount} + 1`, lastRunAt: new Date() })
        .where(where)
        .returning();
      if (counted) w.upsert("automations", toAutomation(counted));
    });

  if (event.automationDepth >= MAX_AUTOMATION_DEPTH) {
    const detail = `Stopped here: ${MAX_AUTOMATION_DEPTH} rules in a row set each other off. Check for rules that undo each other.`;
    return attempt(async () => ({ status: "skipped", detail }));
  }
  try {
    await attempt(async (w, current) => {
      const { applied, detail } = await applyActions(w, event, current);
      return { status: applied ? "succeeded" : "skipped", detail };
    });
  } catch (error) {
    if (!(error instanceof HelixError)) {
      ctx.log.error({ err: error, automation: rule.id }, "automation rule failed");
      // A database that was busy for a moment must not cost someone their rule. The job tries again.
      if (!isLastTry) throw error;
    }
    const detail =
      error instanceof HelixError
        ? `Nothing was changed. ${error.message}`
        : "Nothing was changed, because HELIX hit an internal error. The details are in the server log.";
    await attempt(async () => ({ status: "failed", detail }));
  }
}

/**
 * Runs every rule an event starts, one after the other. A rule that fails is recorded and does not stop the rest. When
 * the fault was HELIX's own, this throws at the end, unless it is the last try. Rules that ran do not run again.
 */
export async function runAutomations(ctx: AppContext, event: RecordedEvent, isLastTry = true): Promise<void> {
  const trigger = triggerOf(event);
  if (!trigger) return;
  const rules = await ctx.db
    .select()
    .from(s.automations)
    .where(
      and(
        eq(s.automations.workspaceId, event.workspaceId),
        eq(s.automations.trigger, trigger),
        eq(s.automations.enabled, true),
        or(isNull(s.automations.projectId), eq(s.automations.projectId, event.projectId ?? "")),
      ),
    )
    .orderBy(asc(s.automations.createdAt), asc(s.automations.id));
  if (rules.length === 0) return;
  const facts = await factsOf(ctx, event);
  const errors: unknown[] = [];
  for (const rule of rules)
    if (rule.conditions.every((condition) => conditionHolds(condition, facts)))
      await runRule(ctx, event, rule, isLastTry).catch((error) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}
