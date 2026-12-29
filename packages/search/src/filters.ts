import type { Actor, Customer, Execution, Feedback, Issue, PullRequest } from "@helix/contracts";
import { endOfDueDay, toPeriod, withinAny } from "./dates.ts";
import { FILTER_FIELDS, type FilterField, type FilterType, findField, foldValue, matchValues } from "./fields.ts";
import type { FilterOp, ParsedQuery, QueryFilter } from "./grammar.ts";
import { normalize } from "./text.ts";

export interface FilterContext {
  /** The signed-in user's id. */
  me: string | null;
  now: number;
  /** Turns what someone typed into ids. Several matches are fine, none means the filter finds nothing. */
  resolve: {
    user(name: string): string[];
    project(nameOrKey: string): string[];
    label(name: string): string[];
    customer(name: string): string[];
    agent(name: string): string[];
  };
  hasExecution?(issueId: string): boolean;
  /** State of the latest execution of an issue. Without it `execution:` finds nothing. */
  executionState?(issueId: string): string | null;
  /** Whether an open issue blocks this one. Without it `is:blocked` goes by a label named "blocked". */
  isBlocked?(issueId: string): boolean;
  /** Feedback only holds the customer's id. Without this `plan:` finds no feedback. */
  customerPlan?(customerId: string): string | null;
}

type Test<T> = (item: T) => boolean;
type Compiler<T> = (filter: QueryFilter, field: FilterField, context: FilterContext) => Test<T>;

const NEVER = () => false;
const ID = /^[a-z]{3}_[0-9a-z]{22}$/;
const NONE = new Set(["none", "nobody", "noone", "empty"]);
const isNone = (value: string, field: FilterField) => field.optional && NONE.has(foldValue(value));

function either<T>(tests: Test<T>[]): Test<T> {
  if (tests.length === 1) return tests[0]!;
  return (item) => tests.some((test) => test(item));
}

function compare(a: number, op: FilterOp, b: number): boolean {
  if (op === "gt") return a > b;
  if (op === "gte") return a >= b;
  if (op === "lt") return a < b;
  if (op === "lte") return a <= b;
  return a === b;
}

/** One of a fixed list. `read` may return several, for things like flags. */
function choice<T>(read: (item: T, context: FilterContext) => string | null | readonly string[]): Compiler<T> {
  return ({ values, op }, field, context) => {
    const accepted = new Set<string>();
    let acceptsNone = false;
    for (const value of values) {
      const found = matchValues(field.values, value);
      if (found.length === 0) acceptsNone ||= isNone(value, field);
      for (const { value: match } of found) {
        if (op === "eq" || !field.comparable) accepted.add(match);
        else {
          // Listed from highest to lowest.
          const limit = field.values.findIndex((each) => each.value === match);
          field.values.forEach((each, index) => {
            if (compare(limit, op, index)) accepted.add(each.value);
          });
        }
      }
    }
    return (item) => {
      const actual = read(item, context);
      if (actual === null || actual.length === 0) return acceptsNone;
      return typeof actual === "string" ? accepted.has(actual) : actual.some((each) => accepted.has(each));
    };
  };
}

/** Yes-or-no questions. */
function flags<T>(tests: Record<string, (item: T, context: FilterContext) => boolean>, expected = true): Compiler<T> {
  return ({ values }, field, context) =>
    either(
      values.flatMap((value) =>
        matchValues(field.values, value).map(({ value: name }): Test<T> => {
          const test = tests[name]!;
          return (item) => test(item, context) === expected;
        }),
      ),
    );
}

/** Something referred to by name. */
function reference<T>(
  kind: keyof FilterContext["resolve"],
  read: (item: T) => string | null | readonly string[],
): Compiler<T> {
  return ({ values }, field, context) => {
    const ids = new Set<string>();
    let acceptsNone = false;
    for (const value of values) {
      if (isNone(value, field)) acceptsNone = true;
      else for (const id of lookup(kind, value, context)) ids.add(id);
    }
    return (item) => {
      const actual = read(item);
      if (actual === null || actual.length === 0) return acceptsNone;
      return typeof actual === "string" ? ids.has(actual) : actual.some((id) => ids.has(id));
    };
  };
}
function lookup(kind: keyof FilterContext["resolve"], value: string, context: FilterContext): readonly string[] {
  if (kind === "user" && foldValue(value) === "me") return context.me === null ? [] : [context.me];
  if (ID.test(value)) return [value];
  return context.resolve[kind](value.replace(/^@/, ""));
}

