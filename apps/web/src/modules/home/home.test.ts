import type { Execution, Issue, Notification, PullRequest } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { bandsOf, chosenSections, DEFAULT_ORDER, move, toggle, withHidden } from "./layout.ts";
import {
  activeRuns,
  personalNotifications,
  pressingIssues,
  recentResolutions,
  reviewQueue,
  runsPerDay,
  unsettledFailures,
} from "./queue.ts";
import { lacksAgents, startSteps } from "./start.ts";

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
const issue = (id: string, more: Partial<Issue> = {}) =>
  ({ id, priority: "medium", severity: null, status: "todo", updatedAt: at(1), resolvedAt: null, ...more }) as Issue;
const run = (number: number, more: Partial<Execution> = {}) =>
  ({
    id: `run${number}`,
    number,
    issueId: `issue${number}`,
    state: "ready",
    pullRequestId: null,
    finishedAt: at(number),
    updatedAt: at(number),
    createdAt: at(number),
    ...more,
  }) as Execution;
const pull = (id: string, more: Partial<PullRequest> = {}) =>
  ({ id, state: "open", review: null, issueId: null, updatedAt: at(5), ...more }) as PullRequest;
const lookup =
  (...issues: Issue[]) =>
  (id: string | null) =>
    issues.find((each) => each.id === id);

describe("the review queue", () => {
  it("shows a run and its pull request once", () => {
    const items = reviewQueue([run(1, { pullRequestId: "p1" })], [pull("p1")], lookup());
    expect(items.map((item) => [item.ref.type, item.kind, item.pr?.id])).toEqual([["execution", "review", "p1"]]);
  });
  it("leaves out drafts, finished pull requests and changes that went back", () => {
    const items = reviewQueue(
      [run(1, { state: "completed" })],
      [
        pull("draft", { state: "draft" }),
        pull("merged", { state: "merged" }),
        pull("back", { review: "changes_requested" }),
        pull("approved", { review: "approved" }),
        pull("new"),
      ],
      lookup(),
    );
    expect(items.map((item) => [item.ref.id, item.kind]).sort()).toEqual([
      ["approved", "merge"],
      ["new", "review"],
    ]);
  });
  it("puts the most urgent issue first, then what has waited longest", () => {
    const issues = lookup(issue("issue1"), issue("issue2", { priority: "urgent" }), issue("issue3"));
    expect(reviewQueue([run(3), run(1), run(2)], [], issues).map((item) => item.run?.number)).toEqual([2, 1, 3]);
  });
});

describe("what needs attention", () => {
  it("lists open urgent or critical issues, both first", () => {
    const list = pressingIssues([
      issue("calm"),
      issue("critical", { severity: "critical" }),
      issue("both", { severity: "critical", priority: "urgent" }),
      issue("done", { priority: "urgent", status: "resolved" }),
      issue("urgent", { priority: "urgent" }),
    ]).map((each) => each.id);
    expect(list[0]).toBe("both");
    expect(list.slice(1).sort()).toEqual(["critical", "urgent"]);
  });
  it("forgets a failure once a newer run exists or the issue is closed", () => {
    const failed = { state: "failed" } as const;
    const runs = [
      run(1, { ...failed, issueId: "a" }),
      run(2, { issueId: "a" }),
      run(3, { ...failed, issueId: "b" }),
      run(4, { ...failed, issueId: "c" }),
      run(5, { ...failed, issueId: "gone" }),
    ];
    const issues = lookup(issue("a"), issue("b", { status: "resolved" }), issue("c"));
    expect(unsettledFailures(runs, issues).map((each) => each.number)).toEqual([4]);
  });
  it("puts working agents before paused and queued ones", () => {
    const runs = [run(1, { state: "queued" }), run(2, { state: "paused" }), run(3, { state: "running" }), run(4)];
    expect(activeRuns(runs).map((each) => each.number)).toEqual([3, 2, 1]);
  });
  it("lists resolutions newest first", () => {
    const list = recentResolutions([
      issue("old", { status: "resolved", resolvedAt: at(2) }),
      issue("open"),
      issue("new", { status: "resolved", resolvedAt: at(9) }),
    ]);
    expect(list.map((each) => each.id)).toEqual(["new", "old"]);
  });
  it("keeps unread personal notifications that are not asleep, mentions first", () => {
    const note = (id: string, more: Partial<Notification>) =>
      ({
        id,
        kind: "comment",
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
        createdAt: at(1),
        ...more,
      }) as Notification;
    const list = personalNotifications(
      [
        note("comment", {}),
        note("mention", { kind: "mention" }),
        note("read", { readAt: at(2) }),
        note("asleep", { snoozedUntil: at(20) }),
        note("awake", { snoozedUntil: at(3) }),
        note("system", { kind: "system" }),
      ],
      Date.parse(at(10)),
    );
    expect(list.map((each) => each.id)).toEqual(["mention", "comment", "awake"]);
  });
  it("counts runs by day with today last", () => {
    const now = new Date(2026, 11, 10, 15).getTime();
    const local = (day: number, hour: number) => ({ createdAt: new Date(2026, 11, day, hour).toISOString() });
    expect(runsPerDay([local(10, 1), local(10, 14), local(9, 23), local(2, 9)], 3, now)).toEqual([0, 1, 2]);
  });
});

