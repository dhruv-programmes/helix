import { DEFAULT_PREFERENCES, type Feedback, type Issue } from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "@/app/dialogs.ts";
import { Peek } from "@/app/peek.tsx";
import { CommandBar } from "@/commands/bar.tsx";
import { ContextMenuHost } from "@/commands/context-menu.tsx";
import { CORE_COMMANDS } from "@/commands/core.tsx";
import { startShortcuts } from "@/commands/keys.ts";
import {
  type Command,
  closeCommandBar,
  commandTitle,
  openCommandBar,
  registerCommands,
  useTargets,
} from "@/commands/registry.ts";
import { ConfirmHost, confirmAction, Dialog } from "@/components/ui/dialog.tsx";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { calendarDay } from "@/lib/format.ts";

const time = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
const issue = (n: number, more: Partial<Issue> = {}) =>
  ({
    id: `iss_${n}`,
    number: n,
    identifier: `HEL-${n}`,
    title: `Issue number ${n}`,
    excerpt: "",
    type: "bug",
    status: "todo",
    priority: "none",
    projectId: "prj_1",
    labelIds: [],
    reporter: { type: "user", id: "usr_1", name: "Ada" },
    createdAt: time(1),
    updatedAt: time(n),
    ...more,
  }) as Issue;

function Page({ children }: { children?: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <textarea aria-label="Comment" />
      <div data-row="iss_1" data-cursor="true">
        <a href="/issues/HEL-1" data-row-link="" data-obj="issue:iss_1">
          The row
        </a>
      </div>
      <button type="button">Behind</button>
      <CommandBar />
      <ContextMenuHost />
      <ConfirmHost />
      {children}
    </QueryClientProvider>
  );
}
const comment = () => screen.getByLabelText("Comment");
const row = () => screen.getByText("The row", { selector: "a" });
const bar = () => screen.queryByRole("combobox");
const key = (name: string, options: object = {}) =>
  fireEvent.keyDown(document.activeElement as Element, { key: name, ...options });
const open = (options: Parameters<typeof openCommandBar>[0]) => act(() => openCommandBar(options));
const here = { targets: [{ type: "issue" as const, id: "iss_1" }], path: "/issues" };

let stops: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response('{"hits":[]}', { headers: { "content-type": "application/json" } }));
  store.load({ issues: [issue(1), issue(2, { priority: "urgent" }), issue(3, { priority: "urgent" })] }, 1);
  store.load(
    {
      issues: [...store.all("issues")],
      users: [{ id: "usr_1", name: "Ada", role: "owner", active: true }] as never,
    },
    1,
  );
  useSession.setState({ phase: "ready", me: { userId: "usr_1", preferences: DEFAULT_PREFERENCES } });
  useTargets.setState({ selection: [], cursor: { type: "issue", id: "iss_1" }, page: null });
  stops = [registerCommands(CORE_COMMANDS), startShortcuts()];
});
afterEach(async () => {
  for (const stop of stops) stop();
  act(() => {
    closeCommandBar();
    useOverlays.setState({ createIssue: null, resolve: null, shortcuts: false, peek: null });
  });
  cleanup();
  vi.unstubAllGlobals();
});

it("the command bar gives the keyboard back to the comment being written", () => {
  render(<Page />);
  comment().focus();
  open({ context: here });
  expect(document.activeElement).toBe(bar());
  // Through a question and back.
  open({ commandId: "issue.status", context: here });
  key("Escape");
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(comment());
});

it("Tab and a click on its text leave the command bar working", () => {
  render(<Page />);
  row().focus();
  open({ commandId: "issue.status", context: here });
  expect(key("Tab")).toBe(false);
  expect(document.activeElement).toBe(bar());
  const dialog = screen.getByRole("dialog");
  // Text was selected in it, so the focus is on the bar itself.
  dialog.focus();
  key("ArrowDown");
  expect(document.activeElement).toBe(bar());
  dialog.focus();
  key("Escape");
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(row());
});

it("a search made only of filters lists what they let through, the last changed first", () => {
  render(<Page />);
  open({ initialQuery: "is:open priority:urgent", context: { targets: [], path: "/" } });
  const found = within(screen.getByRole("group", { name: "Issues" })).getAllByRole("option");
  expect(found.map((option) => option.textContent)).toEqual([
    expect.stringContaining("Issue number 3"),
    expect.stringContaining("Issue number 2"),
  ]);
  expect(screen.getByRole("group", { name: "Open as a list" }).textContent).toContain("Show 2 issues");
});

it("a dialog and a confirmation give the keyboard back", async () => {
  const dialog = (isOpen: boolean) => (
    <Page>
      <Dialog open={isOpen} title="A dialog">
        <input aria-label="Field" />
      </Dialog>
    </Page>
  );
  const page = render(dialog(false));
  comment().focus();
  page.rerender(dialog(true));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Field")));
  page.rerender(dialog(false));
  await waitFor(() => expect(document.activeElement).toBe(comment()));

  row().focus();
  act(() => confirmAction({ title: "Delete it?", confirmLabel: "Delete", onConfirm: () => {} }));
  await waitFor(() => expect(screen.getByRole("alertdialog").contains(document.activeElement)).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(row()));
});