/** People are found by id. Customers, agents and automations act too, and are found by the name on the record. */
function actor<T>(read: (item: T) => Actor): Compiler<T> {
  return ({ values }, _, context) => {
    const ids = new Set(values.flatMap((value) => lookup("user", value, context)));
    const names = values
      .filter((value) => foldValue(value) !== "me")
      .map((value) => foldValue(value.replace(/^@/, "")));
    return (item) => {
      const { id, name, type } = read(item);
      if (type === "user") return id !== null && ids.has(id);
      return names.some((each) => foldValue(name).includes(each));
    };
  };
}

function text<T>(read: (item: T, context: FilterContext) => string | null): Compiler<T> {
  return ({ values }, field, context) => {
    const wanted = values
      .filter((value) => !isNone(value, field))
      .map((value) => normalize(value).trim())
      .filter((value) => value !== "");
    const acceptsNone = values.some((value) => isNone(value, field));
    return (item) => {
      const actual = read(item, context);
      if (actual === null || actual === "") return acceptsNone;
      const folded = normalize(actual);
      return wanted.some((each) => folded.includes(each));
    };
  };
}

function date<T>(read: (item: T) => string | null, coming = false): Compiler<T> {
  return ({ values, op }, field, { now }) => {
    const acceptsNone = values.some((value) => isNone(value, field));
    const periods = values.map((value) => toPeriod(value, op, now, coming)).filter((period) => period !== null);
    const matches = withinAny(periods);
    return (item) => {
      const actual = read(item);
      if (actual === null) return acceptsNone;
      // A due date is a day, so it is compared by its last moment.
      return matches(coming ? endOfDueDay(actual) - 1 : actual);
    };
  };
}

function parseAmount(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(value.trim().replace(/^\$/, ""));
  if (!match) return null;
  return Number(match[1]) * { "": 1, k: 1000, m: 1_000_000 }[match[2]!.toLowerCase()]!;
}

function amount<T>(read: (item: T) => number | null): Compiler<T> {
  return ({ values, op }) => {
    const wanted = values.map(parseAmount).filter((value) => value !== null);
    return (item) => {
      const actual = read(item);
      return actual !== null && wanted.some((value) => compare(actual, op, value));
    };
  };
}

const isDone = ({ status }: Issue) => status === "resolved" || status === "closed";

const ISSUE_PRESENT: Record<string, (issue: Issue, context: FilterContext) => boolean> = {
  assignee: (issue) => issue.assigneeId !== null,
  label: (issue) => issue.labelIds.length > 0,
  feedback: (issue) => issue.feedbackCount > 0,
  execution: (issue, context) => issue.latestExecutionId !== null || (context.hasExecution?.(issue.id) ?? false),
  due: (issue) => issue.dueDate !== null,
  severity: (issue) => issue.severity !== null,
  priority: (issue) => issue.priority !== "none",
  comments: (issue) => issue.commentCount > 0,
  parent: (issue) => issue.parentId !== null,
  environment: (issue) => issue.environment !== null,
};
const ISSUE: Record<string, Compiler<Issue>> = {
  is: (filter, field, context) => {
    const blocked = new Set(context.isBlocked ? [] : context.resolve.label("blocked"));
    return flags<Issue>({
      open: (issue) => !isDone(issue),
      closed: isDone,
      mine: (issue) => issue.assigneeId !== null && issue.assigneeId === context.me,
      unassigned: (issue) => issue.assigneeId === null,
      overdue: (issue) => !isDone(issue) && issue.dueDate !== null && endOfDueDay(issue.dueDate) <= context.now,
      blocked: (issue) => context.isBlocked?.(issue.id) ?? issue.labelIds.some((id) => blocked.has(id)),
      duplicate: (issue) => issue.duplicateOfId !== null || issue.closedReason === "duplicate",
      reopened: (issue) => issue.reopenedCount > 0,
    })(filter, field, context);
  },
  status: choice((issue) => issue.status),
  priority: choice((issue) => issue.priority),
  severity: choice((issue) => issue.severity),
  type: choice((issue) => issue.type),
  assignee: reference("user", (issue) => issue.assigneeId),
  label: reference("label", (issue) => issue.labelIds),
  project: reference("project", (issue) => issue.projectId),
  execution: choice((issue, context) => context.executionState?.(issue.id) ?? null),
  has: flags(ISSUE_PRESENT),
  no: flags(ISSUE_PRESENT, false),
  created: date((issue) => issue.createdAt),
  updated: date((issue) => issue.updatedAt),
  resolved: date((issue) => issue.resolvedAt),
  due: date((issue) => issue.dueDate, true),
  reporter: actor((issue) => issue.reporter),
  environment: text((issue) => issue.environment),
  reason: choice((issue) => issue.closedReason),
  feedback: amount((issue) => issue.feedbackCount),
  occurrences: amount((issue) => issue.occurrenceCount),
  comments: amount((issue) => issue.commentCount),
};

