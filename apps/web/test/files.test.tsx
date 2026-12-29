import { type Attachment, createId, fileLinks, MAX_FILE_BYTES } from "@helix/contracts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileHost } from "@/app/file-host.tsx";
import { Composer } from "@/components/composer.tsx";
import { Lightbox } from "@/components/lightbox.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { attach, emptyTray, takeFiles, trayOf } from "@/data/tray.ts";
import { forgetUnfinished } from "@/data/unfinished.ts";
import { acceptable, endingOf, pastedFiles, sizeIn } from "@/lib/files.ts";
import type * as Upload from "@/lib/upload.ts";

/** The real editor needs a layout. */
vi.mock("@/components/editor/editor.tsx", () => ({
  default: (props: { value: string; label: string; onChange: (text: string) => void; onSubmit: () => void }) => (
    <textarea
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !event.ctrlKey) return;
        event.preventDefault();
        props.onSubmit();
      }}
    />
  ),
}));

/** Uploads end when the test says so. */
interface Job {
  file: File;
  signal: AbortSignal;
  onProgress: (part: number) => void;
  store: () => Promise<Attachment>;
  fail: (reason: string) => Promise<void>;
}
const jobs: Job[] = [];
vi.mock("@/lib/upload.ts", async (load) => ({
  ...(await load<typeof Upload>()),
  uploadFile: (_: unknown, file: File, options: Pick<Job, "signal" | "onProgress">) =>
    new Promise<Attachment>((resolve, reject) => {
      const isImage = file.type.startsWith("image/");
      const stored = {
        id: createId("attachment"),
        filename: file.name,
        mime: file.type,
        size: file.size,
        width: isImage ? 640 : null,
        height: isImage ? 480 : null,
      } as Attachment;
      jobs.push({
        file,
        ...options,
        store: async () => {
          await act(async () => resolve(stored));
          return stored;
        },
        fail: (reason) => act(async () => reject(new Error(reason))),
      });
    }),
}));
const discarded: string[] = [];
vi.mock("@/lib/api.ts", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  api: async (_: string, { params }: { params: { id: string } }) => void discarded.push(params.id),
}));

const png = (name = "image.png", size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });
const pdf = (name = "report.pdf") => new File(["%PDF"], name, { type: "application/pdf" });
/** What a browser hands over on a paste or a drop. */
const transfer = (files: File[], data: Record<string, string> = {}, folder?: string) =>
  ({
    types: ["Files", ...Object.keys(data)],
    files,
    items: files.map((file) => ({
      kind: "file",
      getAsFile: () => file,
      webkitGetAsEntry: () => ({ isDirectory: file.name === folder, name: file.name }),
    })),
    getData: (type: string) => data[type] ?? "",
  }) as unknown as DataTransfer;
const names = (files: readonly { name: string }[]) => files.map((file) => file.name);

beforeEach(() => {
  jobs.length = 0;
  discarded.length = 0;
  sessionStorage.clear();
  URL.createObjectURL = () => "blob:local";
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  forgetUnfinished();
});

describe("what a paste contains", () => {
  const now = new Date(2026, 0, 5, 9, 8, 7);
  it("is a screenshot, with a name that tells it from the next one", () => {
    expect(names(pastedFiles(transfer([png()]), now).files)).toEqual(["image-2026-01-05-090807.png"]);
    expect(names(pastedFiles(transfer([png(), png()]), now).files)).toEqual([
      "image-2026-01-05-090807-1.png",
      "image-2026-01-05-090807-2.png",
    ]);
    expect(names(pastedFiles(transfer([pdf()]), now).files)).toEqual(["report.pdf"]);
  });
  it("is the words when a program adds a picture of them", () => {
    const cells = { "text/plain": "Total\t42", "text/html": "<table><tr><td>Total<td>42</table>" };
    expect(pastedFiles(transfer([png()], cells)).files).toEqual([]);
  });
  it("is the picture when the words are only about it", () => {
    const address = { "text/plain": "https://example.com/a.png", "text/html": '<img src="https://example.com/a.png">' };
    expect(pastedFiles(transfer([png("a.png")], address)).files).toHaveLength(1);
    expect(pastedFiles(transfer([pdf()], { "text/plain": "report.pdf" })).files).toHaveLength(1);
    expect(pastedFiles(transfer([png()], { "text/html": '<img src="file:///a.png">' })).files).toHaveLength(1);
  });
  it("is nothing when there are no files", () => {
    expect(pastedFiles(null).files).toEqual([]);
    expect(pastedFiles(transfer([], { "text/plain": "Hello" })).files).toEqual([]);
  });
});

