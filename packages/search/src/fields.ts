import type {
  ClosedReason,
  EvidenceStatus,
  ExecutionEnvironment,
  ExecutionFlag,
  ExecutionState,
  FailureReason,
  FeedbackKind,
  FeedbackSource,
  FeedbackStatus,
  IssueStatus,
  IssueType,
  Priority,
  PullRequestState,
  ReviewDecision,
  Severity,
} from "@helix/contracts";
import { normalize } from "./text.ts";

/** The lists that understand filters. */
export type FilterType = "issue" | "feedback" | "execution" | "pull_request" | "customer";

/**
 * What a field accepts.
 *   enum      one of `values`
 *   flag      one of `values`, each a yes-or-no question. Several of them are written as separate filters.
 *   date      today, last_week, 7d, 2026-01-31, 2026-01
 *   number    12, 10k
 *   text      any part of the value
 *   the rest  a name, looked up in the workspace
 */
export type ValueKind =
  "enum" | "flag" | "date" | "number" | "text" | "user" | "project" | "label" | "customer" | "agent" | "plan";

export interface FilterValue {
  value: string;
  label: string;
  aliases?: readonly string[];
}
export interface FilterField {
  name: string;
  label: string;
  aliases: readonly string[];
  kind: ValueKind;
  /** Everything an enum or flag accepts, and useful examples for a date. Highest first when `comparable`. */
  values: readonly FilterValue[];
  /** Whether it takes >, >=, < and <=. */
  comparable: boolean;
  /** Whether "none" finds what has no value. */
  optional: boolean;
}

/*
 * Only types come from the contracts, because its values would bring a validation library into every page that has a
 * search box. The records below stop compiling when a value is added, and a test compares the wording.
 */
const values = <K extends string>(labels: Record<K, string>, aliases: Partial<Record<K, readonly string[]>> = {}) =>
  (Object.keys(labels) as K[]).map((value): FilterValue => {
    const other = aliases[value];
    return other ? { value, label: labels[value], aliases: other } : { value, label: labels[value] };
  });

const ISSUE_STATUS = values<IssueStatus>(
  {
    triage: "Triage",
    backlog: "Backlog",
    todo: "To do",
    in_progress: "In progress",
    in_review: "In review",
    resolved: "Resolved",
    closed: "Closed",
  },
  { resolved: ["done", "fixed"], in_progress: ["started"] },
);
const PRIORITY = values<Priority>({
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "No priority",
});
const SEVERITY = values<Severity>({ critical: "Critical", major: "Major", minor: "Minor", trivial: "Trivial" });
const ISSUE_TYPE = values<IssueType>({ bug: "Bug", feature: "Feature", task: "Task" });
const CLOSED_REASON = values<ClosedReason>({
  wont_fix: "Won't fix",
  duplicate: "Duplicate",
  cannot_reproduce: "Cannot reproduce",
  not_a_bug: "Not a bug",
});
const EXECUTION_STATE = values<ExecutionState>(
  {
    queued: "Queued",
    preparing: "Preparing",
    running: "Running",
    paused: "Paused",
    verifying: "Verifying",
    ready: "Ready for review",
    completed: "Completed",
    failed: "Failed",
    canceled: "Canceled",
  },
  { canceled: ["cancelled"] },
);
const FEEDBACK_STATUS = values<FeedbackStatus>({ new: "New", linked: "Linked", dismissed: "Dismissed" });
const FEEDBACK_KIND = values<FeedbackKind>(
  { bug: "Problem", feature: "Request", general: "Comment" },
  { feature: ["idea"], general: ["other"] },
);
const FEEDBACK_SOURCE = values<FeedbackSource>({
  widget: "Widget",
  email: "Email",
  api: "API",
  webhook: "Webhook",
  manual: "Added by hand",
});
const REVIEW = values<ReviewDecision>({
  approved: "Approved",
  changes_requested: "Changes requested",
  rejected: "Rejected",
});
const CHECKS = values<EvidenceStatus>(
  {
    pending: "Pending",
    running: "Running",
    passed: "Passed",
    failed: "Failed",
    skipped: "Skipped",
    stale: "Out of date",
  },
  { passed: ["passing", "green"], failed: ["failing", "red"] },
);
const ENVIRONMENT = values<ExecutionEnvironment>({ local: "Local", cloud: "Cloud" });
const PULL_REQUEST_STATE = values<PullRequestState>({
  draft: "Draft",
  open: "Open",
  merged: "Merged",
  closed: "Closed",
});
const FLAG = values<ExecutionFlag>({
  check_script_changed: "Check script changed",
  tests_modified: "Tests changed",
  tests_deleted: "Tests removed",
  tests_untouched: "No test changed",
  out_of_scope: "Out of scope",
  large_diff: "Large change",
  repeated_actions: "Repeated actions",
  no_tests_run: "Nothing tested",
  claims_unverified: "Claim not confirmed",
  config_changed: "Configuration changed",
  possible_secret: "Possible credential",
  dependency_changed: "Dependencies changed",
  commit_closes_issue: "Closes issues on GitHub",
});
const FAILURE = values<FailureReason>({
  no_changes: "No changes",
  needs_answer: "Needs an answer",
  agent_error: "Agent error",
  agent_missing: "Agent missing",
  setup_failed: "Setup failed",
  timeout: "Timeout",
  budget_exceeded: "Budget exceeded",
  loop_detected: "Loop detected",
  policy_violation: "Policy violation",
  runner_lost: "Runner lost",
  internal: "Internal error",
});