const FEEDBACK_PRESENT: Record<string, (feedback: Feedback) => boolean> = {
  issue: (feedback) => feedback.issueId !== null,
  customer: (feedback) => feedback.customerId !== null,
  recording: (feedback) => feedback.recordingId !== null,
  attachment: (feedback) => feedback.attachmentCount > 0,
  errors: (feedback) => feedback.errorCount > 0,
};
const FEEDBACK: Record<string, Compiler<Feedback>> = {
  is: flags({
    new: (feedback) => feedback.status === "new",
    linked: (feedback) => feedback.status === "linked",
    dismissed: (feedback) => feedback.status === "dismissed",
    notified: (feedback) => feedback.notifiedAt !== null,
  }),
  status: choice((feedback) => feedback.status),
  kind: choice((feedback) => feedback.kind),
  source: choice((feedback) => feedback.source),
  project: reference("project", (feedback) => feedback.projectId),
  customer: reference("customer", (feedback) => feedback.customerId),
  plan: text(({ customerId }, context) => (customerId === null ? null : (context.customerPlan?.(customerId) ?? null))),
  has: flags(FEEDBACK_PRESENT),
  no: flags(FEEDBACK_PRESENT, false),
  created: date((feedback) => feedback.createdAt),
  updated: date((feedback) => feedback.updatedAt),
  errors: amount((feedback) => feedback.errorCount),
};

const EXECUTION_PRESENT: Record<string, (execution: Execution) => boolean> = {
  changes: (execution) => execution.filesChanged > 0,
  pr: (execution) => execution.pullRequestId !== null,
  flags: (execution) => execution.flags.length > 0,
  review: (execution) => execution.review !== null,
};
const isFinished = ({ state }: Execution) => state === "completed" || state === "failed" || state === "canceled";
const EXECUTION: Record<string, Compiler<Execution>> = {
  is: flags({
    active: (execution) => execution.state !== "ready" && !isFinished(execution),
    finished: isFinished,
    mine: ({ createdBy }, { me }) => me !== null && createdBy.type === "user" && createdBy.id === me,
    reviewed: (execution) => execution.review !== null,
    flagged: (execution) => execution.flags.length > 0,
    // The runs a success rate is made of. The agent's own word does not count.
    judged: ({ review, state, evidence }) =>
      review !== null ||
      state === "failed" ||
      ((state === "ready" || state === "completed") && ["passed", "failed"].includes(evidence.independent ?? "")),
    failing: ({ evidence }) => evidence.automated_tests === "failed" || evidence.independent === "failed",
  }),
  state: choice((execution) => execution.state),
  agent: reference("agent", (execution) => execution.agentId),
  project: reference("project", (execution) => execution.projectId),
  review: choice((execution) => execution.review),
  checks: choice((execution) => execution.evidence.automated_tests),
  flag: choice((execution) => execution.flags),
  reason: choice((execution) => execution.failureReason),
  environment: choice((execution) => execution.environment),
  by: actor((execution) => execution.createdBy),
  branch: text((execution) => execution.headBranch),
  has: flags(EXECUTION_PRESENT),
  no: flags(EXECUTION_PRESENT, false),
  created: date((execution) => execution.createdAt),
  started: date((execution) => execution.startedAt),
  finished: date((execution) => execution.finishedAt),
  updated: date((execution) => execution.updatedAt),
  files: amount((execution) => execution.filesChanged),
  cost: amount((execution) => execution.usage.costUsd),
};

