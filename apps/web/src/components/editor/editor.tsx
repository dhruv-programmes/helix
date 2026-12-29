import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { Selection } from "@tiptap/pm/state";
import { EditorContent, type Editor as TiptapEditor, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { marked } from "marked";
import { type RefObject, useEffect, useRef, useState } from "react";
import { ATTACH_EVENT, chooseFiles, droppedFiles, type Incoming, pastedFiles } from "@/lib/files.ts";
import { takePlace } from "@/lib/focus-return.ts";
import { cn } from "@/lib/utils.ts";
import { FileChip, Picture, Reference } from "./extensions.ts";
import { createParser, tidyMarkdown } from "./markdown-text.ts";
import { SuggestionPopup, Suggestions } from "./suggestions.tsx";
import { InlineUploads, KEEP_PLACES, Uploads } from "./uploads.ts";

export interface EditorProps {
  /** Markdown. */
  value: string;
  onChange: (markdown: string) => void;
  /** Mod+Enter. */
  onSubmit?: () => void;
  onEscape?: () => void;
  /** With what got the focus instead, if anything did. */
  onBlur?: (to: Element | null) => void;
  placeholder?: string;
  label: string;
  autoFocus?: boolean | "end";
  /**
   * "inline" puts files that are pasted, dropped or chosen into the text. A function opens the choice of files for a
   * field that keeps them next to its text.
   */
  attach?: "inline" | (() => void);
  /** How many files are on their way into the text. Saving it now would leave them out. */
  onPending?: (count: number) => void;
  onUploadFailed?: () => void;
  /** Files that were pasted before the editor had loaded. */
  startWith?: Incoming | undefined;
  /** The plain field that was here until the editor had loaded. */
  standIn?: RefObject<HTMLElement | null>;
  className?: string;
}

/**
 * Shows a text that came from elsewhere. Only the part that differs is replaced, so the caret stays where someone is
 * writing, and undo takes back their own changes and not a colleague's.
 */
function takeOver({ state, view, schema, markdown }: TiptapEditor, text: string): void {
  if (!markdown) return;
  const next = schema.nodeFromJSON(markdown.parse(text));
  const start = state.doc.content.findDiffStart(next.content);
  const end = state.doc.content.findDiffEnd(next.content);
  if (start === null || !end) return;
  // In repeated text the two ends can pass each other: "aa" to "aaa" differs from both sides at once.
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  const silent = (tr: typeof state.tr) =>
    tr.setMeta("addToHistory", false).setMeta("preventUpdate", true).setMeta(KEEP_PLACES, true);
  const small = silent(state.tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap)));
  view.dispatch(small.doc.eq(next) ? small : silent(state.tr.replaceWith(0, state.doc.content.size, next.content)));
}

/**
 * Text with structure, stored as Markdown. Loaded on demand through components/rich-text.tsx: import that instead of
 * this file, or the editor ends up in the first download.
 */
