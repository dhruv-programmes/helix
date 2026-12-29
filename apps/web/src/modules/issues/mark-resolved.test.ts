import type { EvidenceStatus, Execution } from "@helix/contracts";
import { expect, it } from "vitest";
import { confirmedRun } from "./mark-resolved.tsx";

const run = (number: number, confirmed: EvidenceStatus | null, state: Execution["state"] = "completed") =>
  ({ number, state, evidence: { confirmed_resolution: confirmed } }) as Execution;

it("finds the run whose result was confirmed last", () => {
  expect(confirmedRun([run(3, null, "canceled"), run(2, "passed"), run(1, "failed")], 0)?.number).toBe(2);
});

it("offers nothing while the question is open", () => {
  expect(confirmedRun([], 0)).toBeUndefined();
  expect(confirmedRun([run(1, null)], 0)).toBeUndefined();
  expect(confirmedRun([run(2, "failed"), run(1, "passed")], 0), "it still happens").toBeUndefined();
  expect(confirmedRun([run(2, null, "running"), run(1, "passed")], 0), "someone is at it again").toBeUndefined();
  expect(confirmedRun([run(2, null, "ready"), run(1, "passed")], 0), "another change waits").toBeUndefined();
  expect(confirmedRun([run(1, "passed")], 1), "the issue came back").toBeUndefined();
});
