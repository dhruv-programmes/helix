import {
  ACTIVE_EXECUTION_STATES,
  CLOSED_REASONS,
  type Customer,
  EVIDENCE_STATUSES,
  EXECUTION_ENVIRONMENTS,
  EXECUTION_FLAGS,
  EXECUTION_STATE_LABEL,
  EXECUTION_STATES,
  type Execution,
  FAILURE_REASONS,
  FEEDBACK_KIND_LABEL,
  FEEDBACK_KINDS,
  FEEDBACK_SOURCES,
  FEEDBACK_STATUSES,
  type Feedback,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  type Issue,
  isOpenStatus,
  PRIORITIES,
  PRIORITY_LABEL,
  PULL_REQUEST_STATES,
  type PullRequest,
  REVIEW_DECISIONS,
  SEVERITIES,
  SEVERITY_LABEL,
} from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { dueDay } from "../src/dates.ts";
import {
  compileCustomerFilter,
  compileExecutionFilter,
  compileFeedbackFilter,
  compileIssueFilter,
  compilePullRequestFilter,
  FILTER_FIELDS,
  type FilterContext,
  type FilterType,
  parseQuery,
} from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

// Local time on purpose: "today" depends on where the reader is, and the tests must pass everywhere.
const NOW = new Date(2026, 5, 17, 15, 30).getTime(); // a Wednesday
const at = (day: number, hour = 12, month = 5) => new Date(2026, month, day, hour).toISOString();

const names = (table: Record<string, string>) => (name: string) =>
  Object.keys(table)
    .filter((key) => key.toLowerCase().includes(name.toLowerCase()))
    .map((key) => table[key]!);
const context: FilterContext = {
  me: "usr_me",
  now: NOW,
  resolve: {
    user: names({ "Maya Chen": "usr_maya", "Sam Roe": "usr_me" }),
    project: names({ "HEL Helix": "prj_hel", "SHOP Shop": "prj_shop" }),
    label: names({ wontfix: "lbl_wontfix", "needs design": "lbl_design", blocked: "lbl_blocked" }),
    customer: names({ Acme: "cus_acme" }),
    agent: names({ "Claude Code": "agt_claude" }),
  },
};
const actor = (id: string, name: string, type: "user" | "agent" | "customer" = "user") => ({ type, id, name });

const issue = (extra: Partial<Issue> = {}): Issue => ({
  id: "iss_1",
  projectId: "prj_hel",
  number: 1,
  identifier: "HEL-1",
  title: "Title",
  excerpt: "",
  type: "bug",
  status: "todo",
  closedReason: null,
  priority: "none",
  severity: null,
  reporter: actor("usr_maya", "Maya Chen"),
  assigneeId: null,
  labelIds: [],
  parentId: null,
  duplicateOfId: null,
  environment: null,
  dueDate: null,
  sortOrder: 0,
  commentCount: 0,
  feedbackCount: 0,
  occurrenceCount: 0,
  reopenedCount: 0,
  latestExecutionId: null,
  createdAt: at(17),
  updatedAt: at(17),
  resolvedAt: null,
  ...extra,
});
const matches = (query: string, item: Issue, extra: Partial<FilterContext> = {}) =>
  compileIssueFilter(parseQuery(query), { ...context, ...extra })(item);

