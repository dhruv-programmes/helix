import {
  type Automation,
  type AutomationAction,
  type AutomationCondition,
  FAILURE_REASON_LABEL,
  FEEDBACK_KIND_LABEL,
  ISSUE_STATUS_LABEL,
  type ObjectType,
  PRIORITY_LABEL,
  SEVERITY_LABEL,
} from "@helix/contracts";

export type Trigger = Automation["trigger"];
export type Op = AutomationCondition["op"];
export type ActionType = AutomationAction["type"];
export type RefType = Extract<ObjectType, "user" | "label" | "agent" | "application" | "repository" | "project">;

/** What an event is about decides which facts a condition can ask for, see factsOf in the API's automation engine. */
type Subject = "issue" | "feedback" | "error" | "run" | "pull";

export const TRIGGERS: Record<Trigger, { when: string; group: string; subject: Subject; plural: string }> = {
  "issue.created": { when: "an issue is created", group: "Issues", subject: "issue", plural: "new issues" },
  "issue.status_changed": {
    when: "an issue changes status",
    group: "Issues",
    subject: "issue",
    plural: "status changes",
  },
  "issue.priority_changed": {
    when: "an issue changes priority",
    group: "Issues",
    subject: "issue",
    plural: "priority changes",
  },
  "feedback.created": {
    when: "feedback arrives",
    group: "Feedback",
    subject: "feedback",
    plural: "pieces of feedback",
  },
  "error_group.created": {
    when: "a new kind of error appears",
    group: "Errors",
    subject: "error",
    plural: "new errors",
  },
  "error_group.spiked": {
    when: "an error suddenly happens more often",
    group: "Errors",
    subject: "error",
    plural: "error spikes",
  },
  "execution.ready": {
    when: "an agent run is ready for review",
    group: "Agent runs",
    subject: "run",
    plural: "runs ready for review",
  },
  "execution.failed": { when: "an agent run fails", group: "Agent runs", subject: "run", plural: "failed runs" },
  "execution.approved": {
    when: "an agent run is approved",
    group: "Agent runs",
    subject: "run",
    plural: "approved runs",
  },
  "pull_request.merged": {
    when: "a pull request is merged",
    group: "Pull requests",
    subject: "pull",
    plural: "merged pull requests",
  },
};

/** Triggers whose subject can be turned into an issue. The server refuses "create an issue" for the others. */
export const CONVERTIBLE: readonly Trigger[] = ["feedback.created", "error_group.created", "error_group.spiked"];

export type FieldValue =
  | { kind: "choice"; options: Readonly<Record<string, string>>; mark?: "priority" | "status" | "severity" }
  | { kind: "ref"; type: RefType }
  | { kind: "text"; suggest?: "plan" }
  | { kind: "number" }
  /** Only whether it is there. */
  | { kind: "presence" };
export interface Field {
  path: string;
  /** In a menu: "Priority". */
  name: string;
  /** In the sentence: "the priority". */
  phrase: string;
  about: string;
  value: FieldValue;
  /** Can be empty, so "is set" makes sense. */
  optional?: boolean;
  /** Holds several values, such as labels. */
  many?: boolean;
}

const WHO = {
  user: "a person",
  agent: "an agent",
  customer: "a customer",
  automation: "an automation",
  integration: "an integration",
  system: "HELIX",
};
const RESULT = { passed: "Passed", failed: "Failed", running: "Running", pending: "Pending" };

