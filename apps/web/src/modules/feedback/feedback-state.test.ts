import type { Issue } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { audienceOf, decidingIssue, nextAfter, outcomeOf, rankMatches, tabOf, titleFrom } from "./feedback-state.ts";

type Facts = Pick<Issue, "id" | "status" | "resolvedAt" | "duplicateOfId">;
const issue = (id: string, status: Issue["status"], more: Partial<Facts> = {}): Facts => ({
  id,
  status,
  resolvedAt: status === "resolved" ? "2026-05-02T10:00:00.000Z" : null,
  duplicateOfId: null,
  ...more,
});
const linked = (notifiedAt: string | null = null) => ({ status: "linked" as const, issueId: "a", notifiedAt });

describe("outcomeOf", () => {
  it("waits as long as the issue is open or unknown", () => {
    expect(outcomeOf(linked(), issue("a", "in_review"))).toBe("waiting");
    expect(outcomeOf(linked(), undefined)).toBe("waiting");
  });
  it("counts as told only when the message came after the fix", () => {
    const fixed = issue("a", "resolved");
    expect(outcomeOf(linked(), fixed)).toBe("fixed");
    expect(outcomeOf(linked("2026-05-01T10:00:00.000Z"), fixed)).toBe("fixed");
    expect(outcomeOf(linked("2026-05-02T10:00:00.000Z"), fixed)).toBe("told");
  });
  it("is declined when the issue was closed without a fix", () => {
    expect(outcomeOf(linked(), issue("a", "closed"))).toBe("declined");
  });
  it("puts a fix without a known sender away, since there is nobody to tell", () => {
    expect(tabOf("fixed", true)).toBe("fixed");
    expect(tabOf("fixed", false)).toBe("closed");
  });
});

describe("decidingIssue", () => {
  const all = [
    issue("a", "closed", { duplicateOfId: "b" }),
    issue("b", "closed", { duplicateOfId: "c" }),
    issue("c", "in_progress"),
    issue("x", "closed", { duplicateOfId: "y" }),
    issue("y", "closed", { duplicateOfId: "x" }),
    issue("z", "closed", { duplicateOfId: "gone" }),
  ];
  const get = (id: string) => all.find((each) => each.id === id);
  it("follows duplicates to the original", () => expect(decidingIssue(get("a"), get)?.id).toBe("c"));
  it("survives two issues that point at each other", () => expect(decidingIssue(get("x"), get)).toBeDefined());
  it("stays where it is when the original is not in memory", () => expect(decidingIssue(get("z"), get)?.id).toBe("z"));
});

describe("nextAfter", () => {
  it("opens what moved into the same place", () => expect(nextAfter(["a", "b", "c"], ["a", "c"], "b")).toBe("c"));
  it("goes back one at the end", () => expect(nextAfter(["a", "b", "c"], ["a", "b"], "c")).toBe("b"));
  it("skips others that left at the same time", () => expect(nextAfter(["a", "b", "c", "d"], ["d"], "b")).toBe("d"));
  it("has nowhere to go when the list is empty", () => expect(nextAfter(["a"], [], "a")).toBeNull());
  it("does nothing while the report is still there", () => expect(nextAfter(["a", "b"], ["b", "a"], "a")).toBeNull());
});

describe("rankMatches", () => {
  it("lets similar reports speak for the issue they are on", () => {
    const { candidates, loose } = rankMatches(
      {
        issues: [
          { issueId: "resolved-lookalike", score: 0.45, reason: "Shares: phone" },
          { issueId: "real", score: 0.38, reason: "Shares: button" },
        ],
        feedback: [
          { feedbackId: "r1", score: 0.42, reason: "" },
          { feedbackId: "r2", score: 0.26, reason: "" },
          { feedbackId: "alone", score: 0.3, reason: "" },
          { feedbackId: "forgotten", score: 0.9, reason: "" },
        ],
      },
      (id) => (id === "forgotten" ? undefined : id === "alone" ? null : "real"),
    );
    expect(candidates.map((each) => each.issueId)).toEqual(["real", "resolved-lookalike"]);
    expect(candidates[0]).toMatchObject({ reason: "Shares: button", reports: ["r1", "r2"] });
    expect(loose).toEqual([{ feedbackId: "alone", score: 0.3 }]);
  });
  it("never claims more than certainty", () => {
    const { candidates } = rankMatches(
      { issues: [{ issueId: "a", score: 0.95, reason: "Same error" }], feedback: [] },
      () => null,
    );
    expect(candidates[0]?.score).toBe(0.95);
    const many = Array.from({ length: 9 }, (_, i) => ({ feedbackId: `f${i}`, score: 0.9, reason: "" }));
    expect(rankMatches({ issues: [], feedback: many }, () => "a").candidates[0]?.score).toBe(1);
  });
});

describe("audienceOf", () => {
  it("sends one email per address and says who is left out", () => {
    const emails: Record<string, string | null> = { ann: "ann@example.com", ann2: "ANN@example.com", bo: null };
    const audience = audienceOf(
      [
        { id: "1", customerId: "ann" },
        { id: "2", customerId: "ann2" },
        { id: "3", customerId: "bo" },
        { id: "4", customerId: null },
      ],
      (id) => emails[id],
    );
    expect(audience).toEqual({ reachable: ["1", "2"], noAddress: ["3"], anonymous: ["4"], people: 1 });
  });
});

describe("titleFrom", () => {
  it("takes the first sentence", () =>
    expect(titleFrom("The button is dead on my phone. I tried twice.")).toBe("The button is dead on my phone"));
  it("takes the whole line when the first sentence says nothing", () =>
    expect(titleFrom("Hi. My invoice is wrong\nThanks")).toBe("Hi. My invoice is wrong"));
});