const PULL_REQUEST_PRESENT: Record<string, (pullRequest: PullRequest) => boolean> = {
  issue: (pullRequest) => pullRequest.issueId !== null,
  execution: (pullRequest) => pullRequest.executionId !== null,
  review: (pullRequest) => pullRequest.review !== null,
};
const PULL_REQUEST: Record<string, Compiler<PullRequest>> = {
  is: flags({
    open: ({ state }) => state === "open" || state === "draft",
    closed: ({ state }) => state === "merged" || state === "closed",
    merged: ({ state }) => state === "merged",
    draft: ({ state }) => state === "draft",
    mine: ({ author }, { me }) => me !== null && author.type === "user" && author.id === me,
  }),
  state: choice((pullRequest) => pullRequest.state),
  project: reference("project", (pullRequest) => pullRequest.projectId),
  author: actor((pullRequest) => pullRequest.author),
  review: choice((pullRequest) => pullRequest.review),
  checks: choice((pullRequest) => pullRequest.checks),
  branch: text((pullRequest) => pullRequest.headBranch),
  base: text((pullRequest) => pullRequest.baseBranch),
  has: flags(PULL_REQUEST_PRESENT),
  no: flags(PULL_REQUEST_PRESENT, false),
  created: date((pullRequest) => pullRequest.createdAt),
  updated: date((pullRequest) => pullRequest.updatedAt),
  merged: date((pullRequest) => pullRequest.mergedAt),
  files: amount((pullRequest) => pullRequest.filesChanged),
  lines: amount((pullRequest) => pullRequest.additions + pullRequest.deletions),
};

const CUSTOMER_PRESENT: Record<string, (customer: Customer) => boolean> = {
  feedback: (customer) => customer.feedbackCount > 0,
  email: (customer) => customer.email !== null,
  company: (customer) => customer.company !== null,
  plan: (customer) => customer.plan !== null,
  value: (customer) => customer.value !== null,
};
const CUSTOMER: Record<string, Compiler<Customer>> = {
  plan: text((customer) => customer.plan),
  company: text((customer) => customer.company),
  value: amount((customer) => customer.value),
  feedback: amount((customer) => customer.feedbackCount),
  has: flags(CUSTOMER_PRESENT),
  no: flags(CUSTOMER_PRESENT, false),
  seen: date((customer) => customer.lastSeenAt),
  created: date((customer) => customer.createdAt),
  updated: date((customer) => customer.updatedAt),
};

function compiler<T>(type: FilterType, compilers: Record<string, Compiler<T>>) {
  const compile = (filter: QueryFilter, context: FilterContext): Test<T> => {
    const field = findField(type, filter.field);
    // `priority:urgent` describes issues, so no feedback matches it.
    if (!field) return NEVER;
    const test = compilers[field.name]!(filter, field, context);
    if (field.name !== "is") return test;
    // `is:resolved` and `is:bug` read naturally, so what is not a question is looked up in the other fields.
    const others = filter.values
      .filter((value) => matchValues(field.values, value).length === 0)
      .map((value) => ({
        value,
        other: FILTER_FIELDS[type].find(({ kind, values }) => kind === "enum" && matchValues(values, value).length > 0),
      }));
    return either([
      test,
      ...others.flatMap(({ value, other }) =>
        other ? [compile({ ...filter, field: other.name, values: [value] }, context)] : [],
      ),
    ]);
  };
  return (query: Pick<ParsedQuery, "filters">, context: FilterContext): Test<T> => {
    const tests = query.filters.map((filter): Test<T> => {
      const test = compile(filter, context);
      return filter.negated ? (item) => !test(item) : test;
    });
    return (item) => tests.every((test) => test(item));
  };
}

/*
 * These check filters only. The text of a query is for SearchIndex, which forgives typos; testing it here as well
 * would throw those results away again.
 */
export const compileIssueFilter = compiler("issue", ISSUE);
export const compileFeedbackFilter = compiler("feedback", FEEDBACK);
export const compileExecutionFilter = compiler("execution", EXECUTION);
export const compilePullRequestFilter = compiler("pull_request", PULL_REQUEST);
export const compileCustomerFilter = compiler("customer", CUSTOMER);
