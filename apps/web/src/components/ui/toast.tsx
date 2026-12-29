import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { Link } from "@/nav/link.tsx";

export interface Toast {
  message: string;
  detail?: string | undefined;
  tone?: "info" | "error";
  action?: { label: string; run: () => void };
  /** Makes the message a link to what it is about. */
  href?: string;
}
interface Entry extends Toast {
  id: number;
}
const useToasts = create<{ entries: Entry[] }>()(() => ({ entries: [] }));
let nextId = 1;

/**
 * A short confirmation. Routine edits need none: the change on screen is the confirmation. Returns a function that
 * takes the message back, for when it stops being true.
 */
export function toast(entry: Toast): () => void {
  const id = nextId++;
  useToasts.setState(({ entries }) => ({
    entries: [...entries.filter((other) => other.message !== entry.message), { ...entry, id }].slice(-3),
  }));
  return () => dismiss(id);
}
const dismiss = (id: number) =>
  useToasts.setState(({ entries }) => ({ entries: entries.filter((entry) => entry.id !== id) }));

function Item({ entry }: { entry: Entry }) {
  const { id, tone, action } = entry;
  useEffect(() => {
    // Errors and Undo stay long enough to be read and used.
    const timer = setTimeout(() => dismiss(id), tone === "error" ? 9000 : action ? 6500 : 3500);
    return () => clearTimeout(timer);
  }, [id, tone, action]);
  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      role={tone === "error" ? "alert" : "status"}
      className="pointer-events-auto flex w-80 max-w-[calc(100vw-24px)] items-start gap-3 rounded-lg bg-raised px-3 py-2.5 shadow-layer"
    >
      <div className="min-w-0 flex-1">
        <p className={tone === "error" ? "font-medium text-bad" : "font-medium"}>
          {entry.href ? (
            <Link href={entry.href} onClick={() => dismiss(id)} className="hover:underline">
              {entry.message}
            </Link>
          ) : (
            entry.message
          )}
        </p>
        {entry.detail && <p className="mt-0.5 line-clamp-3 text-xs text-muted">{entry.detail}</p>}
      </div>
      {action && (
        <button
          type="button"
          className="-my-0.5 shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-hover"
          onClick={() => {
            dismiss(id);
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </motion.li>
  );
}

/**
 * A message must not cover the buttons of a bar along the bottom edge, such as Merge or Approve. A bar can appear, grow
 * or go while a message is there, so the page is watched for that long.
 */
function stayAboveBars(list: HTMLElement | null): (() => void) | undefined {
  if (!list) return;
  let watched: HTMLElement[] = [];
  let frame = 0;
  const place = () => {
    frame = 0;
    const bars = [...document.querySelectorAll<HTMLElement>("[data-bottom-bar]")];
    if (bars.length !== watched.length || bars.some((bar, i) => bar !== watched[i])) {
      sizes.disconnect();
      for (const bar of bars) sizes.observe(bar);
      watched = bars;
    }
    // A page and the panel beside it can each have one.
    const height = Math.max(0, ...bars.map((bar) => bar.offsetHeight));
    list.style.bottom = `${height + 12}px`;
  };
  // A log that grows changes the page many times between two frames.
  const soon = () => {
    frame ||= requestAnimationFrame(place);
  };
  const sizes = new ResizeObserver(soon);
  const pages = new MutationObserver(soon);
  pages.observe(document.body, { childList: true, subtree: true });
  place();
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    pages.disconnect();
  };
}

export function Toaster() {
  const entries = useToasts((state) => state.entries);
  const list = useRef<HTMLOListElement>(null);
  const isShown = entries.length > 0;
  useLayoutEffect(() => (isShown ? stayAboveBars(list.current) : undefined), [isShown]);
  return (
    <ol
      ref={list}
      className="pointer-events-none fixed bottom-3 right-3 z-[70] flex flex-col items-end gap-2"
      aria-label="Notifications"
    >
      <AnimatePresence initial={false}>
        {entries.map((entry) => (
          <Item key={entry.id} entry={entry} />
        ))}
      </AnimatePresence>
    </ol>
  );
}