export default function Editor(props: EditorProps) {
  const latest = useRef(props);
  const emitted = useRef(props.value);
  useEffect(() => {
    latest.current = props;
  });

  const [uploads] = useState(
    () =>
      new InlineUploads(
        (count) => latest.current.onPending?.(count),
        () => latest.current.onUploadFailed?.(),
      ),
  );
  const take = (incoming: Incoming, at?: number): boolean => {
    const { current } = editorRef;
    if (latest.current.attach !== "inline" || !current) return false;
    if (incoming.files.length + incoming.folders.length === 0) return false;
    uploads.add(current, incoming, at);
    return true;
  };
  const pickFiles = () => {
    const { attach } = latest.current;
    if (typeof attach === "function") return attach();
    void chooseFiles().then((chosen) => {
      editorRef.current?.view.focus();
      take(chosen);
    });
  };

  const editor: TiptapEditor | null = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({
        underline: false,
        link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noreferrer noopener nofollow" } },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: () => latest.current.placeholder ?? "" }),
      Markdown.configure({ marked: createParser() as unknown as typeof marked }),
      Reference,
      Picture,
      FileChip,
      Uploads,
      Suggestions.configure({ pickFiles: props.attach ? () => pickFiles() : null }),
    ],
    content: props.value,
    contentType: "markdown",
    editorProps: {
      attributes: {
        class: "hx-prose outline-none min-h-[inherit]",
        "aria-label": props.label,
        role: "textbox",
        "aria-multiline": "true",
      },
      handleKeyDown: (_view, event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && latest.current.onSubmit) {
          event.preventDefault();
          latest.current.onSubmit();
          return true;
        }
        if (event.key === "Escape" && latest.current.onEscape) {
          event.preventDefault();
          event.stopPropagation();
          latest.current.onEscape();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const incoming = pastedFiles(event.clipboardData);
        return take(incoming);
      },
      handleDrop: (view, event, _slice, isMoved) => {
        // A picture that is moved inside the text. Browsers offer it as a file as well.
        if (isMoved) return false;
        const place = view.posAtCoords({ left: event.clientX, top: event.clientY });
        return take(droppedFiles(event.dataTransfer), place?.pos);
      },
    },
    onUpdate: ({ editor: current }) => {
      const markdown = tidyMarkdown(current.getMarkdown());
      emitted.current = markdown;
      latest.current.onChange(markdown);
    },
    onBlur: ({ editor: current, event }) => {
      // Moving into the suggestion list or the file picker is not leaving.
      if (event.relatedTarget instanceof Node && (event.relatedTarget as Element).closest?.("[role=listbox]")) return;
      // Neither is being moved in the page, which React does once in development: the focus is back right after. When
      // the editor is taken off the page, whoever showed it knows.
      const { dom } = current.view;
      queueMicrotask(() => {
        // Nor is a look at another window, for example to take the screenshot that belongs here.
        if (dom.isConnected && document.activeElement !== dom)
          latest.current.onBlur?.(event.relatedTarget as Element | null);
      });
    },
  });
  const editorRef = useRef<TiptapEditor | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each editor; the rest is read when it is needed
  useEffect(() => {
    editorRef.current = editor;
    if (!editor) return;
    const { startWith } = latest.current;
    if (startWith) uploads.add(editor, startWith, Selection.atEnd(editor.state.doc).to);
    // From outside the text: a button next to it, or files that were dropped elsewhere on the page.
    const { dom } = editor.view;
    const onAttach = ({ detail }: Event & { detail?: Incoming | null }) => (detail ? take(detail) : pickFiles());
    dom.addEventListener(ATTACH_EVENT, onAttach);
    return () => {
      dom.removeEventListener(ATTACH_EVENT, onAttach);
      uploads.stopAll();
    };
  }, [editor]);

  // The text changed elsewhere: someone else saved it, or it was cleared after sending.
  useEffect(() => {
    if (!editor || props.value === emitted.current) return;
    emitted.current = props.value;
    takeOver(editor, props.value);
  }, [editor, props.value]);

  // At once: the editor's own focus command waits for a frame, and letters typed until then would be lost.
  useEffect(() => {
    const { autoFocus, standIn } = latest.current;
    if (!editor) return;
    const { state, view } = editor;
    // Whoever was writing may be in the command bar just now. They come back to the end of their text.
    const field = standIn?.current;
    if (field && takePlace(field, view.dom) && !autoFocus)
      view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)));
    if (!autoFocus) return;
    view.dispatch(
      state.tr.setSelection(autoFocus === "end" ? Selection.atEnd(state.doc) : Selection.atStart(state.doc)),
    );
    view.focus();
    // React mounts things twice in development. That takes the editor off the page for a moment, and the focus with it.
    queueMicrotask(() => document.activeElement === document.body && view.dom.isConnected && view.focus());
  }, [editor]);

  return (
    <>
      <EditorContent
        editor={editor}
        className={cn("hx-editor cursor-text", props.className)}
        onClick={() => !editor?.isFocused && editor?.commands.focus("end")}
        {...(props.attach === "inline" ? { "data-inline-files": "" } : {})}
        // Beside the words, below the last line for example. On them the editor has dealt with it already.
        onDrop={(event) => {
          if (event.defaultPrevented || !editor) return;
          if (take(droppedFiles(event.dataTransfer), editor.state.doc.content.size - 1)) event.preventDefault();
        }}
      />
      <SuggestionPopup />
    </>
  );
}
