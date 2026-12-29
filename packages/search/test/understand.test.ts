import { describe, expect, it } from "vitest";
import { FILTER_FIELDS, parseQuery, type UnderstandContext, understand } from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

const known =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name.toLowerCase()) ? [`id_${name}`] : [];
const context: UnderstandContext = {
  me: "usr_me",
  now: new Date(2026, 5, 17, 15).getTime(),
  resolve: {
    user: known("maya", "maya chen"),
    project: known("shop", "hel", "web app"),
    label: known("frontend", "needs design"),
    customer: known("acme"),
    agent: known("claude", "claude code"),
  },
};

describe("understand", () => {
  it.each([
    ["my urgent bugs", "is:mine priority:urgent type:bug", "Bugs: assigned to you, urgent priority"],
    [
      "unassigned issues in shop from last week",
      "is:unassigned project:shop created:last_week",
      "Issues: unassigned, in shop, created last week",
    ],
    ["failed executions today", "state:failed finished:today", "Executions: failed, finished today"],
    [
      "feedback about checkout from enterprise customers",
      "plan:enterprise checkout",
      'Feedback: from customers on the enterprise plan, mentioning "checkout"',
    ],
    [
      "show me all open issues assigned to Maya Chen",
      'is:open assignee:"maya chen"',
      "Issues: open, assigned to maya chen",
    ],
    [
      "high priority bugs in the last 14 days",
      "priority:high created:14d type:bug",
      "Bugs: high priority, created in the last 14 days",
    ],
    ["maya's tickets due this week", "assignee:maya due:this_week", "Issues: assigned to maya, due this week"],
    ["issues updated since monday", "updated:>=monday", "Issues: updated since monday"],
    ["issues older than 30 days", "created:<30d", "Issues: created more than 30 days ago"],
    ["shop bugs in progress", "project:shop status:in_progress type:bug", "Bugs: in shop, in progress"],
    ["frontend bugs", "label:frontend type:bug", "Bugs: labelled frontend"],
    ["checkout bugs", "type:bug checkout", 'Bugs: mentioning "checkout"'],
    ["bugs in the web app", 'project:"web app" type:bug', "Bugs: in web app"],
    ["claude runs waiting for review", "agent:claude state:ready", "Executions: run by claude, ready for review"],
    ["my open pull requests", "is:mine is:open", "Pull requests: opened by you, open"],
    ["PRs merged yesterday", "merged:yesterday", "Pull requests: merged yesterday"],
    [
      "feature requests from enterprise customers",
      "plan:enterprise kind:feature",
      "Features: from customers on the enterprise plan",
    ],
    ["feedback from acme with recordings", "customer:acme has:recording", "Feedback: from acme, with a recording"],
    ["feedback about the new dashboard", "new dashboard", 'Feedback: mentioning "new dashboard"'],
    ["enterprise customers", "plan:enterprise", "Customers: on the enterprise plan"],
    ["assigned to me", "is:mine", "Issues: assigned to you"],
    ["urgent unassigned", "priority:urgent is:unassigned", "Issues: urgent priority, unassigned"],
    ["issues from 2026", "created:2026", "Issues: created 2026"],
    ["bugs by maya", "reporter:maya type:bug", "Bugs: reported by maya"],
    ["resolved issues by maya", "status:resolved reporter:maya", "Issues: resolved, reported by maya"],
    [
      "bugs created last week by maya",
      "created:last_week reporter:maya type:bug",
      "Bugs: created last week, reported by maya",
    ],
    ["runs failed by claude", "state:failed agent:claude", "Executions: failed, run by claude"],
  ])("reads %s", (text, query, explanation) => {
    expect(understand(text, context)).toMatchObject({ query, explanation });
  });

  it("says which list the query is for", () => {
    const type = (text: string) => understand(text, context)?.type;
    expect(type("my urgent bugs")).toBe("issue");
    expect(type("failed runs")).toBe("execution");
    expect(type("bugs from enterprise customers")).toBe("feedback");
    expect(type("draft PRs")).toBe("pull_request");
    expect(type("enterprise customers")).toBe("customer");
  });

  it.each([
    "",
    "bugs",
    "issues",
    "checkout",
    "checkout crash",
    "today",
    "urgent",
    "create issue",
    "fix bugs",
    "new issue",
    "issue 1234",
    "how do I invite my team",
    "bugs that are not urgent",
    "issues not assigned to me",
    "urgent or high priority bugs",
    "urgent high priority bugs",
    "bugs without a reason that annoys me",
    "issues assigned to bob",
    "issues in atlantis",
    "feedback from angry customers",
    "executions from enterprise customers",
    "constructor bugs toString __proto__",
    "is:open bugs",
    "the page is blank when I open my issues",
    `bugs ${"very ".repeat(40)}urgent`,
    // Who did it is not who reported it.
    "resolved by maya",
    "issues resolved by maya",
    "bugs closed last week by maya",
    "issues reopened by maya",
    "PRs merged by maya",
    "pull requests approved by maya",
    "runs approved by maya",
    "runs canceled by claude",
    "feedback dismissed by acme",
  ])("does not guess at %j", (text) => {
    expect(understand(text, context)).toBeNull();
  });

  it("copes with any text", () => {
    const random = randomizer(6);
    for (let round = 0; round < 3000; round++) {
      expect(() => understand(`${randomText(random, 6)} bugs ${randomText(random, 6)}`, context)).not.toThrow();
    }
  });

  it("only writes queries that the grammar reads back in full", () => {
    const random = randomizer(8);
    const words = (
      "my open urgent high priority bugs issues feedback executions runs customers in shop from last week today since " +
      "monday before after older than 30 days about checkout by maya claude with recordings failed unassigned due next " +
      "the enterprise merged prs assigned to me labelled frontend constructor updated 2026 not and"
    ).split(" ");
    let understood = 0;
    for (let round = 0; round < 20_000; round++) {
      const text = Array.from(
        { length: 1 + Math.floor(random() * 6) },
        () => words[Math.floor(random() * words.length)],
      ).join(" ");
      const result = understand(text, context);
      if (!result) continue;
      understood++;
      const { filters } = parseQuery(result.query);
      const fields = FILTER_FIELDS[result.type].map(({ name }) => name);
      for (const { field } of filters) expect(fields, `${text} -> ${result.query}`).toContain(field);
      expect(result.explanation).toMatch(/^[A-Z][a-z ]+: \S/);
    }
    expect(understood).toBeGreaterThan(200);
  });
});