describe("issues", () => {
  it.each<[query: string, yes: Partial<Issue>, no: Partial<Issue>]>([
    ["is:open", { status: "in_review" }, { status: "closed" }],
    ["is:closed", { status: "resolved" }, { status: "todo" }],
    ["is:resolved", { status: "resolved" }, { status: "closed" }],
    ["is:bug,mine", { type: "bug" }, { type: "task" }],
    ["is:bug,mine", { type: "task", assigneeId: "usr_me" }, { type: "task" }],
    ["-is:in_progress", { status: "todo" }, { status: "in_progress" }],
    ["is:mine", { assigneeId: "usr_me" }, { assigneeId: "usr_maya" }],
    ["is:mine", { assigneeId: "usr_me" }, { assigneeId: null }],
    ["is:unassigned", { assigneeId: null }, { assigneeId: "usr_me" }],
    ["is:blocked", { labelIds: ["lbl_blocked"] }, { labelIds: ["lbl_design"] }],
    ["is:overdue", { dueDate: at(16) }, { dueDate: at(17, 1) }],
    ["is:overdue", { dueDate: at(16) }, { dueDate: at(16), status: "closed" }],
    ["is:overdue", { dueDate: "2026-06-16T00:00:00.000Z" }, { dueDate: "2026-06-17T00:00:00.000Z" }],
    ['status:"in progress"', { status: "in_progress" }, { status: "in_review" }],
    ["status:In-Progress", { status: "in_progress" }, { status: "in_review" }],
    ["state:todo", { status: "todo" }, { status: "backlog" }],
    ['status:"to do"', { status: "todo" }, { status: "backlog" }],
    // Still typing: both statuses it could become.
    ["status:in", { status: "in_review" }, { status: "todo" }],
    ["priority:urgent,high", { priority: "high" }, { priority: "medium" }],
    ["priority:>=high", { priority: "urgent" }, { priority: "medium" }],
    ["priority:<high", { priority: "medium" }, { priority: "high" }],
    ["severity:>=major", { severity: "critical" }, { severity: "minor" }],
    ["severity:>=major", { severity: "major" }, { severity: null }],
    ["severity:none", { severity: null }, { severity: "minor" }],
    ["type:bug", { type: "bug" }, { type: "task" }],
    ["assignee:me", { assigneeId: "usr_me" }, { assigneeId: "usr_maya" }],
    ["assignee:none", { assigneeId: null }, { assigneeId: "usr_maya" }],
    ["assignee:maya", { assigneeId: "usr_maya" }, { assigneeId: null }],
    ['assignee:"@Maya Chen",none', { assigneeId: null }, { assigneeId: "usr_me" }],
    ["assignee:unknown", { assigneeId: "usr_maya", labelIds: [] }, { assigneeId: "usr_maya" }],
    ["project:HEL", { projectId: "prj_hel" }, { projectId: "prj_shop" }],
    ["project:prj_00000000000000000000aa", { projectId: "prj_00000000000000000000aa" }, { projectId: "prj_shop" }],
    ["-label:wontfix", { labelIds: [] }, { labelIds: ["lbl_wontfix"] }],
    ['label:"needs design"', { labelIds: ["lbl_wontfix", "lbl_design"] }, { labelIds: ["lbl_wontfix"] }],
    ["reporter:maya", {}, { reporter: actor("usr_me", "Sam") }],
    ["by:crash", { reporter: actor("agt_1", "Crash watcher", "agent") }, {}],
    ["has:feedback", { feedbackCount: 2 }, { feedbackCount: 0 }],
    ["no:assignee", { assigneeId: null }, { assigneeId: "usr_me" }],
    ["no:label", { labelIds: [] }, { labelIds: ["lbl_design"] }],
    ["has:execution", { latestExecutionId: "exe_1" }, {}],
    ["feedback:>=3", { feedbackCount: 3 }, { feedbackCount: 2 }],
    ["occurrences:>1k", { occurrenceCount: 1001 }, { occurrenceCount: 1000 }],
    ["environment:prod", { environment: "Production" }, { environment: null }],
    ["reason:wontfix", { closedReason: "wont_fix" }, { closedReason: "duplicate" }],
    ["is:open -is:mine priority:high", { priority: "high" }, { priority: "high", assigneeId: "usr_me" }],
    ["created:today", { createdAt: at(17, 0) }, { createdAt: at(16, 23) }],
    ["updated:yesterday", { updatedAt: at(16) }, { updatedAt: at(17) }],
    ["created:>7d", { createdAt: at(11) }, { createdAt: at(9) }],
    ["created:7d", { createdAt: at(11) }, { createdAt: at(9) }],
    ["created:<30d", { createdAt: at(1, 12, 4) }, { createdAt: at(10) }],
    ["created:this_week", { createdAt: at(15, 1) }, { createdAt: at(14, 23) }],
    ['created:"last week"', { createdAt: at(8, 1) }, { createdAt: at(15, 1) }],
    ["created:last-month", { createdAt: at(31, 23, 4) }, { createdAt: at(1, 0) }],
    ["created:monday", { createdAt: at(15) }, { createdAt: at(16) }],
    ["created:2026-06-10", { createdAt: at(10, 0) }, { createdAt: at(11, 0) }],
    ["created:2026-05", { createdAt: at(31, 23, 4) }, { createdAt: at(1, 0) }],
    ["created:>2026-06-10", { createdAt: at(11, 0) }, { createdAt: at(10, 23) }],
    ["created:>=2026-06-10", { createdAt: at(10, 0) }, { createdAt: at(9, 23) }],
    ["created:<2026-06-10", { createdAt: at(9, 23) }, { createdAt: at(10, 0) }],
    ["created:<=2026-06-10", { createdAt: at(10, 23) }, { createdAt: at(11, 0) }],
    ["resolved:today", { resolvedAt: at(17) }, { resolvedAt: null }],
    // Not in the format the API uses, so it takes the slower way.
    ["created:>2026-06-10", { createdAt: "2026-06-12T12:00:00+02:00" }, { createdAt: "2026-06-09T12:00:00+02:00" }],
    ["due:<9999y", { dueDate: at(17) }, { dueDate: null }],
    // Due dates look ahead.
    ["due:7d", { dueDate: at(20) }, { dueDate: at(28) }],
    ["due:7d", { dueDate: at(17) }, { dueDate: at(16) }],
    ["due:<7d", { dueDate: at(10) }, { dueDate: at(28) }],
    ["due:tomorrow", { dueDate: "2026-06-18T00:00:00.000Z" }, { dueDate: at(17) }],
    ["due:friday", { dueDate: at(19) }, { dueDate: at(12) }],
    ["due:none", { dueDate: null }, { dueDate: at(19) }],
  ])("%s", (query, yes, no) => {
    if (query !== "assignee:unknown") expect(matches(query, issue(yes))).toBe(true);
    expect(matches(query, issue(no))).toBe(false);
  });

  it("asks the caller for what an issue does not say itself", () => {
    const item = issue({ id: "iss_7" });
    expect(matches("is:blocked", item, { isBlocked: (id) => id === "iss_7" })).toBe(true);
    expect(matches("is:blocked", issue({ labelIds: ["lbl_blocked"] }), { isBlocked: () => false })).toBe(false);
    expect(matches("has:execution", item, { hasExecution: (id) => id === "iss_7" })).toBe(true);
    expect(matches("execution:failed", item, { executionState: () => "failed" })).toBe(true);
    expect(matches("execution:none", item, { executionState: () => null })).toBe(true);
    expect(matches("execution:failed", item)).toBe(false);
  });

  it("finds nothing of mine when nobody is signed in", () => {
    for (const query of ["is:mine", "assignee:me", "reporter:me"]) {
      expect(matches(query, issue({ assigneeId: null }), { me: null })).toBe(false);
    }
  });

  it("matches nothing for a value or field that makes no sense, and everything for its opposite", () => {
    for (const query of [
      "status:banana",
      "created:banana",
      "created:2026-02-30",
      "feedback:many",
      "plan:pro",
      "is:x",
    ]) {
      expect(matches(query, issue()), query).toBe(false);
      expect(matches(`-${query}`, issue()), query).toBe(true);
    }
  });

  it("ignores the text, which is for the index", () => {
    expect(matches("something else entirely", issue())).toBe(true);
  });
});

