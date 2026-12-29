import type { FileLink } from "@helix/contracts";
import { closeHistory } from "@tiptap/pm/history";
import type { Node, ResolvedPos } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { type Editor, Extension } from "@tiptap/react";
import { discardFile, say } from "@/data/tray.ts";
import { acceptable, type Incoming, isPicture, linkTo } from "@/lib/files.ts";
import { randomId } from "@/lib/random-id.ts";
import { fileUrl, uploadFile } from "@/lib/upload.ts";
import { toast } from "../ui/toast.tsx";

/**
 * Files inside a text. Until a file is stored there is a placeholder at its place, which is not part of the text: it is
 * neither saved nor undone, and it moves along when somebody writes above it.
 */
type Action = { add: { id: string; at: number; element: HTMLElement } } | { remove: string };
const key = new PluginKey<DecorationSet>("uploads");
/** On a change that comes from a colleague, who knows nothing of the files and must not make them disappear. */
export const KEEP_PLACES = "keepUploadPlaces";

/** Where a place is after the text around it was replaced: in the same paragraph if there still is one, else nearby. */
function sameplace(before: Node, at: number, after: Node, nearby: number): number {
  const { parent, parentOffset } = before.resolve(at);
  let best: number | null = null;
  after.descendants((node, start) => {
    if (!node.isTextblock) return true;
    const isCloser = best === null || Math.abs(start - nearby) < Math.abs(best - nearby);
    if (node.childCount > 0 && node.eq(parent) && isCloser) best = start;
    return false;
  });
  if (best !== null) return best + 1 + parentOffset;
  return Selection.near(after.resolve(Math.min(nearby, after.content.size))).from;
}

export const Uploads = Extension.create({
  name: "uploads",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, before) => {
          let set = before.map(tr.mapping, tr.doc);
          if (tr.getMeta(KEEP_PLACES))
            for (const { from, spec } of before.find()) {
              if (set.find(undefined, undefined, ({ id }) => id === spec.id).length > 0) continue;
              const at = sameplace(tr.before, from, tr.doc, tr.mapping.map(from));
              set = set.add(tr.doc, [Decoration.widget(at, spec.element, spec)]);
            }
          const action = tr.getMeta(key) as Action | undefined;
          if (!action) return set;
          if ("remove" in action) return set.remove(set.find(undefined, undefined, ({ id }) => id === action.remove));
          const { id, at, element } = action.add;
          return set.add(tr.doc, [Decoration.widget(at, element, { id, element, side: 1, ignoreSelection: true })]);
        },
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  ],
});
const placeOf = (state: EditorState, id: string) =>
  key.getState(state)?.find(undefined, undefined, (spec) => spec.id === id)[0]?.from;

/** What stands in the text while a file is on its way: the picture itself, or a chip with the name. */
function placeholder(file: File, cancel: () => void) {
  const element = document.createElement("span");
  element.className = "hx-upload";
  element.contentEditable = "false";
  let local: string | null = null;
  if (isPicture(file.type)) {
    local = URL.createObjectURL(file);
    const picture = document.createElement("img");
    picture.src = local;
    picture.alt = "";
    element.append(picture);
  }
  const label = document.createElement("span");
  label.className = "hx-upload-label";
  const text = document.createElement("span");
  const stop = document.createElement("button");
  stop.type = "button";
  stop.ariaLabel = `Stop uploading ${file.name}`;
  stop.textContent = "Cancel";
  // The editor keeps the focus, or it would take this for the end of writing.
  stop.addEventListener("mousedown", (event) => event.preventDefault());
  stop.addEventListener("click", cancel);
  label.append(text, stop);
  element.append(label);
  const show = (part: number) => {
    const percent = Math.floor(part * 100);
    text.textContent = local ? `${percent}%` : `${file.name} ${percent}%`;
    element.style.setProperty("--part", String(part));
  };
  show(0);
  return { element, show, release: () => local && URL.revokeObjectURL(local) };
}

