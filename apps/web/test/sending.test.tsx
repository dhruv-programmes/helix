import { type Comment, createId } from "@helix/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateIssueDialog } from "@/app/create-issue.tsx";
import { openCreateIssue, useOverlays } from "@/app/dialogs.ts";
import { FileHost } from "@/app/file-host.tsx";
import { CommentComposer, CommentItem } from "@/components/activity.tsx";
import type { EditorProps } from "@/components/editor/editor.tsx";
import { goOnWriting } from "@/components/files.tsx";
import { EditableText } from "@/components/rich-text.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { attach, trayOf } from "@/data/tray.ts";
import { forgetUnfinished } from "@/data/unfinished.ts";
import { pastedFiles } from "@/lib/files.ts";
import { jobs, pdf, settle } from "./support.uploads.ts";

/** The real editor needs a layout. */
let pending: (count: number) => void = () => {};
vi.mock("@/components/editor/editor.tsx", () => ({
  default: (props: EditorProps) => {
    pending = (count) => props.onPending?.(count);
    return (
      <textarea
        aria-label={props.label}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        onBlur={(event) => props.onBlur?.(event.relatedTarget)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !event.ctrlKey) return;
          event.preventDefault();
          props.onSubmit?.();
        }}
      />
    );
  },
}));
vi.mock("@/lib/upload.ts", async (load) => ({
  ...(await load<object>()),
  uploadFile: (await import("./support.uploads.ts")).fakeUpload,
}));
const add = vi.fn<(subject: unknown, body: string) => Promise<void>>();
const update = vi.fn<(comment: Comment, change: { body?: string }) => Promise<boolean>>();
vi.mock("@/actions/comments.ts", () => ({
  addComment: (subject: unknown, body: string) => add(subject, body),
  updateComment: (comment: Comment, change: { body?: string }) => update(comment, change),
  deleteComment: () => {},
  canComment: () => true,
}));
const created: string[] = [];
vi.mock("@/actions/issues.ts", async (load) => ({
  ...(await load<object>()),
  createIssue: ({ title }: { title: string }) => void created.push(title),
}));
vi.mock("@/data/access.ts", async (load) => ({
  ...(await load<object>()),
  useCan: () => true,
  iCan: () => true,
  useMyId: () => "usr_1",
  myId: () => "usr_1",
}));
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api: async () => ({}) }));

const incoming = (...names: string[]) => ({ files: names.map(pdf), folders: [] });
const send = (field: Element) => fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
const write = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  jobs.length = 0;
  created.length = 0;
  sessionStorage.clear();
  add.mockReset().mockResolvedValue();
  update.mockReset().mockResolvedValue(true);
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  forgetUnfinished();
});

describe("a comment", () => {
  const TRAY = "helix.draft.issue.iss_1";
  const page = () => render(<CommentComposer subject={{ type: "issue", id: "iss_1" }} />);
  const field = () => screen.getByLabelText("Comment", { selector: "textarea" }) as HTMLTextAreaElement;
  const sent = () => add.mock.calls.map(([, body]) => body);

  it("can be sent while the one before is still on its way", async () => {
    add.mockReturnValue(new Promise(() => {}));
    page();
    await settle();
    for (const text of ["one", "two"]) {
      write(field(), text);
      press("Comment");
    }
    expect(sent()).toEqual(["one", "two"]);
    expect(field().value).toBe("");
  });

  it("that waits for a file is known to the field somebody comes back to, and sent once", async () => {
    const first = page();
    await settle();
    write(field(), "Here is the film");
    act(() => attach(TRAY, incoming("film.pdf")));
    send(field());
    first.unmount();
    page();
    await settle();
    expect((screen.getByRole("button", { name: "Uploading" }) as HTMLButtonElement).disabled).toBe(true);
    write(field(), "Here is the film, cut");
    await jobs[0]?.store();
    expect(sent()).toEqual([expect.stringMatching(/^Here is the film, cut\n\n\[film\.pdf\]/)]);
    expect([field().value, trayOf(TRAY)]).toEqual(["", []]);
  });

  it("is sent when nobody comes back", async () => {
    const first = page();
    await settle();
    write(field(), "Bye");
    act(() => attach(TRAY, incoming("film.pdf")));
    send(field());
    first.unmount();
    await jobs[0]?.store();
    expect(sent()).toHaveLength(1);
    page();
    expect(field().value).toBe("");
  });

  it("comes back above the next one when it is refused, with its files", async () => {
    let refuse: (error: Error) => void = () => {};
    add.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    page();
    await settle();
    write(field(), "First, long and careful");
    act(() => attach(TRAY, incoming("first.pdf")));
    await jobs[0]?.store();
    send(field());
    write(field(), "Second");
    await act(async () => refuse(new Error("No")));
    expect(field().value).toBe("First, long and careful\n\nSecond");
    expect(trayOf(TRAY).map(({ name }) => name)).toEqual(["first.pdf"]);
  });

  it("keeps the focus in the text when a file is taken out, so letters are not commands", async () => {
    page();
    await settle();
    act(() => attach(TRAY, incoming("a.pdf", "b.pdf")));
    const remove = (name: string) => screen.getByRole("button", { name: `Remove ${name}` });
    // A click without a mouse has no detail.
    fireEvent.click(remove("a.pdf"), { detail: 0 });
    expect(document.activeElement).toBe(remove("b.pdf"));
    fireEvent.click(remove("b.pdf"), { detail: 1 });
    expect(document.activeElement).toBe(field());
  });

  const old = `[old.pdf](/api/v1/files/${createId("attachment")} "1 KB")`;
  const comment = {
    id: "cmt_1",
    subjectType: "issue",
    subjectId: "iss_1",
    author: { type: "user", id: "usr_1", name: "Me" },
    body: `Before\n\n${old}`,
    anchor: null,
    resolvedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  } as unknown as Comment;
  const edited = () => screen.getByLabelText("Edit comment") as HTMLTextAreaElement;

  it("is not changed when somebody cancels while the change waits for a file", async () => {
    render(<CommentItem comment={comment} />);
    press("Edit");
    await settle();
    write(edited(), "Changed");
    act(() => attach("helix.draft.comment.cmt_1", incoming("new.pdf")));
    send(edited());
    press("Cancel");
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(trayOf("helix.draft.comment.cmt_1")).toEqual([]);
  });

  it("stays open to be changed while a file is on its way, also after leaving the page", async () => {
    const first = render(<CommentItem comment={comment} />);
    press("Edit");
    await settle();
    act(() => attach("helix.draft.comment.cmt_1", incoming("new.pdf")));
    first.unmount();
    render(<CommentItem comment={comment} />);
    expect(edited().value).toBe("Before");
    expect(trayOf("helix.draft.comment.cmt_1").map(({ name }) => name)).toEqual(["old.pdf", "new.pdf"]);
  });

  it("asks before the page is closed while a file is not stored", async () => {
    const leave = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(leave()).toBe(false);
    attach(TRAY, incoming("film.pdf"));
    expect(leave()).toBe(true);
    await jobs[0]?.store();
    expect(leave()).toBe(false);
  });
});

