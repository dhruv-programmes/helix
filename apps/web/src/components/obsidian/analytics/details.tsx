/*
 * The details panel of the ObsidianUI Analytics Dashboard (MIT), adapted for HELIX: it shows any object, and its
 * assistant answers through the workspace's own AI provider, or from recorded facts when none is connected.
 */
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ArrowUpIcon, PanelIcon, TriangleIcon } from "./icons.tsx";

export function DetailsPanel({
  title,
  onClose,
  children,
  composer,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  composer?: ReactNode;
}) {
  const titleId = useId();
  return (
    <aside
      className="details"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <header className="details-bar">
        <button
          type="button"
          className="icon-btn press grid size-7 place-items-center rounded-md text-muted hover:bg-hover"
          aria-label="Hide details"
          onClick={onClose}
        >
          <PanelIcon side="right" open size={15} />
        </button>
        <span id={titleId} className="details-bar-title">
          {title}
        </span>
      </header>
      <div
        className={
          composer ? "details-scroll" : "obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto px-[18px] pb-8"
        }
      >
        <div className="details-body">{children}</div>
      </div>
      {composer && <div className="composer-slot">{composer}</div>}
    </aside>
  );
}

/** Label and value pairs. */
export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="kv">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd className="min-w-0">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Disclosure({
  title,
  children,
  defaultOpen = true,
}: {
  title: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="acc" data-open={open}>
      <button
        type="button"
        className="acc-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <TriangleIcon size={9} className="acc-tri" />
        {title}
      </button>
      <div className="acc-panel" id={id} inert={!open}>
        <div className="acc-inner">{children}</div>
      </div>
    </div>
  );
}

export interface AssistantAnswer {
  answer: string;
  /** "facts": composed from records, no model involved. */
  source: "ai" | "facts";
  model: string | null;
}
interface Message {
  id: number;
  role: "user" | "assistant";
  text: string;
  note?: string;
  pending?: boolean;
}
const threads = new Map<string, Message[]>();

/** A conversation about one object. It survives closing the panel, until the page is reloaded. */
export function useAssistant(subject: string, ask: (question: string) => Promise<AssistantAnswer>) {
  // The conversations live outside React. Compiled, their first reading would be kept and no answer would appear.
  "use no memo";
  const [, redraw] = useState(0);
  const nextId = useRef(Date.now());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const set = (messages: Message[]) => {
    threads.set(subject, messages);
    if (alive.current) redraw((n) => n + 1);
  };
  const messages = threads.get(subject) ?? [];
  const send = (question: string) => {
    const id = nextId.current++;
    set([
      ...(threads.get(subject) ?? []),
      { id: id * 2, role: "user", text: question },
      { id: id * 2 + 1, role: "assistant", text: "", pending: true },
    ]);
    const settle = (text: string, note?: string) =>
      set(
        (threads.get(subject) ?? []).map((message) =>
          message.id === id * 2 + 1 ? { id: message.id, role: "assistant", text, ...(note ? { note } : {}) } : message,
        ),
      );
    ask(question).then(
      ({ answer, source, model }) =>
        settle(answer, source === "facts" ? "From recorded facts. No AI provider is connected." : (model ?? undefined)),
      (error: unknown) =>
        settle(error instanceof Error ? error.message : "The question could not be answered. Try again."),
    );
  };
  return { messages, send };
}

export function Thread({ messages, renderText }: { messages: Message[]; renderText?: (text: string) => ReactNode }) {
  const end = useRef<HTMLLIElement>(null);
  const count = messages.length;
  const pending = messages.at(-1)?.pending;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a message arrives or settles
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [count, pending]);
  if (count === 0) return null;
  return (
    <ol className="thread" aria-label="Conversation" aria-live="polite">
      {messages.map((message) => (
        <li key={message.id} className={`msg msg-${message.role}`}>
          {message.pending ? (
            <span className="shimmer">Reading the records…</span>
          ) : message.role === "assistant" && renderText ? (
            renderText(message.text)
          ) : (
            message.text
          )}
          {message.note && <span className="mt-1 block text-2xs text-subtle">{message.note}</span>}
        </li>
      ))}
      <li ref={end} aria-hidden="true" className="h-0" />
    </ol>
  );
}

export function Composer({
  placeholder,
  onSubmit,
  children,
}: {
  placeholder: string;
  onSubmit: (text: string) => void;
  children?: ReactNode;
}) {
  const [value, setValue] = useState("");
  const hasValue = value.trim().length > 0;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!hasValue) return;
    onSubmit(value.trim());
    setValue("");
  };
  return (
    <form className="composer" onSubmit={submit} data-has-value={hasValue}>
      <textarea
        className="composer-input"
        rows={1}
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
        }}
      />
      <div className="composer-row">
        {children}
        <button type="submit" className="send press" aria-label="Send" disabled={!hasValue}>
          <ArrowUpIcon size={15} />
        </button>
      </div>
    </form>
  );
}
