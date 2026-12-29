import { createId } from "@helix/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Editor as TiptapEditor } from "@tiptap/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Editor from "@/components/editor/editor.tsx";
import { EDITOR, EditableText } from "@/components/rich-text.tsx";
import type { toast } from "@/components/ui/toast.tsx";
import { giveToEditor } from "@/lib/files.ts";
import { jobs, pdf, settle } from "./support.uploads.ts";

vi.mock("@/lib/upload.ts", async (load) => ({
  ...(await load<object>()),
  uploadFile: (await import("./support.uploads.ts")).fakeUpload,
}));
const shown: Parameters<typeof toast>[0][] = [];
vi.mock("@/components/ui/toast.tsx", async (load) => ({
  ...(await load<object>()),
  toast: (message: Parameters<typeof toast>[0]) => void shown.push(message),
}));
const discarded = vi.fn();
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api: async () => discarded() }));

beforeEach(() => {
  jobs.length = 0;
  shown.length = 0;
  discarded.mockReset();
  sessionStorage.clear();
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
});
afterEach(cleanup);

let text = "";
let setText: (text: string) => void = () => {};
function Doc({ start }: { start: string }) {
  [text, setText] = useState(start);
  return <Editor value={text} onChange={setText} label="Text" attach="inline" autoFocus="end" />;
}
const surface = () => document.querySelector(".ProseMirror") as HTMLElement & { editor: TiptapEditor };
const bring = (name: string) => act(() => void giveToEditor(surface(), { files: [pdf(name)], folders: [] }));
const openDescription = async (onSave: (text: string) => Promise<unknown> = async () => {}) => {
  await EDITOR.load();
  const subject = { type: "issue" as const, id: "iss_1" };
  render(<EditableText value="Old" label="Description" placeholder="x" subject={subject} onSave={onSave} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await settle(30);
};

it.each([
  [
    "above and below",
    "Top, theirs\n\nMiddle\n\nBottom, theirs",
    /^Top, theirs\n\nMid \[big\.pdf\]\(\S+ "4 B"\) dle\n\nBottom, theirs$/,
  ],
  ["in the same paragraph too", "Top, theirs\n\nMuddle\n\nBottom, theirs", /\[big\.pdf\]/],
])("keeps the place of a file while a colleague changes the text %s", async (_, theirs, expected) => {
  render(<Doc start={"Top\n\nMiddle\n\nBottom"} />);
  await settle(30);
  act(() => void surface().editor.commands.setTextSelection(9));
  bring("big.pdf");
  act(() => setText(theirs));
  await settle();
  expect(document.querySelectorAll(".hx-upload")).toHaveLength(1);
  await jobs[0]?.store();
  expect(text).toMatch(expected);
  expect(discarded).not.toHaveBeenCalled();
});

it("stays open while its writer looks at another window", async () => {
  await openDescription();
  vi.spyOn(document, "hasFocus").mockReturnValueOnce(false);
  surface().dispatchEvent(new FocusEvent("blur"));
  await settle();
  expect(surface()).not.toBeNull();
});

it("stays open when a file could not be stored, so trying again has somewhere to put it", async () => {
  await openDescription();
  bring("x.pdf");
  act(() => surface().blur());
  await settle();
  expect(screen.getByText("Saving when the files are uploaded")).toBeTruthy();
  await jobs[0]?.fail("HELIX cannot be reached.");
  await settle(30);
  expect(shown).toMatchObject([{ message: "Could not add x.pdf", action: { label: "Try again" } }]);
  act(() => shown[0]?.action?.run());
  await settle();
  expect(jobs).toHaveLength(2);
  expect(document.querySelectorAll(".hx-upload")).toHaveLength(1);
});

it("moves a picture inside the text without uploading it again", async () => {
  render(<Doc start={`One\n\n![a.png](/api/v1/files/${createId("attachment")} "10 × 10, 1 KB")\n\nTwo`} />);
  await settle(30);
  const { view } = surface().editor;
  view.posAtCoords = () => ({ pos: 2, inside: -1, affinity: 1 });
  const dataTransfer = { items: [], files: [new File(["x"], "a.png", { type: "image/png" })] };
  const event = { clientX: 0, clientY: 0, dataTransfer } as unknown as DragEvent;
  const drop = (isMoved: boolean) =>
    act(
      () =>
        void view.someProp("handleDrop", (handle) =>
          handle.call(undefined as never, view, event, null as never, isMoved),
        ),
    );
  drop(true);
  expect(jobs).toHaveLength(0);
  drop(false);
  expect(jobs).toHaveLength(1);
});

it("can be saved again after it was closed while a file was on its way", async () => {
  const save = vi.fn(async () => {});
  await openDescription(save);
  bring("x.pdf");
  await settle();
  fireEvent.keyDown(surface(), { key: "Escape" });
  await settle();
  expect(surface()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await settle(30);
  act(() => void surface().editor.commands.insertContent(" more"));
  fireEvent.keyDown(surface(), { key: "Enter", ctrlKey: true });
  await settle();
  expect(save).toHaveBeenCalledWith("Old more", "Old");
  expect(surface()).toBeNull();
});