const ISSUE: Field[] = [
  {
    path: "issue.type",
    name: "Type",
    phrase: "the type",
    about: "Issue",
    value: { kind: "choice", options: { bug: "Bug", feature: "Feature", task: "Task" } },
  },
  {
    path: "issue.priority",
    name: "Priority",
    phrase: "the priority",
    about: "Issue",
    value: { kind: "choice", options: PRIORITY_LABEL, mark: "priority" },
  },
  {
    path: "issue.severity",
    name: "Severity",
    phrase: "the severity",
    about: "Issue",
    optional: true,
    value: { kind: "choice", options: SEVERITY_LABEL, mark: "severity" },
  },
  {
    path: "issue.status",
    name: "Status",
    phrase: "the status",
    about: "Issue",
    value: { kind: "choice", options: ISSUE_STATUS_LABEL, mark: "status" },
  },
  {
    path: "issue.labelIds",
    name: "Labels",
    phrase: "the labels",
    about: "Issue",
    many: true,
    value: { kind: "ref", type: "label" },
  },
  {
    path: "issue.assigneeId",
    name: "Assignee",
    phrase: "the assignee",
    about: "Issue",
    optional: true,
    value: { kind: "ref", type: "user" },
  },
  { path: "issue.title", name: "Title", phrase: "the title", about: "Issue", value: { kind: "text" } },
  {
    path: "issue.reporter.type",
    name: "Reported by",
    phrase: "the reporter",
    about: "Issue",
    value: { kind: "choice", options: WHO },
  },
  {
    path: "issue.feedbackCount",
    name: "Number of customer reports",
    phrase: "the number of customer reports",
    about: "Issue",
    value: { kind: "number" },
  },
  {
    path: "issue.occurrenceCount",
    name: "Number of errors seen",
    phrase: "the number of errors seen",
    about: "Issue",
    value: { kind: "number" },
  },
  {
    path: "issue.reopenedCount",
    name: "Times reopened",
    phrase: "the number of times it was reopened",
    about: "Issue",
    value: { kind: "number" },
  },
  {
    path: "issue.environment",
    name: "Environment",
    phrase: "the environment",
    about: "Issue",
    optional: true,
    value: { kind: "text" },
  },
];
const STATUS_CHANGE: Field[] = [
  {
    path: "to",
    name: "New status",
    phrase: "the new status",
    about: "The change",
    value: { kind: "choice", options: ISSUE_STATUS_LABEL, mark: "status" },
  },
  {
    path: "from",
    name: "Status before",
    phrase: "the status before",
    about: "The change",
    value: { kind: "choice", options: ISSUE_STATUS_LABEL, mark: "status" },
  },
];
const PRIORITY_CHANGE: Field[] = [
  {
    path: "to",
    name: "New priority",
    phrase: "the new priority",
    about: "The change",
    value: { kind: "choice", options: PRIORITY_LABEL, mark: "priority" },
  },
  {
    path: "from",
    name: "Priority before",
    phrase: "the priority before",
    about: "The change",
    value: { kind: "choice", options: PRIORITY_LABEL, mark: "priority" },
  },
];
const FEEDBACK: Field[] = [
  {
    path: "feedback.kind",
    name: "Kind",
    phrase: "the kind",
    about: "Feedback",
    value: { kind: "choice", options: FEEDBACK_KIND_LABEL },
  },
  {
    path: "feedback.source",
    name: "Source",
    phrase: "the source",
    about: "Feedback",
    value: {
      kind: "choice",
      options: { widget: "Widget", email: "Email", api: "API", webhook: "Webhook", manual: "Recorded by hand" },
    },
  },
  {
    path: "feedback.excerpt",
    name: "What they wrote",
    phrase: "what they wrote",
    about: "Feedback",
    value: { kind: "text" },
  },
  {
    path: "feedback.applicationId",
    name: "Application",
    phrase: "the application",
    about: "Feedback",
    optional: true,
    value: { kind: "ref", type: "application" },
  },
  {
    path: "feedback.errorCount",
    name: "Errors captured with it",
    phrase: "the number of errors captured",
    about: "Feedback",
    value: { kind: "number" },
  },
];
const CUSTOMER: Field[] = [
  {
    path: "customer.plan",
    name: "Plan",
    phrase: "the customer's plan",
    about: "Customer",
    optional: true,
    value: { kind: "text", suggest: "plan" },
  },
  {
    path: "customer.value",
    name: "Yearly value",
    phrase: "the customer's yearly value",
    about: "Customer",
    optional: true,
    value: { kind: "number" },
  },
  {
    path: "customer.company",
    name: "Company",
    phrase: "the customer's company",
    about: "Customer",
    optional: true,
    value: { kind: "text" },
  },
  {
    path: "customer.email",
    name: "Email address",
    phrase: "the customer's email address",
    about: "Customer",
    optional: true,
    value: { kind: "text" },
  },
  {
    path: "customer",
    name: "Whether the customer is known",
    phrase: "the customer",
    about: "Customer",
    optional: true,
    value: { kind: "presence" },
  },
];
const ERROR: Field[] = [
  { path: "errorGroup.title", name: "Message", phrase: "the message", about: "Error", value: { kind: "text" } },
  {
    path: "errorGroup.culprit",
    name: "Where in the code",
    phrase: "the place in the code",
    about: "Error",
    optional: true,
    value: { kind: "text" },
  },
  {
    path: "errorGroup.applicationId",
    name: "Application",
    phrase: "the application",
    about: "Error",
    value: { kind: "ref", type: "application" },
  },
];
const SPIKE: Field[] = [
  {
    path: "lastHour",
    name: "Times in the last hour",
    phrase: "the number of times in the last hour",
    about: "Error",
    value: { kind: "number" },
  },
  {
    path: "errorGroup.count",
    name: "Times in total",
    phrase: "the total number of times",
    about: "Error",
    value: { kind: "number" },
  },
];
const RUN: Field[] = [
  {
    path: "execution.agentId",
    name: "Agent",
    phrase: "the agent",
    about: "Run",
    value: { kind: "ref", type: "agent" },
  },
  {
    path: "execution.repositoryId",
    name: "Repository",
    phrase: "the repository",
    about: "Run",
    value: { kind: "ref", type: "repository" },
  },
  {
    path: "execution.filesChanged",
    name: "Files changed",
    phrase: "the number of changed files",
    about: "Run",
    value: { kind: "number" },
  },
  {
    path: "execution.additions",
    name: "Lines added",
    phrase: "the number of added lines",
    about: "Run",
    value: { kind: "number" },
  },
  {
    path: "execution.createdBy.type",
    name: "Started by",
    phrase: "whoever started it",
    about: "Run",
    value: { kind: "choice", options: WHO },
  },
];
const FAILURE: Field = {
  path: "execution.failureReason",
  name: "Why it failed",
  phrase: "the reason",
  about: "Run",
  value: { kind: "choice", options: FAILURE_REASON_LABEL },
};
const PULL: Field[] = [
  {
    path: "pullRequest.repositoryId",
    name: "Repository",
    phrase: "the repository",
    about: "Pull request",
    value: { kind: "ref", type: "repository" },
  },
  {
    path: "pullRequest.author.type",
    name: "Author",
    phrase: "the author",
    about: "Pull request",
    value: { kind: "choice", options: WHO },
  },
  {
    path: "pullRequest.baseBranch",
    name: "Merged into",
    phrase: "the branch it was merged into",
    about: "Pull request",
    value: { kind: "text" },
  },
  {
    path: "pullRequest.checks",
    name: "Checks",
    phrase: "the result of its checks",
    about: "Pull request",
    optional: true,
    value: { kind: "choice", options: RESULT },
  },
  {
    path: "pullRequest.filesChanged",
    name: "Files changed",
    phrase: "the number of changed files",
    about: "Pull request",
    value: { kind: "number" },
  },
  {
    path: "issue",
    name: "Whether it belongs to an issue",
    phrase: "its issue",
    about: "Pull request",
    optional: true,
    value: { kind: "presence" },
  },
];

