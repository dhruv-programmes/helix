import type { AutomationCondition, SyncEntity } from "@helix/contracts";
import { isActiveExecution, needsAnswer } from "@helix/contracts";
import type { Definition } from "./sentence.ts";
import { TRIGGERS, type Trigger } from "./vocabulary.ts";

/*
 * What a rule would have done lately, worked out from the records in memory. It has to agree with the engine in
 * apps/api/src/services/automation-engine.ts, so conditionHolds is the same function as there.
 */
function valueAt(source: unknown, path: string): unknown {
  let value = source;
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
const toNumber = (value: unknown) =>
  typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
const same = (a: unknown, b: unknown) =>
  a === null || b === null ? a === b : typeof a !== "object" && String(a) === String(b);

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

export interface Records {
  issues: readonly SyncEntity<"issues">[];
  issue: (id: string) => SyncEntity<"issues"> | undefined;
  feedback: readonly SyncEntity<"feedback">[];
  customers: readonly SyncEntity<"customers">[];
  errorGroups: readonly SyncEntity<"errorGroups">[];
  executions: readonly SyncEntity<"executions">[];
  pullRequests: readonly SyncEntity<"pullRequests">[];
}
export type SubjectType = "issue" | "feedback" | "error_group" | "execution" | "pull_request";
interface Event {
  id: string;
  at: string;
  projectId: string;
  facts: Record<string, unknown>;
}
export const PREVIEW_DAYS = 30;

/** Past events of a trigger. Null for triggers that leave no record to look back on: nothing stores old statuses. */
function eventsOf(trigger: Trigger, records: Records): { type: SubjectType; events: Event[] } | null {
  const issueOf = (id: string | null) => {
    const issue = id ? records.issue(id) : undefined;
    return issue ? { issue } : {};
  };
  switch (trigger) {
    case "issue.created":
      return {
        type: "issue",
        events: records.issues.map((issue) => ({
          id: issue.id,
          at: issue.createdAt,
          projectId: issue.projectId,
          facts: { issue },
        })),
      };
    case "feedback.created": {
      const customers = new Map(records.customers.map((customer) => [customer.id, customer]));
      return {
        type: "feedback",
        events: records.feedback.map((feedback) => ({
          id: feedback.id,
          at: feedback.createdAt,
          projectId: feedback.projectId,
          facts: { feedback, customer: customers.get(feedback.customerId ?? "") ?? null },
        })),
      };
    }
    case "error_group.created":
      return {
        type: "error_group",
        events: records.errorGroups.map((errorGroup) => ({
          id: errorGroup.id,
          at: errorGroup.firstSeenAt,
          projectId: errorGroup.projectId,
          facts: { errorGroup },
        })),
      };
    case "execution.ready":
    case "execution.failed":
    case "execution.approved":
      return {
        type: "execution",
        events: records.executions
          .filter((execution) =>
            trigger === "execution.failed"
              ? execution.state === "failed" && !needsAnswer(execution)
              : trigger === "execution.approved"
                ? execution.review === "approved"
                : execution.state === "ready" || (execution.review !== null && !isActiveExecution(execution.state)),
          )
          .map((execution) => ({
            id: execution.id,
            at: (trigger === "execution.approved" ? execution.reviewedAt : execution.finishedAt) ?? execution.updatedAt,
            projectId: execution.projectId,
            facts: { execution, ...issueOf(execution.issueId) },
          })),
      };
    case "pull_request.merged":
      return {
        type: "pull_request",
        events: records.pullRequests.flatMap((pullRequest) =>
          pullRequest.mergedAt
            ? [
                {
                  id: pullRequest.id,
                  at: pullRequest.mergedAt,
                  projectId: pullRequest.projectId,
                  facts: { pullRequest, issue: null, ...issueOf(pullRequest.issueId) },
                },
              ]
            : [],
        ),
      };
    default:
      return null;
  }
}

export interface Preview {
  type: SubjectType;
  /** Events of this trigger, in the rule's project, in the last PREVIEW_DAYS. */
  total: number;
  /** Those that meet the conditions, newest first. */
  ids: string[];
}
/** The conditions are checked against how the records look now, which can differ from the moment it happened. */
export function previewOf(rule: Definition, records: Records, now: number): Preview | null {
  const found = eventsOf(rule.trigger, records);
  if (!found) return null;
  const since = new Date(now - PREVIEW_DAYS * 24 * 3600_000).toISOString();
  const recent = found.events.filter(
    (event) => event.at >= since && (!rule.projectId || event.projectId === rule.projectId),
  );
  const matching = recent
    .filter((event) => rule.conditions.every((condition) => conditionHolds(condition, event.facts)))
    .sort((a, b) => b.at.localeCompare(a.at));
  return { type: found.type, total: recent.length, ids: matching.map((event) => event.id) };
}
export const pluralOf = (trigger: Trigger) => TRIGGERS[trigger].plural;