describe("a new issue", () => {
  const title = () => screen.getByLabelText("Title") as HTMLInputElement;
  const tray = () => document.querySelector<HTMLElement>("[data-tray]")?.dataset.tray as string;
  const isOpen = () => useOverlays.getState().createIssue !== null;
  beforeEach(async () => {
    useSession.setState({ workspace: { id: "wsp_1", name: "W" } as never, phase: "ready" });
    const project = { id: "prj_1", name: "Shop", key: "SHP", hue: 1, archivedAt: null, createdAt: "2026-01-01" };
    store.load({ projects: [project] } as never, 1);
    render(<CreateIssueDialog />);
    act(() => openCreateIssue());
    await settle();
  });
  afterEach(() => useOverlays.setState({ createIssue: null }));

  it("can follow another at once", async () => {
    write(title(), "First");
    press(/Create and add another/);
    write(title(), "Second");
    press(/Create issue/);
    expect(created).toEqual(["First", "Second"]);
    expect(isOpen()).toBe(false);
  });

  it("that was closed while it waits does not close the next one", async () => {
    write(title(), "With a film");
    act(() => attach(tray(), incoming("film.pdf")));
    press(/Create issue/);
    act(() => useOverlays.setState({ createIssue: null }));
    act(() => openCreateIssue({ parentId: "iss_9" }));
    await settle();
    write(title(), "A sub-issue");
    await jobs[0]?.store();
    expect(created).toEqual(["With a film"]);
    expect([isOpen(), title().value]).toEqual([true, "A sub-issue"]);
  });

  it("goes on with the title after files were chosen, while there is none", () => {
    act(() => goOnWriting(tray()));
    expect(document.activeElement).toBe(title());
    write(title(), "Broken");
    act(() => goOnWriting(tray()));
    expect(document.activeElement).toBe(screen.getByLabelText("Description"));
  });
});

describe("a description", () => {
  const save = vi.fn<(text: string) => Promise<void>>();
  const field = () => screen.queryByLabelText("Description") as HTMLTextAreaElement;
  beforeEach(async () => {
    save.mockReset().mockResolvedValue();
    const subject = { type: "issue" as const, id: "iss_1" };
    render(<EditableText value="Old" label="Description" placeholder="x" subject={subject} onSave={save} />);
  });

  it("does not close under somebody who writes again while a file is on its way", async () => {
    press("Edit");
    await settle();
    act(() => pending(1));
    fireEvent.blur(field());
    fireEvent.focus(field());
    write(field(), "Old and half a sen");
    act(() => pending(0));
    expect(field().value).toBe("Old and half a sen");
    expect(save).not.toHaveBeenCalled();
    fireEvent.blur(field());
    expect(save).toHaveBeenCalledExactlyOnceWith("Old and half a sen", "Old");
  });

  it("opens when a file is dropped on it", async () => {
    render(<FileHost />);
    const files = [pdf("a.pdf")];
    fireEvent.drop(screen.getByText("Old"), { dataTransfer: { types: ["Files"], files, items: [] } });
    await settle();
    expect(field().value).toBe("Old");
  });
});

it("says what happened to files also while a dialog is open", async () => {
  render(
    <>
      <FileHost />
      <Dialog open title="New issue" onOpenChange={() => {}}>
        <textarea />
      </Dialog>
    </>,
  );
  await settle();
  expect(document.querySelector("p[role=status]")?.closest("[aria-hidden=true]")).toBeNull();
});

it("pastes a copied cell as words when it holds an address", () => {
  const file = new File(["x"], "image.png", { type: "image/png" });
  const address = "https://example.com/a";
  const texts: Record<string, string> = {
    "text/plain": `${address}\r\n`,
    "text/html": `<table><tr><td><a href="${address}">${address}</a></td></tr></table>`,
  };
  const data = { items: [], files: [file], getData: (type: string) => texts[type] ?? "" };
  expect(pastedFiles(data as unknown as DataTransfer).files).toEqual([]);
});
