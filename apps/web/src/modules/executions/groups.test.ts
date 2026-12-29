import type { Execution } from "@helix/contracts";
import { expect, it } from "vitest";
import { groupRuns } from "./groups.ts";

const run = (id: string, state: Execution["state"], at: string) =>
  ({ id, state, createdAt: at, updatedAt: at }) as Execution;

it("puts what waits for a person first, and the queue in the order it will be worked through", () => {
  const groups = groupRuns([
    run("done", "failed", "2026-01-05"),
    run("late", "queued", "2026-01-04"),
    run("early", "queued", "2026-01-03"),
    run("old", "ready", "2026-01-01"),
    run("new", "ready", "2026-01-02"),
  ]);
  expect(groups.map((group) => [group.key, group.items.map((item) => item.id)])).toEqual([
    ["review", ["new", "old"]],
    ["queued", ["early", "late"]],
    ["finished", ["done"]],
  ]);
});