/** What a condition can ask for, most useful first. */
export function fieldsFor(trigger: Trigger): Field[] {
  switch (trigger) {
    case "issue.created":
      return ISSUE;
    // "The new status" and "the status" would be the same thing under two names.
    case "issue.status_changed":
      return [...STATUS_CHANGE, ...ISSUE.filter((field) => field.path !== "issue.status")];
    case "issue.priority_changed":
      return [...PRIORITY_CHANGE, ...ISSUE.filter((field) => field.path !== "issue.priority")];
    case "feedback.created":
      return [...FEEDBACK, ...CUSTOMER];
    case "error_group.created":
      return ERROR;
    case "error_group.spiked":
      return [...ERROR, ...SPIKE, ...ISSUE];
    case "execution.failed":
      return [FAILURE, ...RUN, ...ISSUE];
    case "execution.ready":
    case "execution.approved":
      return [...RUN, ...ISSUE];
    case "pull_request.merged":
      return [...PULL, ...ISSUE];
  }
}
const EVERY_FIELD = [...ISSUE, ...FEEDBACK, ...CUSTOMER, ...ERROR, ...SPIKE, FAILURE, ...RUN, ...PULL];

/**
 * The field behind a path. Rules made through the API may use paths this screen does not offer; those are shown as they
 * are and kept. `known` is false when this trigger never supplies the field, so a condition on it can never hold.
 */
