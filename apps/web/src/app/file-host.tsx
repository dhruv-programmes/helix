import { Paperclip } from "lucide-react";
import { useEffect } from "react";
import { goOnWriting } from "@/components/files.tsx";
import { Lightbox } from "@/components/lightbox.tsx";
import { useDragged } from "@/components/ui/drop-veil.tsx";
import { iCan } from "@/data/access.ts";
import { attach, useSaid } from "@/data/tray.ts";
import { droppedFiles, giveToEditor, type Incoming, pastedFiles } from "@/lib/files.ts";
import { openCreateIssue } from "./dialogs.ts";

/**
 * Files can be pasted and dropped anywhere in HELIX. They land where somebody is writing, else in the comment field of
 * the page or in the document that is open, else in a new issue. Text fields that take files into the text itself
 * (data-inline-files) do it themselves.
 */
const NEW_ISSUE = "new-issue";
const DOCUMENT = "document";
const openText = () =>
  [...document.querySelectorAll<HTMLElement>("[data-inline-files] .ProseMirror")].filter(isVisible).at(-1);
const MODAL = "[role=dialog][data-state=open], [role=alertdialog][data-state=open], [role=dialog][aria-modal=true]";
const isVisible = (element: HTMLElement) => element.getClientRects().length > 0;

function placeFor(target: EventTarget | null): string | null {
  const near = target instanceof Element ? target.closest<HTMLElement>("[data-tray], [data-takes-files]") : null;
  if (near) return near.dataset.tray ?? near.dataset.takesFiles ?? null;
  // What is behind a dialog cannot be reached.
  const dialog = [...document.querySelectorAll<HTMLElement>(MODAL)].at(-1);
  if (dialog) return dialog.querySelector<HTMLElement>("[data-tray]")?.dataset.tray ?? null;
  const composers = [...document.querySelectorAll<HTMLElement>("[data-composer][data-tray]")].filter(isVisible);
  // The panel beside a page comes after the page.
  const composer = composers.at(-1)?.dataset.tray;
  if (composer) return composer;
  if (openText()) return DOCUMENT;
  return iCan("issues.write") ? NEW_ISSUE : null;
}
function put(place: string, incoming: Incoming): void {
  if (place === NEW_ISSUE) {
    openCreateIssue({ files: incoming });
    return;
  }
  if (place === DOCUMENT) {
    const text = openText();
    text?.focus();
    if (text) giveToEditor(text, incoming);
    return;
  }
  // A text that opens to be changed when it is given files.
  const text = document.querySelector(`[data-takes-files="${CSS.escape(place)}"]`);
  if (text) return void giveToEditor(text, incoming);
  attach(place, incoming);
  if (document.activeElement?.closest<HTMLElement>("[data-tray]")?.dataset.tray !== place) goOnWriting(place);
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
const isInline = (target: EventTarget | null) =>
  target instanceof Element && target.closest("[data-inline-files]") !== null;
const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select, [role=textbox]") !== null);

/** Browsers do not say when a drag leaves the window or is given up. They repeat "dragover" as long as it goes on. */
const STILL_THERE_MS = 700;

export function startFiles(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A picture of this page is dragged. Browsers offer it as a file, and it would be attached a second time. */
  let isOwn = false;
  const onDragStart = () => {
    isOwn = true;
  };
  const onDragEnd = () => {
    isOwn = false;
  };
  const over = (place: string | null) => {
    clearTimeout(timer);
    if (useDragged.getState().over !== place) useDragged.setState({ over: place });
    if (place) timer = setTimeout(() => useDragged.setState({ over: null }), STILL_THERE_MS);
  };
  const onPaste = (event: ClipboardEvent) => {
    const { target } = event;
    if (isInline(target)) return;
    // A search field or a title elsewhere has no use for files, and what is copied may not be meant for the page.
    if (isField(target) && !(target as Element).closest("[data-tray]")) return;
    const incoming = pastedFiles(event.clipboardData);
    if (incoming.files.length + incoming.folders.length === 0) return;
    const place = placeFor(target);
    if (!place) return;
    event.preventDefault();
    event.stopPropagation();
    put(place, incoming);
  };
  const onDragOver = (event: DragEvent) => {
    if (isOwn || !hasFiles(event)) return;
    if (isInline(event.target)) return over(null);
    const place = placeFor(event.target);
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = place ? "copy" : "none";
    over(place);
  };
  const onDrop = (event: DragEvent) => {
    over(null);
    const wasOwn = isOwn;
    // The end of the drag is not told when what was dragged is gone by then.
    isOwn = false;
    if (wasOwn || !hasFiles(event) || isInline(event.target)) return;
    const place = placeFor(event.target);
    event.preventDefault();
    event.stopPropagation();
    if (place) put(place, droppedFiles(event.dataTransfer));
  };
  const onDragLeave = (event: DragEvent) => event.relatedTarget === null && over(null);
  // Without this the browser would leave HELIX and open the file, next to a field as well as far away from one.
  const stay = (event: DragEvent) => hasFiles(event) && event.preventDefault();
  window.addEventListener("paste", onPaste, true);
  window.addEventListener("dragstart", onDragStart, true);
  window.addEventListener("dragend", onDragEnd, true);
  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("dragleave", onDragLeave, true);
  window.addEventListener("drop", onDrop, true);
  window.addEventListener("dragover", stay);
  window.addEventListener("drop", stay);
  return () => {
    over(null);
    window.removeEventListener("paste", onPaste, true);
    window.removeEventListener("dragstart", onDragStart, true);
    window.removeEventListener("dragend", onDragEnd, true);
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("dragleave", onDragLeave, true);
    window.removeEventListener("drop", onDrop, true);
    window.removeEventListener("dragover", stay);
    window.removeEventListener("drop", stay);
  };
}

export function FileHost() {
  useEffect(startFiles, []);
  const over = useDragged((dragged) => dragged.over);
  const elsewhere = { [NEW_ISSUE]: "Drop to start a new issue", [DOCUMENT]: "Drop to add to the text" }[over ?? ""];
  const said = useSaid(({ text }) => text);
  return (
    <>
      {/* The attribute as well: an open dialog hides everything from screen readers that does not have it. */}
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
      {elsewhere && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 bottom-6 z-50 mx-auto flex w-fit animate-fade-in items-center gap-2 rounded-full bg-ink px-4 py-2 text-sm font-medium text-invert shadow-panel"
        >
          <Paperclip className="size-4" /> {elsewhere}
        </div>
      )}
      <Lightbox />
    </>
  );
}