/** The words right before and after a place. An object there counts as a word. */
const around = ({ parent, parentOffset }: ResolvedPos) => ({
  textBefore: parent.textBetween(Math.max(0, parentOffset - 1), parentOffset, "", "x"),
  textAfter: parent.textBetween(parentOffset, Math.min(parent.content.size, parentOffset + 1), "", "x"),
});
function insert(view: EditorView, id: string, link: FileLink): boolean {
  const { state } = view;
  const at = placeOf(state, id);
  const tr = state.tr.setMeta(key, { remove: id } satisfies Action);
  // Its place was deleted while it was uploading. Whoever did that does not want the file either.
  if (at === undefined) return false;
  const { image, fileLink, paragraph } = state.schema.nodes;
  const node = link.isImage
    ? image?.create({ src: fileUrl(link.id), alt: link.name, note: link.note })
    : fileLink?.create({ id: link.id, name: link.name, note: link.note });
  if (!node || !paragraph) return false;
  const place = state.doc.resolve(at);
  // Code holds nothing but text, so the file goes below it.
  if (place.parent.type.spec.code) tr.insert(place.after(), paragraph.create(null, node));
  else {
    // A name in a sentence is a word like the others.
    const { textBefore, textAfter } = around(place);
    const space = () => state.schema.text(" ");
    const isWord = !link.isImage;
    tr.insert(at, [
      ...(isWord && /\S$/.test(textBefore) ? [space()] : []),
      node,
      ...(isWord && !/^\s/.test(textAfter) ? [space()] : []),
    ]);
  }
  // A step of its own: undo takes the file out and leaves what was typed just before it.
  view.dispatch(closeHistory(tr));
  return true;
}

/** Counts what is on its way, for whoever has to wait with saving. */
export class InlineUploads {
  private stops = new Map<string, AbortController>();
  /** Files that came together stay in their order, whichever is stored first. */
  private last: Promise<unknown> = Promise.resolve();
  private readonly onPending: (count: number) => void;
  private readonly onFailed: () => void;
  constructor(onPending: (count: number) => void, onFailed: () => void) {
    this.onPending = onPending;
    this.onFailed = onFailed;
  }

  add(editor: Editor, incoming: Incoming, at = editor.state.selection.to): void {
    const { files, problem } = acceptable(incoming);
    if (problem) toast({ tone: "error", message: "Not everything was added", detail: problem });
    for (const file of files) this.start(editor, file, at);
  }

  private start(editor: Editor, file: File, at: number): void {
    const id = randomId();
    const stop = new AbortController();
    const { element, show, release } = placeholder(file, () => {
      stop.abort();
      this.finish(editor, id);
    });
    this.stops.set(id, stop);
    this.onPending(this.stops.size);
    editor.view.dispatch(editor.state.tr.setMeta(key, { add: { id, at, element } } satisfies Action));
    const stored = uploadFile("draft", file, {
      kind: "file",
      onProgress: show,
      signal: stop.signal,
    });
    const before = this.last;
    const placed = async () => {
      try {
        const attachment = await stored;
        await before;
        const isPlaced = !stop.signal.aborted && !editor.isDestroyed && insert(editor.view, id, linkTo(attachment));
        if (isPlaced) say(`${file.name} is added`);
        else discardFile(attachment.id);
      } catch (error) {
        if (stop.signal.aborted) return;
        this.onFailed();
        toast({
          tone: "error",
          message: `Could not add ${file.name}`,
          detail: error instanceof Error ? error.message : undefined,
          action: {
            label: "Try again",
            run: () => {
              if (!editor.isDestroyed) return this.add(editor, { files: [file], folders: [] });
              toast({ tone: "error", message: "That text is closed", detail: "Open it and add the file again." });
            },
          },
        });
      } finally {
        this.finish(editor, id);
        release();
      }
    };
    this.last = placed();
  }

  private finish(editor: Editor, id: string): void {
    if (!this.stops.delete(id)) return;
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, { remove: id } satisfies Action));
    this.onPending(this.stops.size);
  }

  /** The text is going away, and the places in it with it. */
  stopAll(): void {
    for (const stop of this.stops.values()) stop.abort();
    if (this.stops.size > 0)
      toast({
        tone: "error",
        message: "A file was not added",
        detail: "The text was closed before the file was stored. Open it and add the file again.",
      });
    this.stops.clear();
    // Whoever waits with saving outlives this editor, and nothing else tells them.
    this.onPending(0);
  }
}
