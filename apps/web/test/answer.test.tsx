import type { Agent, Execution } from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { forgetUnfinished } from "@/data/unfinished.ts";
import { AnswerPanel } from "@/modules/executions/answer-panel.tsx";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api }));
vi.mock("@/data/access.ts", async (load) => ({ ...(await load<object>()), useCan: () => true, iCan: () => true }));

const asked = {
  id: "exe_1",
  number: 7,
  issueId: "iss_1",
  agentId: "agt_1",
  runnerId: null,
  environment: "local",
  state: "failed",
  failureReason: "needs_answer",
  failureDetail: "Round **up** or down?",
  previousExecutionId: null,
} as Execution;
const edit = (id: string, change: object, collection: "agents" | "executions") =>
  store.addOptimistic(id, [{ collection, id, change }]);

beforeEach(() => {
  api.mockReset();
  edit("agt_1", { id: "agt_1", name: "Claude", kind: "claude_code", enabled: true } as Agent, "agents");
  edit("exe_1", asked, "executions");
});
afterEach(() => {
  cleanup();
  forgetUnfinished();
  queryClient.clear();
  for (const id of ["agt_1", "exe_1", "exe_2"]) store.settle(id);
});
const show = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <AnswerPanel run={asked} />
    </QueryClientProvider>,
  );

it("quotes the agent, sends the answer at once, and points to the run that goes on", async () => {
  let refuse: (error: Error) => void = () => {};
  api.mockImplementation((name: string) =>
    name === "executions.get"
      ? Promise.resolve({ execution: { permissions: {}, limits: {} } })
      : new Promise((_, reject) => {
          refuse = reject;
        }),
  );
  show();
  expect(screen.getByText("up").tagName).toBe("STRONG");
  expect(screen.getByText(/HELIX has not checked them/)).toBeTruthy();
  expect(screen.getByText(/No runner is connected yet/)).toBeTruthy();
  const field = screen.getByLabelText<HTMLTextAreaElement>(/Your answer/);
  fireEvent.change(field, { target: { value: "Up" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(screen.getByRole("status").textContent).toContain("Sending your answer");
  expect(screen.queryByLabelText(/Your answer/)).toBeNull();

  await vi.waitFor(() => expect(api).toHaveBeenCalledWith("executions.dispatch", expect.anything()));
  await act(async () => refuse(new Error("No")));
  expect(screen.getByLabelText<HTMLTextAreaElement>(/Your answer/).value).toBe("Up");

  act(() =>
    edit("exe_2", { ...asked, id: "exe_2", number: 8, state: "queued", previousExecutionId: "exe_1" }, "executions"),
  );
  expect(screen.queryByLabelText(/Your answer/)).toBeNull();
  expect(screen.getByText(/It went on in/).textContent).toContain("run 8");
});
