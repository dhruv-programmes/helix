import type { Execution } from "@helix/contracts";
import { expect, it } from "vitest";
import { outcomeOf, recordOf, recordsByAgent } from "./agent-record.ts";

const run = (state: Execution["state"], review: Execution["review"], minutes: number | null, costUsd: number | null) =>
  ({
    state,
    review,
    createdAt: `2026-01-01T0${minutes ?? 0}:00:00.000Z`,
    startedAt: "2026-01-01T10:00:00.000Z",
    finishedAt: minutes === null ? null : `2026-01-01T10:0${minutes}:00.000Z`,
    usage: { costUsd },
  }) as Execution;

it("counts what people and HELIX decided, not what the agent said", () => {
  const record = recordOf([
    run("completed", "approved", 2, 1),
    run("completed", "changes_requested", 4, null),
    run("failed", null, 9, 0.5),
    run("ready", null, 3, null),
    run("running", null, null, null),
    run("canceled", null, 8, null),
  ]);
  expect(record.counts).toMatchObject({ approved: 1, sent_back: 1, failed: 1, waiting: 1, working: 1, canceled: 1 });
  expect(record.decided).toBe(3);
  expect(record.typicalMs).toBe(4 * 60_000);
  expect(record.costUsd).toBe(1.5);
});

it("does not turn a missing cost into zero", () => {
  expect(recordOf([run("completed", "approved", 1, null)]).costUsd).toBeNull();
  expect(recordOf([])).toMatchObject({ decided: 0, typicalMs: null, costUsd: null });
});

it("calls a finished run without a review waiting", () => {
  expect(outcomeOf({ state: "ready", review: null })).toBe("waiting");
});

it("keeps a record for each agent, the busiest first", () => {
  const by = (agentId: string, review: Execution["review"]) => ({ ...run("completed", review, 1, null), agentId });
  const records = recordsByAgent([by("a", "approved"), by("b", "approved"), by("b", "rejected")]);
  expect(records.map(({ agentId, record }) => [agentId, record.runs.length, record.counts.approved])).toEqual([
    ["b", 2, 1],
    ["a", 1, 1],
  ]);
});

it("does not call a run working while nobody works on it", () => {
  expect(outcomeOf({ state: "verifying", review: null })).toBe("working");
  expect(outcomeOf({ state: "paused", review: null })).toBe("paused");
  expect(outcomeOf({ state: "queued", review: null })).toBe("queued");
  expect(recordOf([run("queued", null, null, null), run("paused", null, null, null)]).counts.working).toBe(0);
});