export function fieldOf(trigger: Trigger, path: string): Field & { known: boolean } {
  const own = fieldsFor(trigger).find((field) => field.path === path);
  if (own) return { ...own, known: true };
  const other = EVERY_FIELD.find((field) => field.path === path);
  // "to" and "from" mean something only for the triggers that carry them.
  if (other) return { ...other, known: suppliesRoot(trigger, path) };
  return {
    path,
    name: path,
    phrase: path,
    about: "Other",
    value: { kind: "text" },
    known: suppliesRoot(trigger, path),
  };
}
const ROOTS: Record<Subject, readonly string[]> = {
  issue: ["issue", "from", "to"],
  feedback: ["feedback", "customer", "issue"],
  error: ["errorGroup", "issue", "lastHour", "hourlyAverage"],
  run: ["execution", "issue"],
  pull: ["pullRequest", "issue", "execution"],
};
const suppliesRoot = (trigger: Trigger, path: string) =>
  ROOTS[TRIGGERS[trigger].subject].includes(path.split(".")[0] ?? "") &&
  !(/^(from|to)$/.test(path) && trigger === "issue.created");

export interface Operator {
  id: string;
  op: Op;
  /** "exists" is one operator with two readings. */
  value?: boolean;
  text: string;
}
const EXISTS: Operator[] = [
  { id: "set", op: "exists", value: true, text: "is set" },
  { id: "unset", op: "exists", value: false, text: "is not set" },
];
export function operatorsFor(field: Field): Operator[] {
  const optional = field.optional ? EXISTS : [];
  switch (field.value.kind) {
    case "choice":
    case "ref":
      return field.many
        ? [
            { id: "contains", op: "contains", text: "include" },
            { id: "in", op: "in", text: "include any of" },
            { id: "is_not", op: "is_not", text: "do not include" },
          ]
        : [
            { id: "is", op: "is", text: "is" },
            { id: "in", op: "in", text: "is any of" },
            { id: "is_not", op: "is_not", text: "is not" },
            ...optional,
          ];
    case "text":
      return [
        { id: "contains", op: "contains", text: "contains" },
        { id: "is", op: "is", text: "is" },
        { id: "is_not", op: "is_not", text: "is not" },
        ...optional,
      ];
    case "number":
      return [
        { id: "gt", op: "gt", text: "is more than" },
        { id: "lt", op: "lt", text: "is less than" },
        { id: "is", op: "is", text: "is" },
        ...optional,
      ];
    case "presence":
      return [
        { id: "set", op: "exists", value: true, text: "is known" },
        { id: "unset", op: "exists", value: false, text: "is not known" },
      ];
  }
}
const ANY_OPERATOR: Record<Op, string> = {
  is: "is",
  is_not: "is not",
  in: "is any of",
  contains: "contains",
  gt: "is more than",
  lt: "is less than",
  exists: "is set",
};
/** How an operator reads for a field, also for combinations this screen does not offer. */
export function operatorOf(field: Field, { op, value }: Pick<AutomationCondition, "op" | "value">): Operator {
  // On a list, "is" compares item by item, which is what "contains" does.
  const wanted = field.many && op === "is" ? "contains" : op;
  const own = operatorsFor(field).find(
    (item) => item.op === wanted && (item.op !== "exists" || item.value === (value !== false)),
  );
  if (own) return own;
  return op === "exists" ? (EXISTS[value === false ? 1 : 0] as Operator) : { id: op, op, text: ANY_OPERATOR[op] };
}

export const ACTIONS: Record<ActionType, { name: string; verb: string }> = {
  create_issue: { name: "Create an issue from it", verb: "create an issue" },
  set_status: { name: "Set the status", verb: "set the status to" },
  set_priority: { name: "Set the priority", verb: "set the priority to" },
  assign: { name: "Assign the issue", verb: "assign it to" },
  add_label: { name: "Add a label", verb: "add the label" },
  add_comment: { name: "Comment on the issue", verb: "comment" },
  notify: { name: "Notify people", verb: "notify" },
  dispatch_agent: { name: "Start an agent", verb: "start" },
};
/** Actions that change or use the issue. Without one the engine skips them. */
export const NEEDS_ISSUE: readonly ActionType[] = [
  "set_status",
  "set_priority",
  "assign",
  "add_label",
  "add_comment",
  "dispatch_agent",
];
export const actionsFor = (trigger: Trigger): ActionType[] =>
  (Object.keys(ACTIONS) as ActionType[]).filter((type) => type !== "create_issue" || CONVERTIBLE.includes(trigger));
