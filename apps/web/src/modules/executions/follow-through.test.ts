import type { Activity, Comment } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import {
  afterConflict,
  countLineComments,
  lastDeliveryFailure,
  lastMergeFailure,
  mergeCommand,
} from "./follow-through.ts";

const entry = (minute: number, verb: string, data: object = {}) =>
  ({ verb, data, createdAt: `2026-01-01T00:0${minute}:00.000Z` }) as Activity;

describe("why a step after approval failed", () => {
  it("shows the newest failed merge, with what is in the way", () => {
    const problem = { kind: "checked_out", path: "/srv/shop" };
    expect(lastMergeFailure([])).toBeNull();
    expect(
      lastMergeFailure([
        entry(2, "pull_request.merge_failed", { detail: "Checked out", problem }),
        entry(1, "pull_request.merge_failed", { detail: "Older" }),
        entry(3, "execution.branch_pushed"),
      ]),
    ).toEqual({ at: "2026-01-01T00:02:00.000Z", detail: "Checked out", problem });
  });
  it("still shows the words when the rest is not understood", () =>
    expect(
      lastMergeFailure([entry(1, "pull_request.merge_failed", { detail: "No", problem: { kind: "new" } })]),
    ).toEqual({ at: "2026-01-01T00:01:00.000Z", detail: "No", problem: null }));
  it("forgets a failed push once one has worked, but not a pull request that failed after it", () => {
    const pushFailed = entry(1, "execution.push_failed", { detail: "Hung up" });
    const pushed = entry(2, "execution.branch_pushed");
    expect(lastDeliveryFailure([pushFailed])?.detail).toBe("Hung up");
    expect(lastDeliveryFailure([pushed, pushFailed])).toBeNull();
    const refused = entry(3, "pull_request.open_failed", { detail: "Forbidden" });
    expect(lastDeliveryFailure([refused, pushed, pushFailed])?.detail).toBe("Forbidden");
  });
});

it("gives a command in which the shell replaces and runs nothing", () => {
  expect(mergeCommand("C:\\My code\\$shop", "helix/shop-1")).toBe("git -C 'C:\\My code\\$shop' merge 'helix/shop-1'");
  expect(mergeCommand("/srv/$shop/`id`", "helix/$(id)")).toBe("git -C '/srv/$shop/`id`' merge 'helix/$(id)'");
  expect(mergeCommand("/srv/it's", "a")).toBe("git -C '/srv/it'\\''s' merge 'a'");
  expect(mergeCommand("C:/it's", "a")).toBe("git -C 'C:/it''s' merge 'a'");
});

it("tells the next agent where the approved change is", () => {
  const text = afterConflict(
    { number: 4 },
    { headBranch: "helix/shop-1", headSha: "a".repeat(40), baseBranch: "main" },
  );
  expect(text).toContain("branch helix/shop-1, commit aaaaaaaaaa.");
  expect(text).toContain("on top of the current main");
});

it("counts the comments that go to the agent: open, and on a line", () => {
  const anchor = { path: "a.ts", line: 1, side: "new", sha: "a" };
  const comments = [
    { anchor, resolvedAt: null },
    { anchor, resolvedAt: "2026-01-01T00:00:00.000Z" },
    { anchor: null, resolvedAt: null },
  ] as Comment[];
  expect(countLineComments(comments)).toBe(1);
  expect(countLineComments(undefined)).toBe(0);
});