it("sorts out what cannot be attached and says why", () => {
  const big = png("film.png");
  Object.defineProperty(big, "size", { value: MAX_FILE_BYTES + 1 });
  const { files, problem } = acceptable({ files: [big, png("empty.png", 0), pdf()], folders: ["logs"] });
  expect(names(files)).toEqual(["report.pdf"]);
  expect(problem).toContain("film.png is 25.0 MB. The limit is 25 MB.");
  expect(problem).toContain("empty.png is empty");
  expect(problem).toContain("logs is a folder. Zip it first.");
  const many = acceptable({ files: [pdf("a.pdf"), pdf("b.pdf")], folders: [] }, 1);
  expect(names(many.files)).toEqual(["a.pdf"]);
  expect(many.problem).toContain("Only 20 files");
  expect(endingOf("a.tar.gz")).toBe("GZ");
  expect(endingOf(".env")).toBe("");
  expect(sizeIn("1280 × 720, 182 KB")).toEqual({ width: 1280, height: 720 });
  expect(sizeIn("2 MB")).toBeNull();
});

describe("a tray", () => {
  const incoming = (...files: File[]) => ({ files, folders: [] });
  it("gives the files out in the order they were added", async () => {
    attach("t", incoming(pdf("1.pdf"), pdf("2.pdf"), pdf("3.pdf"), pdf("4.pdf")));
    const taken = takeFiles("t");
    await jobs[2]?.store();
    for (const i of [3, 0, 1]) await jobs[i]?.store();
    expect(names((await taken)?.links ?? [])).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]);
    expect(trayOf("t")).toEqual([]);
  });
  it("deletes what is taken out, on its way or stored", async () => {
    attach("t", incoming(png("a.png"), png("b.png")));
    const stored = await jobs[0]?.store();
    emptyTray("t");
    expect(discarded).toEqual([stored?.id]);
    expect(jobs[1]?.signal.aborted).toBe(true);
    // The server was faster than the cancelling.
    const late = await jobs[1]?.store();
    expect(discarded).toEqual([stored?.id, late?.id]);
  });
  it("puts the files back when the text was refused, and hands out nothing while one has failed", async () => {
    attach("t", incoming(pdf()));
    await jobs[0]?.store();
    const taken = await takeFiles("t");
    taken?.putBack();
    expect(names(trayOf("t"))).toEqual(["report.pdf"]);
    attach("t", incoming(png("a.png")));
    await jobs[1]?.fail("The disk is full.");
    expect(await takeFiles("t")).toBeNull();
    expect(trayOf("t")).toHaveLength(2);
  });
});