describe("other lists", () => {
  it("feedback", () => {
    const item: Feedback = {
      id: "fbk_1",
      projectId: "prj_shop",
      applicationId: null,
      customerId: "cus_acme",
      source: "widget",
      kind: "feature",
      status: "new",
      title: "",
      excerpt: "",
      issueId: null,
      recordingId: "rec_1",
      attachmentCount: 0,
      errorCount: 2,
      notifiedAt: null,
      createdAt: at(16),
      updatedAt: at(16),
    };
    const customerPlan = (id: string) => (id === "cus_acme" ? "Enterprise" : null);
    const test = (query: string) => compileFeedbackFilter(parseQuery(query), { ...context, customerPlan })(item);
    for (const query of [
      "kind:feature plan:enterprise",
      "type:feature is:new status:new",
      "source:widget project:shop customer:acme",
      "has:recording no:issue has:errors errors:>1 no:attachment",
      "created:yesterday -is:dismissed",
    ]) {
      expect(test(query), query).toBe(true);
    }
    for (const query of ["kind:bug", "plan:free", "plan:none", "customer:none", "has:issue", "priority:high"]) {
      expect(test(query), query).toBe(false);
    }
    expect(compileFeedbackFilter(parseQuery("plan:enterprise"), context)(item)).toBe(false);
  });

  it("executions", () => {
    const item: Execution = {
      id: "exe_1",
      number: 1,
      issueId: "iss_1",
      projectId: "prj_hel",
      repositoryId: "rep_1",
      agentId: "agt_claude",
      runnerId: null,
      environment: "cloud",
      state: "ready",
      currentActivity: null,
      failureReason: null,
      failureDetail: null,
      review: null,
      reviewedBy: null,
      reviewedAt: null,
      baseBranch: "main",
      baseSha: null,
      headBranch: "helix/hel-1",
      headSha: null,
      filesChanged: 3,
      additions: 10,
      deletions: 2,
      usage: { inputTokens: null, outputTokens: null, costUsd: 1.5, turns: null, toolCalls: 4 },
      flags: ["large_diff", "tests_modified"],
      evidence: {
        agent_report: "passed",
        automated_tests: "failed",
        independent: null,
        human_approval: null,
        deployment: null,
        confirmed_resolution: null,
      },
      pullRequestId: null,
      previousExecutionId: null,
      createdBy: actor("usr_me", "Sam"),
      createdAt: at(17, 9),
      startedAt: at(17, 10),
      finishedAt: null,
      updatedAt: at(17, 11),
    };
    const test = (query: string) => compileExecutionFilter(parseQuery(query), context)(item);
    for (const query of [
      "state:ready status:ready agent:claude",
      "is:mine by:me is:flagged -is:active -is:finished",
      "review:none no:review flag:large-diff flag:tests_modified,possible_secret",
      "checks:failed env:cloud branch:hel-1 files:>2 cost:>1 cost:<$2",
      "started:today has:changes no:pr",
    ]) {
      expect(test(query), query).toBe(true);
    }
    for (const query of ["is:active", "checks:passed", "finished:today", "review:approved", "flag:out_of_scope"]) {
      expect(test(query), query).toBe(false);
    }
    // The agent's own word judges nothing.
    const judged = (change: Partial<Execution>) =>
      compileExecutionFilter(parseQuery("is:judged"), context)({ ...item, review: null, state: "ready", ...change });
    expect(judged({ evidence: { agent_report: "passed" } as Execution["evidence"] })).toBe(false);
    expect(judged({ evidence: { independent: "passed" } as Execution["evidence"] })).toBe(true);
    expect(judged({ review: "rejected" })).toBe(true);
    expect(judged({ state: "failed" })).toBe(true);
    // The same split the rest of HELIX uses.
    for (const state of EXECUTION_STATES) {
      const active = compileExecutionFilter(parseQuery("is:active"), context)({ ...item, state });
      expect(active, state).toBe(ACTIVE_EXECUTION_STATES.includes(state));
    }
  });

  it("pull requests", () => {
    const item: PullRequest = {
      id: "pul_1",
      projectId: "prj_hel",
      repositoryId: "rep_1",
      executionId: "exe_1",
      issueId: null,
      provider: "github",
      number: 7,
      title: "",
      state: "draft",
      url: null,
      author: actor("agt_claude", "Claude Code", "agent"),
      headBranch: "helix/hel-7",
      baseBranch: "main",
      headSha: null,
      additions: 90,
      deletions: 20,
      filesChanged: 4,
      checks: "passed",
      review: "changes_requested",
      changesRequestedBy: [],
      mergedAt: null,
      createdAt: at(1),
      mergeRequestedAt: null,
      updatedAt: at(2),
    };
    const test = (query: string) => compilePullRequestFilter(parseQuery(query), context)(item);
    for (const query of [
      "is:open is:draft state:draft author:claude",
      "checks:passing review:changes base:main head:hel-7",
      "lines:>100 files:4 has:execution no:issue created:2026-06",
    ]) {
      expect(test(query), query).toBe(true);
    }
    for (const query of ["is:mine", "is:merged", "merged:today", "author:me"]) expect(test(query), query).toBe(false);
  });

  it("customers", () => {
    const item: Customer = {
      id: "cus_acme",
      externalId: null,
      name: "Acme",
      email: null,
      company: "Ácme GmbH",
      plan: "enterprise",
      value: 12_000,
      feedbackCount: 0,
      lastSeenAt: at(16),
      createdAt: at(1),
      updatedAt: at(2),
    };
    const test = (query: string) => compileCustomerFilter(parseQuery(query), context)(item);
    expect(test("plan:Enterprise value:>10k company:acme seen:>7d no:feedback no:email")).toBe(true);
    for (const query of ["plan:none", "value:<10k", "has:feedback", "is:open"]) expect(test(query), query).toBe(false);
  });
});

