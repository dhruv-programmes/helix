import { DEFAULT_PREFERENCES, type Feedback, type Issue, type IssueDetail } from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateIssue, updateIssues } from "@/actions/issues.ts";
import { linkFeedback, updateFeedback } from "@/actions/other.ts";
import { CreateIssueDialog } from "@/app/create-issue.tsx";
import { openCreateIssue, useOverlays } from "@/app/dialogs.ts";
import { CommandBar } from "@/commands/bar.tsx";
import { CORE_COMMANDS } from "@/commands/core.tsx";
import { closeCommandBar, openCommandBar, registerCommands } from "@/commands/registry.ts";
import { Toaster } from "@/components/ui/toast.tsx";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { dismissFeedback } from "@/modules/feedback/feedback-actions.ts";

const issue = { id: "iss_1", identifier: "HEL-1", title: "One", status: "todo", closedReason: null } as Issue;
const report = (id: string) => ({ id, status: "new", issueId: null, title: id }) as Feedback;
const project = { id: "prj_1", key: "HEL", name: "Shop", hue: 1, archivedAt: null };
const detailKey = ["issues.get", "iss_1"];
const shown = () => queryClient.getQueryData<IssueDetail>(detailKey)?.description;

MotionGlobalConfig.skipAnimations = true;

type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];
/** Answers a change. Return a status to refuse it. */
let respond: (call: Call) => Promise<unknown> | unknown;
const changes = () => calls.filter((call) => call.method !== "GET");
const refuse = (status = 503) => Object.assign(new Error(), { status });

let stop = () => {};
beforeEach(() => {
  sessionStorage.clear();
  calls = [];
  respond = () => ({});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const call = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : {} };
    calls.push(call);
    const headers = { "content-type": "application/json" };
    if (url.includes("/sync/")) return new Response('{"reset":false,"seq":1,"deltas":[]}', { headers });
    try {
      return new Response(JSON.stringify(await respond(call)), { headers });
    } catch (error) {
      const problem = { error: { code: "internal", message: "Not now" } };
      return new Response(JSON.stringify(problem), { status: (error as { status: number }).status, headers });
    }
  });
  store.load(
    {
      issues: [issue],
      feedback: [report("fbk_1"), report("fbk_2")],
      projects: [project] as never,
      users: [{ id: "usr_1", name: "Ada", role: "owner", active: true }] as never,
    },
    1,
  );
  useSession.setState({
    phase: "ready",
    connection: "live",
    workspace: { id: "wsp_1", name: "Shop" } as never,
    me: { userId: "usr_1", preferences: DEFAULT_PREFERENCES },
  });
  stop = registerCommands(CORE_COMMANDS);
});
afterEach(() => {
  act(() => {
    closeCommandBar();
    useOverlays.setState({ createIssue: null });
  });
  stop();
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("shows a new description at once, and the old one again when it is refused", async () => {
  queryClient.setQueryData(detailKey, { ...issue, description: "Old" });
  let finish = (_: unknown) => {};
  respond = ({ method }) => (method === "PATCH" ? new Promise((resolve) => (finish = resolve)) : { ...issue });
  const saving = updateIssue("iss_1", { description: "New", basedOn: "Old" });
  expect(shown()).toBe("New");
  await vi.waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ description: "New", basedOn: "Old" });
  // An answer to the first must not hide the second, which waits for it.
  const next = updateIssue("iss_1", { description: "Newer", basedOn: "New" });
  respond = () => {
    throw refuse(400);
  };
  finish({ ...issue, description: "New" });
  await saving;
  expect(shown()).toBe("Newer");
  await expect(next).rejects.toThrow("Not now");
  expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(true);
});

it("gives a refused issue back, with what it belongs to", async () => {
  render(
    <>
      <CreateIssueDialog />
      <Toaster />
    </>,
  );
  respond = () => {
    throw refuse(503);
  };
  act(() => openCreateIssue({ feedbackIds: ["fbk_1", "fbk_2"], title: "Broken" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "A long story" } });
  fireEvent.click(screen.getByRole("button", { name: /^Create issue/ }));
  await waitFor(() => screen.getByText("Could not create the issue"));
  expect(changes()[0]?.body).toMatchObject({ description: "A long story", quoteFeedback: true });

  fireEvent.click(screen.getByRole("button", { name: "Open again" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Description").value).toBe("A long story");
  act(() => useOverlays.setState({ createIssue: null }));
  // The message is gone, and the text is not.
  act(() => openCreateIssue());
  expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe("Broken");
  respond = () => ({ ...issue, identifier: "HEL-2" });
  fireEvent.click(screen.getByRole("button", { name: /^Create issue/ }));
  await waitFor(() => screen.getByText("HEL-2 created"));
  expect(changes().at(-1)?.body).toMatchObject({ title: "Broken", feedbackIds: ["fbk_1", "fbk_2"] });
  act(() => openCreateIssue());
  expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe("");
});

it("gives a refused comment from the command bar back", async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <CommandBar />
    </QueryClientProvider>,
  );
  const context = { targets: [{ type: "issue" as const, id: "iss_1" }], path: "/issues" };
  const write = () => act(() => openCommandBar({ commandId: "issue.comment.write", context }));
  write();
  respond = () => {
    throw refuse(400);
  };
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "It happens on Mondays" } });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  await vi.waitFor(() => expect(sessionStorage.length).toBe(1));
  write();
  expect(screen.getByRole<HTMLInputElement>("combobox").value).toBe("It happens on Mondays");
  respond = () => ({});
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  await vi.waitFor(() => expect(changes()).toHaveLength(2));
  expect(sessionStorage.length).toBe(0);
});

it("brings the reason back when closing is what Undo returns to", async () => {
  render(<Toaster />);
  store.load(
    {
      issues: [
        { ...issue, status: "closed", closedReason: "not_a_bug" },
        { ...issue, id: "iss_2" },
      ],
    },
    1,
  );
  updateIssues(["iss_1", "iss_2"], { status: "in_progress" });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await vi.waitFor(() => expect(changes()).toHaveLength(3));
  expect(changes().map((call) => call.body)).toContainEqual({ status: "closed", closedReason: "not_a_bug" });
  expect(changes().map((call) => call.body)).toContainEqual({ status: "todo" });
});

it("writes why a report was dismissed only on those that were", async () => {
  store.load({ feedback: [report("fbk_3"), report("fbk_4")] }, 1);
  respond = ({ url }) => {
    if (url.includes("fbk_4")) throw refuse(409);
    return {};
  };
  await dismissFeedback(["fbk_3", "fbk_4"], "a test");
  await vi.waitFor(() => expect(changes()).toHaveLength(3));
  expect(changes().at(-1)?.body).toMatchObject({ subjectId: "fbk_3", body: "Dismissed: a test" });
});

it("says that reports were dismissed or linked only when they were", async () => {
  render(<Toaster />);
  respond = ({ url }) => {
    if (url.includes("fbk_2")) throw refuse(409);
    return {};
  };
  expect(await updateFeedback(["fbk_1", "fbk_2"], { status: "dismissed" })).toEqual(["fbk_1"]);
  await screen.findByText("1 report dismissed");
  screen.getByText("Could not update the feedback");
  await act(() => linkFeedback(["fbk_2"], "iss_1"));
  expect(screen.queryByText(/linked to/)).toBeNull();
});