describe("a field to write in", () => {
  const send = vi.fn<(text: string, files: string[]) => Promise<void>>();
  function Page() {
    const [text, setText] = useState("");
    return (
      <>
        <input aria-label="Search" />
        <p>Elsewhere</p>
        <Composer
          name="t"
          isMain
          label="Comment"
          submitLabel="Send"
          value={text}
          onChange={setText}
          onEscape={() => {}}
          onSend={(written, files) => send(written, names(files))}
        />
        <FileHost />
      </>
    );
  }
  const paste = (target: Element, data: DataTransfer) => fireEvent.paste(target, { clipboardData: data });
  const list = () => screen.queryByRole("list", { name: "Attached files" });
  beforeEach(() => {
    send.mockReset().mockResolvedValue();
    // Nothing has a size here, and what cannot be seen is not offered files.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    HTMLElement.prototype.scrollIntoView = () => {};
  });

  it("takes files from anywhere on the page, and the focus with them", async () => {
    render(<Page />);
    paste(screen.getByText("Elsewhere"), transfer([png()]));
    expect(within(list() as HTMLElement).getAllByRole("listitem")).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByLabelText("Comment"));
    fireEvent.drop(screen.getByText("Elsewhere"), { dataTransfer: transfer([pdf()]) });
    expect(within(list() as HTMLElement).getAllByRole("listitem")).toHaveLength(2);
    await jobs[0]?.store();
    expect(screen.getByRole("status").textContent).toMatch(/^image-.* is attached$/);
  });
  it("leaves pasting alone in a search field, and of plain words", () => {
    render(<Page />);
    expect(paste(screen.getByLabelText("Search"), transfer([png()]))).toBe(true);
    expect(paste(screen.getByLabelText("Comment"), transfer([], { "text/plain": "Hello" }))).toBe(true);
    expect(list()).toBeNull();
  });
  it("waits for the files, then sends them with what the text says by then", async () => {
    render(<Page />);
    const field = screen.getByLabelText("Comment");
    paste(field, transfer([pdf()]));
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect((screen.getByRole("button", { name: "Uploading" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "Here it is" } });
    expect(send).not.toHaveBeenCalled();
    await jobs[0]?.store();
    expect(send).toHaveBeenCalledExactlyOnceWith("Here it is", ["report.pdf"]);
    expect(list()).toBeNull();
  });
  it("sends with the keys while a button of it has the focus", async () => {
    render(<Page />);
    paste(screen.getByLabelText("Comment"), transfer([pdf()]));
    await jobs[0]?.store();
    fireEvent.keyDown(screen.getByRole("button", { name: "Attach files" }), { key: "Enter", ctrlKey: true });
    expect(send).toHaveBeenCalledExactlyOnceWith("", ["report.pdf"]);
  });
  it("says what went wrong next to the file, and tries again", async () => {
    render(<Page />);
    paste(screen.getByLabelText("Comment"), transfer([pdf()]));
    await jobs[0]?.fail("The disk is full.");
    expect(screen.getByRole("alert").textContent).toContain("report.pdf was not attached. The disk is full.");
    fireEvent.click(screen.getByRole("button", { name: "Try again to attach report.pdf" }));
    await jobs[1]?.store();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove report.pdf" }));
    expect(list()).toBeNull();
    expect(discarded).toHaveLength(1);
  });
});

it("shows files of a sent text as pictures and cards, and in a sentence as links", () => {
  const link = (name: string, mark = "", note = "1 KB") =>
    `${mark}[${name}](/api/v1/files/${createId("attachment")} "${note}")`;
  const picture = link("a.png", "!", "1280 × 720, 1 KB");
  const text = `See ${link("log.txt")} for more.\n\n${picture}\n${link("b.png", "!")}\n${link("c.pdf")}`;
  render(<Markdown source={text} />);
  expect(screen.getByText("log.txt").closest("p")?.textContent).toBe("See log.txt for more.");
  const first = screen.getByRole("button", { name: "Open a.png" });
  expect(first.parentElement).toBe(screen.getByRole("button", { name: "Open b.png" }).parentElement);
  const card = screen.getByRole("link", { name: /c\.pdf/ }) as HTMLAnchorElement;
  expect(card.download).toBe("c.pdf");
  expect(card.pathname).toBe(`/api/v1/files/${fileLinks(text)[3]?.id}`);
});

it("shows four of many pictures, and all of them large", () => {
  const link = (name: string) => `![${name}](/api/v1/files/${createId("attachment")} "800 × 600, 1 KB")`;
  render(
    <>
      <Markdown source={["1.png", "2.png", "3.png", "4.png", "5.png", "6.png"].map(link).join("\n")} />
      <Lightbox />
    </>,
  );
  const tiles = screen.getAllByRole("button", { name: /^Open/ });
  expect(tiles).toHaveLength(4);
  expect(tiles[3]?.getAttribute("aria-label")).toBe("Open 4.png and 2 more");
  fireEvent.click(tiles[3] as Element);
  const viewer = screen.getByRole("dialog", { name: "4.png" });
  expect(viewer.textContent).toContain("4 of 6");
  fireEvent.keyDown(viewer, { key: "ArrowRight" });
  expect(screen.getByRole("dialog", { name: "5.png" })).toBeTruthy();
  for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole("button", { name: "Next picture" }));
  fireEvent.click(screen.getByRole("button", { name: "Show at full size" }));
  expect(screen.getByRole("button", { name: "Fit to the window" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show 3.png" }));
  expect(screen.getByRole("button", { name: "Show at full size" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