const PAST = values({
  today: "Today",
  yesterday: "Yesterday",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  this_week: "This week",
  last_week: "Last week",
  this_month: "This month",
  last_month: "Last month",
});
const COMING = values({
  today: "Today",
  tomorrow: "Tomorrow",
  "7d": "Next 7 days",
  this_week: "This week",
  next_week: "Next week",
  this_month: "This month",
});

const field = (
  name: string,
  label: string,
  kind: ValueKind,
  options: Partial<Pick<FilterField, "aliases" | "values" | "comparable" | "optional">> = {},
): FilterField => ({
  name,
  label,
  kind,
  aliases: [],
  values: [],
  comparable: kind === "date" || kind === "number",
  optional: false,
  ...options,
});
const past = (name: string, label: string, aliases: readonly string[] = []) =>
  field(name, label, "date", { values: PAST, aliases });
const has = (labels: Record<string, string>) => [
  field("has", "Has", "flag", { values: values(labels) }),
  field("no", "Has no", "flag", { values: values(labels), aliases: ["without"] }),
];
const PROJECT = field("project", "Project", "project", { aliases: ["proj"] });

/** Every filter each list understands, in the order menus should show them. */
export const FILTER_FIELDS: Record<FilterType, readonly FilterField[]> = {
  issue: [
    field("is", "Is", "flag", {
      values: values(
        {
          open: "Open",
          closed: "Closed or resolved",
          mine: "Assigned to me",
          unassigned: "Unassigned",
          overdue: "Overdue",
          blocked: "Blocked",
          duplicate: "Duplicate",
          reopened: "Reopened",
        },
        { mine: ["me"] },
      ),
    }),
    field("status", "Status", "enum", { values: ISSUE_STATUS, aliases: ["state"] }),
    field("priority", "Priority", "enum", { values: PRIORITY, comparable: true, aliases: ["prio"] }),
    field("severity", "Severity", "enum", { values: SEVERITY, comparable: true, optional: true, aliases: ["sev"] }),
    field("type", "Type", "enum", { values: ISSUE_TYPE, aliases: ["kind"] }),
    field("assignee", "Assignee", "user", { optional: true, aliases: ["assigned", "owner"] }),
    field("label", "Label", "label", { optional: true, aliases: ["labels", "tag", "tags"] }),
    PROJECT,
    field("execution", "Latest execution", "enum", { values: EXECUTION_STATE, optional: true }),
    ...has({
      assignee: "Assignee",
      label: "Label",
      feedback: "Customer feedback",
      execution: "Execution",
      due: "Due date",
      severity: "Severity",
      priority: "Priority",
      comments: "Comments",
      parent: "Parent issue",
      environment: "Environment",
    }),
    past("created", "Created"),
    past("updated", "Updated"),
    past("resolved", "Resolved"),
    field("due", "Due", "date", { values: COMING, optional: true }),
    field("reporter", "Reporter", "user", { aliases: ["author", "by"] }),
    field("environment", "Environment", "text", { optional: true, aliases: ["env"] }),
    field("reason", "Closed because", "enum", { values: CLOSED_REASON, optional: true }),
    field("feedback", "Feedback count", "number"),
    field("occurrences", "Occurrences", "number", { aliases: ["count"] }),
    field("comments", "Comment count", "number"),
  ],
  feedback: [
    field("is", "Is", "flag", {
      values: values({ new: "New", linked: "Linked to an issue", dismissed: "Dismissed", notified: "Customer told" }),
    }),
    field("status", "Status", "enum", { values: FEEDBACK_STATUS, aliases: ["state"] }),
    field("kind", "Kind", "enum", { values: FEEDBACK_KIND, aliases: ["type"] }),
    field("source", "Source", "enum", { values: FEEDBACK_SOURCE }),
    PROJECT,
    field("customer", "Customer", "customer", { optional: true }),
    field("plan", "Customer plan", "plan", { optional: true }),
    ...has({
      issue: "Issue",
      customer: "Customer",
      recording: "Recording",
      attachment: "Attachment",
      errors: "Errors",
    }),
    past("created", "Received"),
    past("updated", "Updated"),
    field("errors", "Error count", "number"),
  ],
  execution: [
    field("is", "Is", "flag", {
      values: values({
        active: "Active",
        finished: "Finished",
        mine: "Started by me",
        reviewed: "Reviewed",
        flagged: "Flagged by HELIX",
        judged: "Judged by a person or a check",
        failing: "Failed a check",
      }),
    }),
    field("state", "State", "enum", { values: EXECUTION_STATE, aliases: ["status"] }),
    field("agent", "Agent", "agent"),
    PROJECT,
    field("review", "Review", "enum", { values: REVIEW, optional: true }),
    field("checks", "Checks", "enum", { values: CHECKS, optional: true, aliases: ["tests"] }),
    field("flag", "Flag", "enum", { values: FLAG, optional: true, aliases: ["flags"] }),
    field("reason", "Failed because", "enum", { values: FAILURE, optional: true, aliases: ["failure"] }),
    field("environment", "Environment", "enum", { values: ENVIRONMENT, aliases: ["env"] }),
    field("by", "Started by", "user", { aliases: ["author", "reporter"] }),
    field("branch", "Branch", "text", { optional: true }),
    ...has({ changes: "Changes", pr: "Pull request", flags: "Flags", review: "Review" }),
    past("created", "Created"),
    past("started", "Started"),
    past("finished", "Finished"),
    past("updated", "Updated"),
    field("files", "Files changed", "number"),
    field("cost", "Cost in dollars", "number"),
  ],
  pull_request: [
    field("is", "Is", "flag", {
      values: values({ open: "Open", closed: "Merged or closed", merged: "Merged", draft: "Draft", mine: "Mine" }),
    }),
    field("state", "State", "enum", { values: PULL_REQUEST_STATE, aliases: ["status"] }),
    PROJECT,
    field("author", "Author", "user", { aliases: ["by"] }),
    field("review", "Review", "enum", { values: REVIEW, optional: true }),
    field("checks", "Checks", "enum", { values: CHECKS, optional: true, aliases: ["tests"] }),
    field("branch", "Branch", "text", { aliases: ["head"] }),
    field("base", "Base branch", "text"),
    ...has({ issue: "Issue", execution: "Execution", review: "Review" }),
    past("created", "Created"),
    past("updated", "Updated"),
    past("merged", "Merged"),
    field("files", "Files changed", "number"),
    field("lines", "Lines changed", "number", { aliases: ["size"] }),
  ],
  customer: [
    field("plan", "Plan", "plan", { optional: true }),
    field("company", "Company", "text", { optional: true }),
    field("value", "Yearly value", "number"),
    field("feedback", "Feedback count", "number"),
    ...has({ feedback: "Feedback", email: "Email", company: "Company", plan: "Plan", value: "Yearly value" }),
    past("seen", "Last seen"),
    past("created", "Created"),
    past("updated", "Updated"),
  ],
};
export const FILTER_TYPES = Object.keys(FILTER_FIELDS) as FilterType[];

