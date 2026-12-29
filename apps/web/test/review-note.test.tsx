import type { Comment, Execution } from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommentItem } from "@/components/activity.tsx";
import { EDITOR } from "@/components/rich-text.tsx";
import { queryClient } from "@/data/queries.ts";
import { useSession } from "@/data/sync.ts";
import { forgetUnfinished, readUnfinished } from "@/data/unfinished.ts";
import { NextStep } from "@/modules/executions/review-bar.tsx";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api }));
vi.mock("@/data/access.ts", async (load) => ({ ...(await load<object>()), useCan: () => true, iCan: () => true }));

beforeEach(() => void api.mockReset().mockResolvedValue([]));
afterEach(() => {
  cleanup();
  forgetUnfinished();
  queryClient.clear();
});
const settle = (ms = 5) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

const run = {
  id: "exe_1",
  number: 1,
  issueId: "iss_1",
  agentId: "agt_1",
  state: "ready",
  filesChanged: 1,
  headSha: "a".repeat(40),
  evidence: {},
  flags: [],
} as unknown as Execution;
const page = (change: Partial<Execution> = {}) => (
  <QueryClientProvider client={queryClient}>
    <NextStep run={{ ...run, ...change }} detail={undefined} records={undefined} />
  </QueryClientProvider>
);
const note = () => document.querySelector("textarea");
const ask = () => fireEvent.click(screen.getByRole("button", { name: /Ask for changes/ }));

it("keeps a review note while the run is verified again and other runs are open, until it is accepted", async () => {
  const shown = render(page());
  ask();
  fireEvent.change(note() as Element, { target: { value: "Round up, not down" } });
  shown.rerender(page({ state: "verifying" }));
  expect(note()).toBeNull();
  shown.rerender(page());
  ask();
  expect(note()?.value).toBe("Round up, not down");
  shown.unmount();

  const other = render(page({ id: "exe_2" }));
  ask();
  expect(note()?.value, "it belongs to one run").toBe("");
  other.unmount();

  render(page());
  ask();
  api.mockRejectedValueOnce(new Error("HELIX cannot be reached."));
  await act(async () => void fireEvent.submit(document.querySelector("form") as Element));
  await settle();
  expect(note()?.value, "a refusal changes nothing").toBe("Round up, not down");
  api.mockResolvedValue({ followUpId: null });
  await act(async () => void fireEvent.submit(document.querySelector("form") as Element));
  await settle();
  expect(api).toHaveBeenLastCalledWith(
    "executions.review",
    expect.objectContaining({ body: expect.objectContaining({ note: "Round up, not down" }) }),
  );
  expect(readUnfinished("helix.draft.review.exe_1")).toBe("");
});

it("does not start an edit of a comment over that is open already", async () => {
  await EDITOR.load();
  useSession.setState({ me: { userId: "usr_1" } } as never);
  const at = "2026-01-01T00:00:00.000Z";
  const comment = {
    id: "com_1",
    body: "Old",
    author: { type: "user", id: "usr_1", name: "Ada" },
    subjectType: "issue",
    subjectId: "iss_1",
    anchor: null,
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
  } as unknown as Comment;
  render(
    <QueryClientProvider client={queryClient}>
      <CommentItem comment={comment} as="div" />
    </QueryClientProvider>,
  );
  const surface = () => document.querySelector(".ProseMirror") as HTMLElement & { editor: Editor };
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  edit();
  await settle(30);
  act(() => void surface().editor.commands.insertContent(" and more"));
  (document.activeElement as HTMLElement | null)?.blur();
  edit();
  await settle(30);
  expect(surface().textContent).toBe("Old and more");
  expect(document.activeElement).toBe(surface());
});