describe("the sections", () => {
  it("ignores sections it does not know and repeats", () => {
    expect(chosenSections(["reviews", "weather", "reviews", "toString", "activity"])).toEqual(["reviews", "activity"]);
  });
  it("moves within the list and not past its ends", () => {
    expect(move(["reviews", "metrics", "activity"], "activity", -1)).toEqual(["reviews", "activity", "metrics"]);
    expect(move(["reviews", "metrics"], "reviews", -1)).toEqual(["reviews", "metrics"]);
  });
  it("brings a hidden section back to where it belongs", () => {
    const without = toggle(DEFAULT_ORDER, "failures");
    expect(without).not.toContain("failures");
    expect(withHidden(without).at(-1)).toBe("failures");
    expect(toggle(without, "failures")).toEqual(DEFAULT_ORDER);
  });
  it("starts new columns after a section that crosses the page", () => {
    expect(bandsOf(["reviews", "executions", "repositories", "feedback"])).toEqual([
      { kind: "columns", main: ["reviews"], side: ["executions"] },
      { kind: "wide", id: "repositories" },
      { kind: "columns", main: ["feedback"], side: [] },
    ]);
  });
});

describe("the start list", () => {
  const nothing = { projects: [], applications: [], repositories: [], runners: [], agents: [] };
  const done = (facts: Parameters<typeof startSteps>[0]) =>
    startSteps(facts).flatMap((step) => (step.done ? [step.id] : []));
  it("begins with a project, which the application and the repository wait for", () => {
    const steps = startSteps(nothing);
    expect(steps.map((step) => step.done)).toEqual([false, false, false, false, false]);
    expect(steps.map((step) => step.action !== null)).toEqual([true, false, false, true, true]);
  });
  it("ticks off only what works: an application that was heard from, a runner that is online", () => {
    const facts = {
      projects: [{ key: "WEB" }],
      applications: [{ lastEventAt: null }],
      repositories: [{ id: "r" }],
      runners: [{ online: false }],
      agents: [{ id: "a" }],
    };
    expect(done(facts)).toEqual(["project", "repository", "agent"]);
    expect(done({ ...facts, applications: [{ lastEventAt: at(1) }], runners: [{ online: true }] })).toHaveLength(5);
    expect(startSteps(facts)[1]?.action?.href).toBe("/projects/WEB?tab=applications");
  });
  it("stays until there is a runner and an agent", () => {
    const [runners, agents] = [[{ online: false }], [{ id: "a" }]];
    expect(lacksAgents(nothing)).toBe(true);
    expect(lacksAgents({ runners, agents: [] })).toBe(true);
    expect(lacksAgents({ runners: [], agents })).toBe(true);
    expect(lacksAgents({ runners, agents })).toBe(false);
  });
});
