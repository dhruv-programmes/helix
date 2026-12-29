import type { Execution, Runner } from "@helix/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { confirmAction } from "@/components/ui/dialog.tsx";
import { store } from "@/data/store.ts";
import { Runners } from "@/modules/executions/runners.tsx";

vi.mock("@/data/access.ts", async (load) => ({ ...(await load<object>()), useCan: () => true, iCan: () => true }));
const asked: Parameters<typeof confirmAction>[0][] = [];
vi.mock("@/components/ui/dialog.tsx", async (load) => ({
  ...(await load<object>()),
  confirmAction: (question: Parameters<typeof confirmAction>[0]) => void asked.push(question),
}));

const runner = { id: "run_1", name: "Build box", environment: "local", online: false, capabilities: [] };
const ids = ["run_1", "exe_1", "exe_2", "exe_3", "exe_4"];
afterEach(() => {
  cleanup();
  for (const id of ids) store.settle(id);
  asked.length = 0;
});

it.each<[Execution["state"][], string]>([
  [["completed"], "What its runs recorded stays in HELIX."],
  [["running"], "1 run at work there is stopped, and what it has not delivered is lost."],
  [
    ["preparing", "verifying", "ready"],
    "2 runs at work there are stopped, and what they have not delivered is lost. 1 run that waits here can no longer be verified, pushed or resumed, because its commits exist only on that machine.",
  ],
])("says what removing a runner ends when its runs are %j", (states, expected) => {
  store.addOptimistic("run_1", [{ collection: "runners", id: "run_1", change: runner as unknown as Runner }]);
  states.forEach((state, at) => {
    const id = `exe_${at + 1}`;
    const change = { id, number: at, state, runnerId: "run_1" } as Execution;
    store.addOptimistic(id, [{ collection: "executions", id, change }]);
  });
  render(<Runners onAdd={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Build box" }));
  expect(asked[0]?.description).toBe(`Its token stops working at once. ${expected}`);
});
