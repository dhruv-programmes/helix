import type { Agent, Execution, Runner, SyncCollection } from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRunAgain, useOverlays } from "@/app/dialogs.ts";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { ExecutionDetail } from "@/modules/executions/execution.tsx";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api }));
vi.mock("@/data/access.ts", async (load) => ({ ...(await load<object>()), useCan: () => true, iCan: () => true }));

const left = {
  id: "exe_1",
  number: 7,
  issueId: "iss_1",
  agentId: "agt_1",
  createdBy: { type: "system", id: null },
  runnerId: "run_1",
  environment: "local",
  state: "failed",
  failureReason: "timeout",
  failureDetail: "The agent was stopped after 30 minutes.",
  headSha: "a".repeat(40),
  filesChanged: 2,
  additions: 3,
  deletions: 1,
  flags: [],
  evidence: {},
  usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
  previousExecutionId: null,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
} as unknown as Execution;
const put = (collection: SyncCollection, row: { id: string }) =>
  store.addOptimistic(row.id, [{ collection, id: row.id, change: row }]);

beforeEach(() => {
  api.mockReset().mockImplementation(() => new Promise(() => {}));
  put("agents", { id: "agt_1", name: "Claude", kind: "claude_code", enabled: true } as Agent);
  put("runners", { id: "run_1", environment: "local" } as Runner);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  for (const id of ["agt_1", "run_1", "exe_1", "exe_0"]) store.settle(id);
  window.history.replaceState(null, "", "/");
  useSession.setState({ connection: "connecting" });
  vi.unstubAllGlobals();
});
const show = (run: Execution) => {
  put("executions", run);
  render(
    <QueryClientProvider client={queryClient}>
      <ExecutionDetail id="exe_1" />
    </QueryClientProvider>,
  );
};

it("offers to go on from what a run left, next to starting over, and nothing to approve", () => {
  show(left);
  expect(screen.getByRole("button", { name: "Continue from this work" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start over" })).toBeTruthy();
  expect(screen.getByText(/, unfinished/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Approve|Verify again/ })).toBeNull();
});

it("offers to go on from what was sent back when the run after it broke down", () => {
  const sentBack = { ...left, id: "exe_0", number: 6, state: "completed", failureReason: null } as Execution;
  put("executions", { ...sentBack, review: "changes_requested" } as Execution);
  show({ ...left, headSha: null, filesChanged: 0, failureReason: "agent_error", previousExecutionId: "exe_0" });
  expect(screen.getByRole("button", { name: "Continue from run 6" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
});

it("offers only another attempt when nothing was left", () => {
  show({ ...left, headSha: null, filesChanged: 0 });
  expect(screen.queryByRole("button", { name: "Continue from this work" })).toBeNull();
  expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
});

it("shows why a run is paused", () => {
  const currentActivity = "The runner was stopped. The run goes on once it is back.";
  show({ ...left, state: "paused", failureReason: null, headSha: null, filesChanged: 0, currentActivity });
  expect(screen.getByRole("status").textContent).toBe(currentActivity);
});

it("starts over only where there is work to leave behind", () => {
  openRunAgain(left);
  expect(useOverlays.getState().resolve).toEqual({ issueId: "iss_1", previousExecutionId: "exe_1", startOver: true });
  openRunAgain({ ...left, headSha: null, filesChanged: 0 });
  expect(useOverlays.getState().resolve).toEqual({ issueId: "iss_1", previousExecutionId: "exe_1" });
  useOverlays.setState({ resolve: null });
});

it("opens on the evidence of a run that finished since this device last heard of it, and then stays where it is", () => {
  const shown = () => screen.getByRole("tab", { selected: true }).textContent;
  const change = (state: Execution["state"]) =>
    act(() => put("executions", { ...left, state, failureReason: null } as Execution));
  // A run that works streams its log.
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
  show({ ...left, state: "running", failureReason: null });
  expect(shown()).toBe("Work log");
  change("ready");
  expect(shown()).toBe("Evidence");
  act(() => useSession.setState({ connection: "live" }));
  change("running");
  expect(shown(), "nobody is moved while they read").toBe("Evidence");
});
