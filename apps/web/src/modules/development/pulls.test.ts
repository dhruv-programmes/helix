import type { PullRequest, Repository } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { groupPulls, repositoryProblems, TAB_TEST, weeklyActivity } from "./pulls.ts";

const pr = (number: number, change: Partial<PullRequest>) =>
  ({
    id: `pul_${number}`,
    number,
    state: "open",
    review: null,
    mergeRequestedAt: null,
    mergedAt: null,
    updatedAt: `2026-01-0${number}T00:00:00.000Z`,
    ...change,
  }) as PullRequest;

describe("pull requests", () => {
  const pulls = [
    pr(1, {}),
    pr(2, { review: "approved" }),
    pr(3, { review: "approved", mergeRequestedAt: "2026-01-03T00:00:00.000Z" }),
    pr(4, { state: "draft", review: "approved" }),
    pr(5, { review: "changes_requested" }),
    pr(6, {}),
  ];
  it("are grouped by what has to happen next", () => {
    expect(groupPulls(pulls, "open").map((group) => [group.key, group.items.map(({ number }) => number)])).toEqual([
      ["review", [6, 1]],
      ["ready", [2]],
      ["merging", [3]],
      ["changes", [5]],
      ["drafts", [4]],
    ]);
  });
  it("never lose one, whatever its state", () => {
    const shown = groupPulls([...pulls, pr(7, { review: "rejected" })], "open").flatMap((group) => group.items);
    expect(shown).toHaveLength(7);
    expect(pulls.filter(TAB_TEST.review)).toHaveLength(2);
    expect(pulls.filter(TAB_TEST.open)).toHaveLength(6);
  });
  it("are a history once merged", () => {
    const merged = [
      pr(1, { state: "merged", mergedAt: "2026-01-09T00:00:00.000Z" }),
      pr(2, { state: "merged", mergedAt: "2026-01-05T00:00:00.000Z" }),
    ];
    expect(groupPulls(merged, "merged")[0]?.items.map(({ number }) => number)).toEqual([1, 2]);
  });
});

describe("repositories", () => {
  it("count what happened per week", () => {
    const now = Date.parse("2026-02-01T00:00:00.000Z");
    const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
    expect(
      weeklyActivity(
        [{ createdAt: daysAgo(1) }, { createdAt: daysAgo(400) }],
        [{ createdAt: daysAgo(8), mergedAt: daysAgo(2) }],
        3,
        now,
      ),
    ).toEqual([0, 1, 2]);
  });
  it("name what is not set up", () => {
    const repository = (provider: Repository["provider"], config: Partial<Repository["config"]>) =>
      ({ provider, config }) as Repository;
    expect(repositoryProblems(repository("local", { testCommand: "pnpm test" }), undefined)).toEqual([]);
    expect(repositoryProblems(repository("local", {}), undefined)).toHaveLength(1);
    expect(repositoryProblems(repository("github", { lintCommand: "x" }), undefined).map(({ at }) => at)).toEqual([
      "integrations",
      "repository",
    ]);
    expect(
      repositoryProblems(repository("github", { testCommand: "x" }), {
        status: "error",
        lastError: "Bad credentials.",
      }),
    ).toEqual([{ text: "GitHub refuses the connection. Bad credentials.", at: "integrations" }]);
  });
});
