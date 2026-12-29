import type { Execution, PullRequest, Verification } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { basedSince, mergedSince, mergeStep } from "./merging.ts";

const pr = (change: Partial<PullRequest> = {}) =>
  ({
    state: "open",
    provider: "local",
    review: "approved",
    headSha: "abc",
    headBranch: "helix/pay-1",
    mergeRequestedAt: null,
    checks: null,
    ...change,
  }) as PullRequest;
const run = (evidence: Partial<Execution["evidence"]> = {}, change: Partial<Execution> = {}) =>
  ({
    number: 3,
    runnerId: "run_1",
    state: "completed",
    headSha: "abc",
    evidence: { automated_tests: "passed", independent: "passed", ...evidence },
    ...change,
  }) as unknown as Execution;
const runner = { name: "Mac mini", online: true };

describe("whether a pull request can be merged", () => {
  it("allows an approved change, and says what to think about", () => {
    expect(mergeStep(pr(), run(), runner)).toEqual({ kind: "ready", warnings: [] });
    expect(mergeStep(pr(), run({ independent: "failed" }), { ...runner, online: false })).toEqual({
      kind: "ready",
      warnings: [
        "HELIX's own checks failed on this change",
        "Mac mini is offline, so the merge waits until it connects",
      ],
    });
    expect(mergeStep(pr({ provider: "github", checks: "running" }), undefined, undefined)).toEqual({
      kind: "ready",
      warnings: ["checks on GitHub have not finished"],
    });
  });
  it("does not blame HELIX for what failed on GitHub", () => {
    const github = pr({ provider: "github", checks: "failed" });
    const failed = run({ independent: "failed" });
    const by = (...results: [string, string][]) =>
      results.map(([source, status]) => ({ level: "independent", source, status }) as Verification);
    const own = "HELIX's own checks failed on this change";
    const theirs = "checks on GitHub failed";
    const says = (records?: Verification[], of = failed) => mergeStep(github, of, undefined, [], records);
    expect(says()).toEqual({ kind: "ready", warnings: [theirs] });
    expect(says(by(["runner", "passed"], ["github", "failed"]))).toEqual({ kind: "ready", warnings: [theirs] });
    expect(says(by(["runner", "failed"], ["github", "failed"]))).toEqual({ kind: "ready", warnings: [own, theirs] });
    expect(says(undefined, run({ automated_tests: "failed", independent: "failed" }))).toEqual({
      kind: "ready",
      warnings: [own, theirs],
    });
  });
  it("says when HELIX has checked nothing", () => {
    const none = { kind: "ready", warnings: ["HELIX's own checks did not run on this change"] };
    expect(mergeStep(pr(), run({ automated_tests: "skipped", independent: "skipped" }), runner)).toEqual(none);
    expect(mergeStep(pr(), run({ automated_tests: null, independent: null }), runner)).toEqual(none);
    expect(mergeStep(pr(), run({ automated_tests: "skipped" }), runner)).toEqual({ kind: "ready", warnings: [] });
    expect(mergeStep(pr(), run({ independent: "running" }), runner)).toEqual({
      kind: "ready",
      warnings: ["HELIX's own checks have not finished"],
    });
  });
  it("names what is in the way, and where to go", () => {
    expect(mergeStep(pr({ review: null }), run({}, { state: "ready" }), runner)).toMatchObject({ next: "review" });
    expect(mergeStep(pr({ review: null }), run(), runner)).toMatchObject({ kind: "blocked", next: "run" });
    expect(mergeStep(pr({ review: null, provider: "github" }), undefined, undefined)).toMatchObject({ next: "github" });
    expect(mergeStep(pr({ state: "draft" }), run(), runner)).toMatchObject({ kind: "blocked", next: "ready" });
    expect(mergeStep(pr({ state: "closed" }), run(), runner)).toMatchObject({ kind: "blocked" });
    expect(mergeStep(pr(), undefined, undefined)).toMatchObject({ kind: "blocked" });
    expect(mergeStep(pr(), run(), undefined)).toMatchObject({ kind: "blocked" });
  });
  it("sends people to where the commit can still be decided about", () => {
    const github = (change: Partial<PullRequest>) => pr({ provider: "github", review: null, ...change });
    expect(mergeStep(github({ headSha: "def" }), run({}, { state: "ready" }), runner)).toEqual({
      kind: "blocked",
      reason: "Nobody has approved this commit yet. It is not from run 3, so review it on GitHub.",
      next: "github",
    });
    expect(mergeStep(github({}), run({}, { state: "ready" }), runner)).toMatchObject({ next: "review" });
    const asked = github({ review: "changes_requested", changesRequestedBy: ["ana", "ben"] });
    expect(mergeStep(asked, run(), runner)).toEqual({
      kind: "blocked",
      reason: "ana and ben asked for changes on GitHub.",
      next: "send_back",
    });
    expect(mergeStep(asked, undefined, undefined)).toMatchObject({ next: "github" });
    // Approved in HELIX afterwards. Whoever merges is told all the same.
    expect(mergeStep({ ...asked, review: "approved" }, run(), runner)).toEqual({
      kind: "ready",
      warnings: ["ana and ben asked for changes on GitHub and have not approved since"],
    });
  });
  it("waits for the runner, and is only done when the merge is recorded", () => {
    const at = "2026-01-01T00:00:00.000Z";
    expect(mergeStep(pr({ mergeRequestedAt: at }), run(), { ...runner, online: false })).toEqual({
      kind: "waiting",
      since: at,
      runner: "Mac mini",
      online: false,
    });
    expect(mergeStep(pr({ state: "merged", mergeRequestedAt: at }), run(), runner)).toEqual({ kind: "done" });
  });
});

