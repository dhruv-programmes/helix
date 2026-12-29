import type { ObjectRef } from "@helix/contracts";
import { Paperclip } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { keepUnfinished, readUnfinished } from "@/data/unfinished.ts";
import { ATTACH_EVENT, droppedFiles, giveToEditor, type Incoming, isChoosingFiles, pastedFiles } from "@/lib/files.ts";
import { type Loadable, lazy, useLoaded } from "@/lib/loadable.ts";
import { wasSaved } from "@/lib/saved.ts";
import { cn } from "@/lib/utils.ts";
import { type Choice, merge } from "@/modules/knowledge/merge.ts";
import type { EditorProps } from "./editor/editor.tsx";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/basics.tsx";
import { DropVeil } from "./ui/drop-veil.tsx";

export const EDITOR: Loadable<React.ComponentType<EditorProps>> = lazy(
  () => import("./editor/editor.tsx"),
  (module) => module.default,
);

/**
 * The editor, or a plain text field with the same text in the moment before it has loaded. Whoever is already writing
 * goes on in the editor, with the same keys.
 */
export function RichTextEditor(props: EditorProps) {
  const Editor = useLoaded(EDITOR);
  const [isWriting, setWriting] = useState(false);
  /** Pasted in that moment. The editor takes them over. */
  const [early, setEarly] = useState<Incoming>();
  const standIn = useRef<HTMLTextAreaElement>(null);
  if (Editor)
    return (
      <Editor
        {...props}
        startWith={early ?? props.startWith}
        standIn={standIn}
        {...(isWriting ? { autoFocus: "end" as const } : {})}
      />
    );
  const { attach } = props;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    if (event.key === "Escape" && props.onEscape) {
      event.stopPropagation();
      props.onEscape();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && props.onSubmit) props.onSubmit();
    else if (event.key === "Enter" && !event.shiftKey) {
      // Enter starts a paragraph in the editor. Written as Markdown that takes an empty line, except in a list.
      const line = field.value.slice(0, field.selectionStart).split("\n").at(-1) ?? "";
      if (/^\s*([-*+>]|\d+[.)])\s/.test(line)) return;
      field.setRangeText("\n\n", field.selectionStart, field.selectionEnd, "end");
      props.onChange(field.value);
    } else return;
    event.preventDefault();
  };
  return (
    <textarea
      ref={(field) => {
        // Not cleared when it goes: the editor that replaces it asks for it.
        if (field) standIn.current = field;
      }}
      dir="auto"
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      // biome-ignore lint/a11y/noAutofocus: only where the editor it stands in for would take the focus
      autoFocus={Boolean(props.autoFocus)}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={onKeyDown}
      {...(attach === "inline"
        ? {
            "data-inline-files": "",
            onPaste: (event) => {
              const pasted = pastedFiles(event.clipboardData);
              if (pasted.files.length + pasted.folders.length === 0) return;
              event.preventDefault();
              setEarly(pasted);
            },
            onDrop: (event) => {
              const dropped = droppedFiles(event.dataTransfer);
              if (dropped.files.length + dropped.folders.length === 0) return;
              event.preventDefault();
              setEarly(dropped);
            },
          }
        : {})}
      onFocus={() => setWriting(true)}
      onBlur={(event) => {
        setWriting(false);
        props.onBlur?.(event.relatedTarget);
      }}
      className={cn(
        "block w-full resize-none bg-transparent leading-[1.6] outline-none field-sizing-content",
        props.className,
      )}
    />
  );
}

/** What someone is writing, and the text they started from. */
interface Edit {
  start: string;
  draft: string;
}
function readEdit(key: string): Edit | null {
  try {
    return JSON.parse(readUnfinished(key) || "null") as Edit | null;
  } catch {
    return null;
  }
}
/** What to save: null when both sides rewrote the same lines, which only a person can decide. */
function combine({ start, draft }: Edit, value: string, choice?: Choice): string | null {
  if (value === start) return draft;
  const both = merge(start, draft, value);
  if (both.overlaps.length > 0 && !choice) return null;
  return both.text(both.overlaps.map(() => choice ?? "both"));
}