it("a dialog keeps the keyboard for itself, also from the keys that work everywhere", async () => {
  render(
    <Page>
      <Dialog open title="A dialog">
        <input aria-label="Field" />
      </Dialog>
    </Page>,
  );
  const field = await screen.findByLabelText("Field");
  await waitFor(() => expect(document.activeElement).toBe(field));
  // Not left to the browser either, whose own use of it is the address bar.
  expect(key("k", { ctrlKey: true })).toBe(false);
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(field);
});

it("the side panel gives the keyboard back to the row when it is closed from inside", async () => {
  render(
    <Page>
      <Peek />
    </Page>,
  );
  row().focus();
  act(() => useOverlays.setState({ peek: { type: "issue", id: "iss_2" } }));
  const close = within(screen.getByRole("complementary")).getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement).toBe(row());
});

it("a dialog opened from the right-click menu keeps the keyboard, and Delete stands apart at the end", async () => {
  function Rename() {
    const isOpen = useOverlays((state) => state.resolve !== null);
    return (
      <Dialog open={isOpen} title="Resolve">
        <input aria-label="Instructions" />
      </Dialog>
    );
  }
  render(
    <Page>
      <Rename />
    </Page>,
  );
  row().focus();
  fireEvent.contextMenu(row(), { clientX: 10, clientY: 10 });
  const menu = await screen.findByRole("menu");
  const items = within(menu).getAllByRole("menuitem");
  expect(items.at(-1)?.textContent).toContain("Delete issue");
  expect(within(menu).getAllByRole("separator").at(-1)?.nextElementSibling).toBe(items.at(-1));
  fireEvent.click(within(menu).getByText("Resolve now"));
  const field = await screen.findByLabelText("Instructions");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(field);
});

it("runs that are only being checked are not canceled", () => {
  const run = (state: string) => ({ id: "exe_1", number: 7, state, issueId: "iss_1" });
  const command = CORE_COMMANDS.find((each) => each.id === "execution.cancel") as Command;
  const context = { targets: [{ type: "execution" as const, id: "exe_1" }], path: "/" };
  render(<Page />);
  store.load({ executions: [run("verifying")] as never }, 2);
  expect(commandTitle(command, context)).toBe("Stop the checks");
  act(() => command.run?.(context));
  expect(screen.getByRole("alertdialog").textContent).toContain("The finished proposal stays");
  expect(screen.getByRole("alertdialog").textContent).not.toContain("discarded");
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  store.load({ executions: [run("running")] as never }, 3);
  expect(commandTitle(command, context)).toBe("Cancel run");
});

it("only a new report can be dismissed", () => {
  const report = (id: string, status: Feedback["status"]) => ({ id, status, title: id, issueId: null }) as Feedback;
  store.load({ feedback: [report("new", "new"), report("linked", "linked")] }, 2);
  const dismiss = CORE_COMMANDS.find((each) => each.id === "feedback.dismiss");
  const on = (...ids: string[]) => dismiss?.when?.({ targets: ids.map((id) => ({ type: "feedback", id })), path: "/" });
  store.load(
    { feedback: [...store.all("feedback")], users: [{ id: "usr_1", role: "owner", active: true }] as never },
    3,
  );
  expect([on("new"), on("linked"), on("new", "linked")]).toEqual([true, false, false]);
});

describe("the due date", () => {
  const options = () => screen.getAllByRole("option").map((option) => option.textContent ?? "");
  const type = (text: string) => fireEvent.change(bar() as Element, { target: { value: text } });
  const due = () => store.get("issues", "iss_1")?.dueDate;

  it("is found, set to a day that is typed, and removed", async () => {
    render(<Page />);
    open({ context: here });
    type("due date");
    expect(options()[0]).toContain("Set due date");
    key("Enter");
    expect(options().at(-1)).toContain("No due date");
    expect(options().some((text) => text.startsWith("Tomorrow"))).toBe(true);
    type("2031-05-01");
    await waitFor(() => expect(options()).toHaveLength(1));
    key("Enter");
    expect(due()).toBe("2031-05-01T00:00:00.000Z");

    open({ commandId: "issue.dueDate", context: here });
    // The day it has now is on the list as well.
    const day = calendarDay("2031-05-01T00:00:00.000Z");
    expect(options().find((text) => text.startsWith(day))).toContain("Current");
    type("no due");
    await waitFor(() => expect(options()[0]).toContain("No due date"));
    key("Enter");
    expect(due()).toBeNull();
  });
});

it("shows what an older server finds, without the groups it does not know", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ hits: [{ type: "issue", id: "iss_9", title: "Older", snippet: "", ranges: [], score: 1 }] }),
        { headers: { "content-type": "application/json" } },
      ),
  );
  render(<Page />);
  open({ context: { targets: [], path: "/" } });
  fireEvent.change(bar() as Element, { target: { value: "coupon" } });
  expect(await screen.findByText("Older")).toBeTruthy();
});