/** For comparing values and names: "In progress", "in_progress" and "in-progress" are the same. */
export const foldValue = (value: string) => normalize(value).replace(/[\s_-]+/g, "");

export function findField(type: FilterType, name: string): FilterField | undefined {
  return FILTER_FIELDS[type].find((each) => each.name === name) ?? byAlias(type, name);
}
const byAlias = (type: FilterType, name: string) => FILTER_FIELDS[type].find((each) => each.aliases.includes(name));

/** The spelling of a field to store, or null when no list knows it. An alias in one list can be a field in another. */
const canonical = new Map<string, string>();
for (const type of FILTER_TYPES) {
  for (const { name, aliases } of FILTER_FIELDS[type]) {
    for (const alias of aliases) if (!canonical.has(alias)) canonical.set(alias, name);
  }
}
for (const type of FILTER_TYPES) for (const { name } of FILTER_FIELDS[type]) canonical.set(name, name);
export const canonicalField = (name: string): string | null => canonical.get(name.toLowerCase()) ?? null;

/** Finds the values someone means. An unfinished word finds everything it could become: "in" is both in_progress and in_review. */
export function matchValues(options: readonly FilterValue[], typed: string): FilterValue[] {
  const wanted = foldValue(typed);
  if (wanted === "") return [];
  const names = (option: FilterValue) => [option.value, option.label, ...(option.aliases ?? [])].map(foldValue);
  const exact = options.filter((option) => names(option).includes(wanted));
  return exact.length > 0 ? exact : options.filter((option) => names(option).some((name) => name.startsWith(wanted)));
}