describe("documentation", () => {
  const compilers: Record<FilterType, (query: ReturnType<typeof parseQuery>, context: FilterContext) => unknown> = {
    issue: compileIssueFilter,
    feedback: compileFeedbackFilter,
    execution: compileExecutionFilter,
    pull_request: compilePullRequestFilter,
    customer: compileCustomerFilter,
  };
  it("lists only fields that work", () => {
    for (const type of Object.keys(compilers) as FilterType[]) {
      const seen = new Set<string>();
      for (const { name, aliases, values } of FILTER_FIELDS[type]) {
        for (const each of [name, ...aliases]) {
          expect(seen, `${type} ${each}`).not.toContain(each);
          seen.add(each);
          for (const value of [...values.map((option) => option.value), "none", "x"]) {
            const query = parseQuery(`${each}:${value}`);
            expect(query.filters, `${type} ${each}`).toHaveLength(1);
            expect(() => compilers[type](query, context)).not.toThrow();
          }
        }
      }
    }
  });

  it("offers exactly what the contracts define", () => {
    const values = (type: FilterType, name: string) => FILTER_FIELDS[type].find((field) => field.name === name)!.values;
    const listed = (type: FilterType, name: string) => values(type, name).map(({ value }) => value);
    const labels = (type: FilterType, name: string) =>
      Object.fromEntries(values(type, name).map(({ value, label }) => [value, label]));
    expect(listed("issue", "status")).toEqual([...ISSUE_STATUSES]);
    expect(listed("issue", "priority")).toEqual([...PRIORITIES]);
    expect(listed("issue", "severity")).toEqual([...SEVERITIES]);
    expect(listed("issue", "type")).toEqual([...ISSUE_TYPES]);
    expect(listed("issue", "reason")).toEqual([...CLOSED_REASONS]);
    expect(listed("issue", "execution")).toEqual([...EXECUTION_STATES]);
    expect(listed("feedback", "status")).toEqual([...FEEDBACK_STATUSES]);
    expect(listed("feedback", "kind")).toEqual([...FEEDBACK_KINDS]);
    expect(listed("feedback", "source")).toEqual([...FEEDBACK_SOURCES]);
    expect(listed("execution", "review")).toEqual([...REVIEW_DECISIONS]);
    expect(listed("execution", "checks")).toEqual([...EVIDENCE_STATUSES]);
    expect(listed("execution", "flag")).toEqual([...EXECUTION_FLAGS]);
    expect(listed("execution", "reason")).toEqual([...FAILURE_REASONS]);
    expect(listed("execution", "environment")).toEqual([...EXECUTION_ENVIRONMENTS]);
    expect(listed("pull_request", "state")).toEqual([...PULL_REQUEST_STATES]);
    expect(labels("issue", "status")).toEqual(ISSUE_STATUS_LABEL);
    expect(labels("issue", "priority")).toEqual(PRIORITY_LABEL);
    expect(labels("issue", "severity")).toEqual(SEVERITY_LABEL);
    expect(labels("execution", "state")).toEqual(EXECUTION_STATE_LABEL);
    expect(labels("feedback", "kind")).toEqual(FEEDBACK_KIND_LABEL);
    for (const status of ISSUE_STATUSES) expect(matches("is:open", issue({ status }))).toBe(isOpenStatus(status));
  });
});

it("never throws, whatever is typed", () => {
  const random = randomizer(9);
  for (let round = 0; round < 5000; round++) {
    expect(typeof matches(randomText(random, 10), issue({ dueDate: at(1), severity: "major" }))).toBe("boolean");
  }
});

it("reads the day something is due, of a longer stretch the last one", () => {
  // A Wednesday.
  const now = new Date(2026, 5, 17, 15).getTime();
  expect(
    ["2026-07-01", "today", "tomorrow", "Friday", "wednesday", "next week", "2w", "3 days", "2026-08"].map((text) =>
      dueDay(text, now),
    ),
  ).toEqual([
    "2026-07-01",
    "2026-06-17",
    "2026-06-18",
    "2026-06-19",
    "2026-06-17",
    "2026-06-28",
    "2026-07-01",
    "2026-06-20",
    "2026-08-31",
  ]);
  expect(["", "2026-02-30", "soon"].map((text) => dueDay(text, now))).toEqual([null, null, null]);
});
