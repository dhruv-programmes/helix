import { CHECK_INTERRUPTED, type Verification } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { openQuestions, proofOf, runTime } from "./proof.ts";

const record = (id: string, level: Verification["level"], status: Verification["status"], headSha: string | null) =>
  ({ id, level, status, headSha }) as Verification;
const proposal = (evidence: Record<string, string>, filesChanged = 2) =>
  ({ evidence, headSha: "new", filesChanged }) as never;

describe("proofOf", () => {
  it("lists every level, also those nobody has shown", () => {
    const levels = proofOf(proposal({}), []);
    expect(levels).toHaveLength(6);
    expect(levels.every((level) => level.status === null && level.latest === null)).toBe(true);
  });
  it("lets the newest record count, and keeps the others", () => {
    const tests = proofOf(proposal({}), [
      record("1", "automated_tests", "failed", "new"),
      record("2", "automated_tests", "passed", "new"),
    ])[1];
    expect(tests).toMatchObject({ status: "passed", latest: { id: "2" }, earlier: [{ id: "1" }] });
  });
  it("shows HELIX and GitHub side by side when they disagree, and counts the worse", () => {
    const by = (id: string, source: string, status: Verification["status"]) =>
      ({ ...record(id, "independent", status, "new"), source }) as Verification;
    const records = [by("1", "runner", "skipped"), by("2", "runner", "failed"), by("3", "github", "passed")];
    expect(proofOf(proposal({ independent: "failed" }), records)[2]).toMatchObject({
      status: "failed",
      latest: { id: "2" },
      beside: [{ id: "3" }],
      earlier: [{ id: "1" }],
    });
  });
  it("does not let a result for another commit pass", () => {
    const levels = proofOf(proposal({}), [
      record("1", "independent", "passed", "old"),
      record("2", "human_approval", "passed", "new"),
    ]);
    expect(levels[2]?.status).toBe("stale");
    expect(levels[3]?.status).toBe("passed");
  });
});

describe("openQuestions", () => {
  it("is empty only when both of HELIX's checks passed", () => {
    expect(openQuestions(proposal({ automated_tests: "passed", independent: "passed" }))).toEqual([]);
    expect(openQuestions(proposal({ agent_report: "passed" }))).toEqual([
      "Automated tests did not run",
      "Checks in a clean checkout did not run",
    ]);
    expect(openQuestions(proposal({ automated_tests: "skipped", independent: "failed" }))).toEqual([
      "Automated tests were skipped",
      "Checks in a clean checkout failed",
    ]);
  });
  it("lets the clean checkout make up for tests that a lost runner cut short, and for nothing else", () => {
    const says = (tests: Partial<Verification>, clean: Partial<Verification> = {}) => {
      const made = [
        { ...record("1", "automated_tests", "skipped", "new"), source: "runner", summary: CHECK_INTERRUPTED, ...tests },
        {
          ...record("2", "independent", "passed", "new"),
          source: "runner",
          summary: "",
          checks: [{ status: "passed", exitCode: 0 }],
          ...clean,
        },
      ] as Verification[];
      const evidence = { automated_tests: made[0]?.status ?? "", independent: made[1]?.status ?? "" };
      return openQuestions(proposal(evidence), made);
    };
    expect(says({})).toEqual([]);
    expect(says({ status: "failed" })).toEqual(["Automated tests failed"]);
    expect(says({ summary: "This check was stopped before it finished." })).toEqual(["Automated tests were skipped"]);
    expect(says({ headSha: "old" })).toEqual(["Automated tests were skipped"]);
    expect(says({}, { source: "github" }), "GitHub runs other commands").toEqual(["Automated tests were skipped"]);
    expect(says({}, { status: "failed" })).toHaveLength(2);
    // "Passed" allows for a check that failed before the change too, and for one that did not run.
    for (const open of [
      { status: "failed", exitCode: 1, baseline: "failed" },
      { status: "skipped", exitCode: null },
    ]) {
      const checks = [{ status: "passed", exitCode: 0 }, open] as Verification["checks"];
      expect(says({}, { checks }), open.status).toEqual(["Automated tests were skipped"]);
    }
    expect(says({}, { checks: [] })).toEqual(["Automated tests were skipped"]);
    expect(openQuestions(proposal({ automated_tests: "skipped", independent: "passed" }))).toHaveLength(1);
  });
  it("asks nothing about a run that changed nothing", () => expect(openQuestions(proposal({}, 0))).toEqual([]));
});

it("measures a run until it ends", () => {
  const startedAt = "2026-01-01T10:00:00.000Z";
  const now = Date.parse("2026-01-01T11:00:00.000Z");
  expect(runTime({ startedAt: null, finishedAt: null }, now)).toBeNull();
  expect(runTime({ startedAt, finishedAt: null }, now)).toBe(3_600_000);
  expect(runTime({ startedAt, finishedAt: "2026-01-01T10:05:00.000Z" }, now)).toBe(300_000);
});