describe("a base branch that moved since the checks ran", () => {
  const at = (hour: number) => `2026-12-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const mine = pr({ id: "pul_1", number: 1, repositoryId: "rep_1", baseBranch: "main" });
  const other = (number: number, change: Partial<PullRequest> = {}) =>
    ({ ...mine, id: `pul_${number}`, number, state: "merged", mergedAt: at(12), ...change }) as PullRequest;
  const since = (...all: PullRequest[]) => mergedSince(mine, at(10), [mine, ...all]);

  it("counts what was merged into the same branch after the run started", () => {
    expect(since(other(2), other(3))).toEqual([3, 2]);
    expect(
      since(
        other(2, { mergedAt: at(9) }),
        other(3, { mergedAt: null, state: "open" }),
        other(4, { baseBranch: "next" }),
        other(5, { repositoryId: "rep_2" }),
      ),
    ).toEqual([]);
    expect(mergedSince(mine, null, [other(2)])).toEqual([]);
  });
  it("counts from the first run on the same base when this one is a follow-up", () => {
    const made = (id: string, hour: number, baseSha: string | null, previousExecutionId: string | null) => ({
      id,
      startedAt: at(hour),
      baseSha,
      previousExecutionId,
    });
    const runs = [made("a", 6, "old", null), made("b", 8, "base", "a"), made("c", 10, "base", "b")];
    const from = (id: string) =>
      basedSince(
        runs.find((one) => one.id === id),
        (before) => runs.find((one) => one.id === before),
      );
    expect(from("c")).toBe(at(8));
    expect(mergedSince(mine, from("c"), [other(8, { mergedAt: at(9) })])).toEqual([8]);
    expect(from("b"), "another base").toBe(at(8));
    expect(basedSince(undefined, () => undefined)).toBeNull();
    const loop = made("x", 9, "base", "x");
    expect(basedSince(loop, () => loop)).toBe(at(9));
  });
  it("says so before merging, and leaves GitHub to its own rules", () => {
    expect(mergeStep(mine, run(), runner, [2])).toEqual({
      kind: "ready",
      warnings: ["main has changed since this was checked (#2 was merged), and HELIX has not tested the two together"],
    });
    expect(mergeStep(pr({ provider: "github" }), undefined, undefined, [2])).toEqual({ kind: "ready", warnings: [] });
  });
});