/**
 * Text that is read most of the time and edited in place: click it, change it, click away. Escape puts it back.
 * Pasted files go into the text. What a colleague saved while someone was writing is combined with it.
 * What the server refuses stays in this tab, and is offered again above the text.
 */
export function EditableText({
  value,
  onSave,
  label,
  placeholder,
  subject,
  canEdit = true,
  startOpen = false,
  onEarlyClick,
  empty,
  className,
}: {
  value: string;
  /** Gets the text that was replaced as well. Its promise rejects when the server refuses. */
  onSave: (markdown: string, basedOn: string) => Promise<unknown>;
  label: string;
  placeholder: string;
  subject: ObjectRef;
  canEdit?: boolean;
  /** Someone clicked it when it could not be edited yet. */
  startOpen?: boolean;
  /** A click on text that cannot be edited yet, for example because only its beginning is here. */
  onEarlyClick?: (() => void) | undefined;
  empty?: ReactNode;
  className?: string;
}) {
  const key = `helix.draft.text.${subject.type}.${subject.id}.${label}`;
  const [unsaved, setUnsaved] = useState(() => (canEdit ? readEdit(key) : null));
  const [edit, setEdit] = useState<Edit | null>(() =>
    startOpen && canEdit && !unsaved ? { start: value, draft: value } : null,
  );
  const [isAsking, setAsking] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  /** Files on their way into the text, and whether its writer is done and only waits for them. */
  const [uploading, setUploading] = useState(0);
  const [isDone, setDone] = useState(false);
  /** Dropped on the text while it was only being read. */
  const [brought, setBrought] = useState<Incoming>();
  const write = (next: Edit) => {
    setEdit(next);
    keepUnfinished(key, next.draft === next.start ? "" : JSON.stringify(next));
  };
  const waiting = unsaved && unsaved.draft !== value ? unsaved : null;
  const open = (files?: Incoming) => {
    setBrought(files);
    setUnsaved(null);
    setUploading(0);
    setDone(false);
    write(waiting ?? { start: value, draft: value });
  };
  const receive = useRef(open);
  useEffect(() => {
    receive.current = open;
  });
  const reading = useCallback((element: HTMLElement | null) => {
    const onFiles = ({ detail }: Event & { detail?: Incoming | null }) => receive.current(detail ?? undefined);
    element?.addEventListener(ATTACH_EVENT, onFiles);
    return () => element?.removeEventListener(ATTACH_EVENT, onFiles);
  }, []);
  const send = (from: Edit, text: string) => {
    if (text === value) return keepUnfinished(key, "");
    void wasSaved(onSave(text, value)).then((isStored) => {
      if (!isStored) setUnsaved(from);
      // Someone may have started on the next change already, and that one is kept under the same name.
      else if (readUnfinished(key) === JSON.stringify(from)) keepUnfinished(key, "");
    });
  };
  // Kept for the moment the component goes away while editing, for example by pressing "g i".
  const leaving = useRef(() => {});
  useEffect(() => {
    leaving.current = () => {
      if (!edit || edit.draft === edit.start) return;
      const text = combine(edit, value);
      // Nobody is there to ask. It is offered again when they come back.
      if (text !== null) send(edit, text);
    };
  });
  useEffect(() => () => leaving.current(), []);
  const finish = (isSaving: boolean, choice?: Choice) => {
    if (!edit) return;
    // Closing now would leave the files out. It goes on as soon as the last one has its place.
    if (isSaving && uploading > 0) return setDone(true);
    setDone(false);
    const isChanged = isSaving && edit.draft !== edit.start;
    const text = isChanged ? combine(edit, value, choice) : null;
    if (isChanged && text === null) return setAsking(true);
    setEdit(null);
    setAsking(false);
    leaving.current = () => {};
    if (text === null) keepUnfinished(key, "");
    else send(edit, text);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the last file has arrived, with the text it is in
  useEffect(() => {
    if (isDone && uploading === 0) finish(true);
  }, [isDone, uploading, edit]);
  if (edit)
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: hears when the focus leaves the button in it
      <div
        ref={field}
        className={className}
        // Whoever writes again is not done after all.
        onFocus={(event) => (event.target as Element).closest("[data-attach]") || setDone(false)}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || (event.target as Element).closest("[data-attach]")) return;
          if (event.key.length === 1 || /^(Enter|Backspace|Delete)$/.test(event.key)) setDone(false);
        }}
        onBlur={(event) => {
          // From the button below the text to somewhere else. The editor reports when somebody leaves it.
          const { target, relatedTarget } = event;
          if (!(target as Element).closest("[data-attach]") || isChoosingFiles()) return;
          if (!event.currentTarget.contains(relatedTarget)) finish(true);
        }}
      >
        <RichTextEditor
          value={edit.draft}
          onChange={(draft) => write({ ...edit, draft })}
          onSubmit={() => finish(true)}
          onEscape={() => finish(false)}
          onBlur={(to) => !field.current?.contains(to) && finish(true)}
          onPending={setUploading}
          onUploadFailed={() => setDone(false)}
          startWith={brought}
          label={label}
          placeholder={placeholder}
          autoFocus="end"
          attach="inline"
        />
        <button
          type="button"
          data-attach=""
          // The text keeps the focus, and with it the place where the files go.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const editor = field.current?.querySelector(".ProseMirror");
            if (editor) giveToEditor(editor, null);
          }}
          className="mt-2 flex h-7 cursor-pointer items-center gap-1.5 rounded-md text-xs text-subtle hover:text-ink"
        >
          <Paperclip className="size-3.5" />
          {isDone ? "Saving when the files are uploaded" : "Paste, drop or choose files"}
        </button>
        {isAsking && (
          <Notice text="Someone else changed the same lines while you were writing. Nothing is lost yet.">
            <Button size="sm" variant="primary" onClick={() => finish(true, "both")}>
              Keep both
            </Button>
            <Button size="sm" onClick={() => finish(true, "mine")}>
              Keep mine
            </Button>
            <Button size="sm" onClick={() => finish(true, "theirs")}>
              Keep theirs
            </Button>
          </Notice>
        )}
      </div>
    );
  const notice = canEdit && waiting && (
    <Notice text="Your last change to this text was not saved." className="mt-0 mb-3">
      <Button size="sm" variant="primary" onClick={() => open()}>
        Open it
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setUnsaved(null);
          keepUnfinished(key, "");
        }}
      >
        Discard
      </Button>
    </Notice>
  );
  if (!value.trim())
    return canEdit ? (
      <>
        {notice}
        <div ref={reading} data-takes-files={key} className="relative">
          <button
            type="button"
            onClick={() => open()}
            onFocus={() => void EDITOR.load()}
            className={cn("block w-full cursor-text text-left text-subtle hover:text-muted", className)}
          >
            {placeholder}
          </button>
          <DropVeil name={key} />
        </div>
      </>
    ) : (
      (empty ?? null)
    );
  return (
    <>
      {notice}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the mouse; the button below is the control */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button below handles the keyboard */}
      <div
        {...(canEdit ? { ref: reading, "data-takes-files": key } : {})}
        className={cn("group/text relative", canEdit && "cursor-text", className)}
        onPointerEnter={() => void EDITOR.load().catch(() => {})}
        onClick={(event) => {
          if (!(canEdit || onEarlyClick) || event.defaultPrevented) return;
          if ((event.target as Element).closest("a, button, [data-obj], img, pre")) return;
          // Selecting text to copy it is not a request to edit.
          if (window.getSelection()?.toString()) return;
          if (canEdit) open();
          else onEarlyClick?.();
        }}
      >
        <Markdown
          source={value}
          {...(canEdit ? { onToggleTask: (next: string) => void wasSaved(onSave(next, value)) } : {})}
        />
        <DropVeil name={key} />
        {canEdit && (
          <Button
            variant="secondary"
            className="absolute -top-1 right-0 opacity-0 focus-visible:opacity-100"
            onClick={() => open()}
          >
            Edit
          </Button>
        )}
      </div>
    </>
  );
}

function Notice({ text, children, className }: { text: string; children: ReactNode; className?: string }) {
  return (
    <div
      role="alert"
      className={cn(
        "mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] bg-raised px-3 py-2 text-sm shadow-control",
        className,
      )}
    >
      <p className="min-w-0 flex-1 text-pretty">{text}</p>
      <div className="flex gap-1.5">{children}</div>
    </div>
  );
}
