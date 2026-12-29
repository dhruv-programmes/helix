import type { Diagnostic, EnvironmentInfo, Feedback } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { backSince, candidateReports, isSameError, resolvedBefore, standingOf, tally } from "./error-state.ts";

const error = { ignoredAt: null, issueId: "iss_1", lastSeenAt: "2026-05-10T00:00:00.000Z" };
describe("where an error stands", () => {
  it("follows its issue", () => {
    expect(standingOf({ ...error, issueId: null }, undefined)).toBe("new");
    expect(standingOf(error, { status: "in_progress", resolvedAt: null })).toBe("open");
    expect(standingOf(error, { status: "closed", resolvedAt: null })).toBe("declined");
    expect(standingOf(error, { status: "resolved", resolvedAt: "2026-05-11T00:00:00.000Z" })).toBe("quiet");
    expect(standingOf(error, { status: "resolved", resolvedAt: "2026-05-09T00:00:00.000Z" })).toBe("again");
  });
  it("claims nothing about an issue that is not there", () => {
    expect(standingOf(error, undefined)).toBe("open");
  });
  it("is ignored before anything else", () => {
    expect(standingOf({ ...error, ignoredAt: "2026-05-01T00:00:00.000Z" }, undefined)).toBe("ignored");
  });
});

describe("coming back", () => {
  const change = (to: string, createdAt: string) => ({ verb: "issue.status_changed", data: { to }, createdAt });
  it("is measured from the last time the issue was resolved", () => {
    const history = [
      change("in_progress", "2026-05-20"),
      change("resolved", "2026-05-10"),
      change("resolved", "2026-04-02"),
      { verb: "issue.created", data: {}, createdAt: "2026-04-01" },
    ];
    expect(resolvedBefore(history)).toBe("2026-05-10");
    expect(resolvedBefore([change("todo", "2026-05-20")])).toBeNull();
  });
  it("names a day only when every day since the fix is known", () => {
    const daily = [
      { day: "2026-05-09", count: 4 },
      { day: "2026-05-10", count: 1 },
      { day: "2026-05-11", count: 0 },
      { day: "2026-05-12", count: 3 },
    ];
    expect(backSince(daily, "2026-05-10T09:00:00.000Z")).toBe("2026-05-12");
    expect(backSince(daily, "2026-05-01T09:00:00.000Z")).toBeNull();
    expect(backSince(daily, "2026-05-12T09:00:00.000Z")).toBeNull();
  });
});

const exception = (message: string, stack: string | null): Diagnostic => ({
  id: "dgn_1",
  kind: "exception",
  level: "error",
  message,
  data: { stack },
  at: "2026-05-10T00:00:00.000Z",
  offsetMs: 0,
});
describe("recognising the error in a report", () => {
  const group = { title: "TypeError: x is undefined", culprit: "pay (/assets/pay.js)" };
  const stack = "TypeError: x is undefined\n    at pay (https://shop.test/assets/pay-3f9a1c2b.js:1:2)";
  it("needs the same message at the same place", () => {
    expect(isSameError(exception("TypeError: x is undefined", stack), group)).toBe(true);
    expect(isSameError(exception("TypeError: y is undefined", stack), group)).toBe(false);
    expect(isSameError(exception("TypeError: x is undefined", stack.replace("pay (", "load (")), group)).toBe(false);
    expect(isSameError(exception("TypeError: x is undefined", null), group)).toBe(false);
    expect(isSameError({ ...exception("TypeError: x is undefined", stack), kind: "console" }, group)).toBe(false);
  });
  it("knows that long messages are cut", () => {
    const cut = { title: "TypeError: x is…", culprit: null };
    expect(isSameError(exception("TypeError: x is undefined", null), cut)).toBe(true);
  });
  it("looks at the likeliest reports first", () => {
    const report = (id: string, part: Partial<Feedback>) =>
      ({
        id,
        applicationId: "app_1",
        errorCount: 1,
        issueId: null,
        recordingId: null,
        createdAt: "2026-05-05T00:00:00.000Z",
        ...part,
      }) as Feedback;
    const range = {
      applicationId: "app_1",
      issueId: "iss_1",
      firstSeenAt: "2026-05-01T00:00:00.000Z",
      lastSeenAt: "2026-05-10T00:00:00.000Z",
    };
    const reports = [
      report("plain", {}),
      report("recorded", { recordingId: "rec_1" }),
      report("linked", { issueId: "iss_1" }),
      report("early", { createdAt: "2026-04-01T00:00:00.000Z" }),
      report("elsewhere", { applicationId: "app_2" }),
      report("clean", { errorCount: 0 }),
    ];
    expect(candidateReports(range, reports, 10).map((each) => each.id)).toEqual(["linked", "recorded", "plain"]);
    expect(candidateReports(range, reports, 1)).toHaveLength(1);
  });
});

it("counts environments without guessing", () => {
  const infos = [
    { browser: "Safari 26" },
    { browser: "Chrome 143" },
    { browser: "Safari 26" },
    { os: "iOS" },
  ] as unknown as EnvironmentInfo[];
  expect(tally(infos, "browser")).toEqual([
    { value: "Safari 26", count: 2 },
    { value: "Chrome 143", count: 1 },
  ]);
  expect(tally(infos, "release")).toEqual([]);
});
