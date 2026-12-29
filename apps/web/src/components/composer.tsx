import type { FileLink } from "@helix/contracts";
import { type ReactNode, useEffect, useRef } from "react";
import { isUploading, isWaitingToSend, type Taken, takeFiles, takeStored, useIsWaiting, useTray } from "@/data/tray.ts";
import { cn } from "@/lib/utils.ts";
import type { EditorProps } from "./editor/editor.tsx";
import { AttachButton, chooseInto, Tray } from "./files.tsx";
import { EDITOR, RichTextEditor } from "./rich-text.tsx";
import { Button, Kbd } from "./ui/basics.tsx";
import { DropVeil } from "./ui/drop-veil.tsx";

/** Sends the text. `isOpen` is false when the field was closed while its files were on their way. */
type Send = (files: FileLink[], isOpen: boolean) => Promise<unknown> | undefined;
interface Writer {
  send: Send;
  isOpen: boolean;
}
/** Who sends the text of each tray: the field that shows it, or the last one that did while its files are on their way. */
const writers = new Map<string, Writer>();

/**
 * Sends a text together with the files of its tray. Without files on their way that happens at once; otherwise it
 * waits for them, and what is sent is what the text says by then, also when somebody left the page and came back.
 * `send` returns a promise that rejects when the server refuses, and the files are back in the tray. It clears the text
 * or closes the field at once, or nothing would keep a second press from sending it twice.
 */
export function useSendWithFiles(name: string, send: Send) {
  const latest = useRef(send);
  useEffect(() => {
    latest.current = send;
  });
  const own = useRef<Writer | null>(null);
  useEffect(() => {
    const writer: Writer = { send: (files, isOpen) => latest.current(files, isOpen), isOpen: true };
    own.current = writer;
    writers.set(name, writer);
    return () => {
      writer.send = latest.current;
      writer.isOpen = false;
      if (writers.get(name) === writer && !isWaitingToSend(name)) writers.delete(name);
    };
  }, [name]);
  const files = useTray(name);
  const isWaiting = useIsWaiting(name);
  const start = () => {
    if (isWaitingToSend(name)) return;
    const mine = own.current;
    const go = (taken: Taken | null) => {
      const writer = mine?.isOpen ? mine : (writers.get(name) ?? mine);
      if (writer && !writer.isOpen) writers.delete(name);
      if (!taken || !writer) return;
      Promise.resolve(writer.send(taken.links, writer.isOpen)).then(taken.done, taken.putBack);
    };
    if (isUploading(files)) void takeFiles(name).then(go);
    else go(takeStored(name));
  };
  return { send: start, isWaiting, files };
}

/**
 * A field to write in with everything around it: files, the buttons, and the keys. Files that are pasted or dropped
 * anywhere on it go below the text (app/file-host.tsx listens for them).
 */
export function Composer({
  name,
  value,
  onChange,
  onSend,
  onCancel,
  onEscape,
  submitLabel,
  submitVariant = "secondary",
  isMain = false,
  isBare = false,
  hint,
  above,
  children,
  className,
  ...field
}: {
  /** What the unfinished text is kept under. Its files are kept with it. */
  name: string;
  value: string;
  onChange: (markdown: string) => void;
  onSend: (text: string, files: FileLink[]) => Promise<unknown> | undefined;
  onCancel?: () => void;
  onEscape: () => void;
  submitLabel: string;
  submitVariant?: "primary" | "secondary";
  /** Files that are pasted while nothing has the focus go here. */
  isMain?: boolean;
  /** Without a frame of its own. */
  isBare?: boolean;
  /** Shown next to the buttons while nothing is written. */
  hint?: ReactNode;
  above?: ReactNode;
  children?: ReactNode;
  className?: string;
} & Pick<EditorProps, "label" | "placeholder" | "autoFocus">) {
  const { send, isWaiting, files } = useSendWithFiles(name, (links) => onSend(value.trim(), links));
  const isEmpty = !value.trim() && files.length === 0;
  const submit = () => !isEmpty && send();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the text, also while a button next to it has the focus
    <div
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        submit();
      }}
      data-tray={name}
      data-composer={isMain ? "" : undefined}
      onPointerEnter={() => void EDITOR.load().catch(() => {})}
      className={cn(
        "relative",
        !isBare &&
          "rounded-[10px] bg-raised px-3 py-2.5 shadow-control transition-shadow focus-within:shadow-[0_0_0_1px_var(--hx-line-strong)]",
        className,
      )}
    >
      {above}
      <RichTextEditor
        {...field}
        value={value}
        onChange={onChange}
        onSubmit={submit}
        onEscape={onEscape}
        className={isBare ? undefined : "min-h-[42px]"}
        attach={() => void chooseInto(name)}
      />
      <Tray name={name} />
      <div className="mt-1.5 flex items-center gap-1.5">
        <AttachButton name={name} className="-ml-1.5" />
        {children}
        <span className="ml-auto text-2xs text-subtle">{isEmpty ? hint : <Kbd keys="mod+enter" />}</span>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" variant={submitVariant} disabled={isEmpty || isWaiting} onClick={submit}>
          {isWaiting ? "Uploading" : submitLabel}
        </Button>
      </div>
      <DropVeil name={name} />
    </div>
  );
}
