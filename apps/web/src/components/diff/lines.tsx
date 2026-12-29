import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown } from "lucide-react";
import {
  type ClipboardEvent,
  memo,
  type PointerEvent,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CommentSubject } from "@/actions/comments.ts";
import { type Command, useCommands } from "@/commands/registry.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { CopyButton } from "../code.tsx";
import { Badge, Checkbox } from "../ui/basics.tsx";
import { Counts, explain, OUTSIDE, StatusMark } from "./file-marks.tsx";
import { type Geometry, geometry, HEADER_HEIGHT, HUNK_HEIGHT, LINE_HEIGHT, wrap } from "./geometry.ts";
import { DiffRow } from "./line.tsx";
import type { Line } from "./patch.ts";
import { anchorOf, closedBecause, type FileModel, lineOf, type Row, rowsOf } from "./rows.ts";
import { LineComposer, rangeLabel, ThreadView } from "./thread.tsx";
import type { Placed, Thread } from "./threads.ts";
import { folderOf } from "./tree.ts";

type Content =
  | { kind: "head" }
  | { kind: "note"; text: string; canShow: boolean }
  | { kind: "row"; row: Row }
  | { kind: "threads"; threads: Thread[]; lost: boolean }
  | { kind: "composer" }
  | { kind: "gap" };
type Item = Content & { file: number; key: string };
interface Marked {
  path: string;
  /** Where the range began, and the line it has reached. Both are keys of rows. */
  from: string;
  to: string;
  side: "old" | "new" | undefined;
}
interface Draft {
  path: string;
  /** The row it is written below. */
  below: string;
  side: "old" | "new";
  line: number;
  from: number;
}
export interface LinesHandle {
  toFile: (path: string) => void;
  toComment: (id: string) => boolean;
  step: (what: "change" | "file", by: 1 | -1) => void;
}

const GAP = 14;
/** Room kept above a line that was jumped to, so what leads up to it can be read. */
const ABOVE = 72;

export function Lines({
  ref,
  models,
  layout,
  width,
  char,
  scroller,
  placed,
  viewed,
  closed,
  onClose,
  onView,
  subject,
  headSha,
  canComment,
  ownsKeys,
  onCurrent,
  onSwitchLayout,
  remember,
}: {
  ref: Ref<LinesHandle>;
  models: readonly FileModel[];
  layout: "unified" | "split";
  width: number;
  /** Width of one character of code. */
  char: number;
  scroller: HTMLElement;
  placed: Placed;
  viewed: ReadonlySet<string>;
  closed: ReadonlySet<string>;
  onClose: (path: string, closed: boolean) => void;
  onView: (path: string, viewed: boolean) => void;
  subject: CommentSubject | null;
  headSha: string | null;
  canComment: boolean;
  /** Whether the shortcuts belong to these differences right now. */
  ownsKeys: () => boolean;
  onCurrent: (path: string | null) => void;
  onSwitchLayout: () => void;
  /** Keeps the scroll position with this place in the history. */
  remember: (element: HTMLElement | null) => (() => void) | undefined;
}) {
  // The virtualiser changes in place, which the compiler cannot see. What is expensive is memoised by hand below.
  "use no memo";
  const root = useRef<HTMLDivElement>(null);
  const [marked, setMarked] = useState<Marked | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The file someone went to. Near the end it cannot reach the top, and is still the one they mean until they scroll.
  const [chosen, setChosen] = useState<{ path: string; at: number } | null>(null);
  const [whole, setWhole] = useState<ReadonlySet<Line>>(new Set());
  /** The row where selecting text began. It must stay in the page, or the selection is lost when it scrolls away. */
  const [pinned, setPinned] = useState<string | null>(null);

  const { items, heads, indexOf } = useMemo(() => {
    const items: Item[] = [];
    const heads: number[] = [];
    const indexOf = new Map<string, number>();
    models.forEach((model, file) => {
      const { path } = model.file;
      const add = (key: string, content: Content) => {
        const full = `${path}\n${key}`;
        indexOf.set(full, items.length);
        items.push({ ...content, file, key: full });
      };
      heads.push(items.length);
      add("head", { kind: "head" });
      if (!closed.has(path)) {
        const lost = placed.lost.get(path);
        if (lost) add("lost", { kind: "threads", threads: lost, lost: true });
        for (const text of explain(model.file, model.lineCount > 0, model.patch.mode))
          add(`note:${text}`, { kind: "note", text, canShow: false });
        const threads = placed.onLine.get(path);
        for (const row of rowsOf(model, layout)) {
          add(row.key, { kind: "row", row });
          if (row.type === "line" || row.type === "pair") {
            if (threads)
              for (const key of keysOf(row)) {
                const here = threads.get(key);
                if (here) add(`threads:${key}`, { kind: "threads", threads: here, lost: false });
              }
            if (draft?.path === path && draft.below === row.key) add("composer", { kind: "composer" });
          }
        }
        if (model.lineCount > 0 && (model.patch.cut || model.file.truncated))
          add("cut", {
            kind: "note",
            text: "The rest of this difference is too large to keep. Open the file in the repository to see it.",
            canShow: false,
          });
      } else if (!viewed.has(path)) {
        const reason = closedBecause(model);
        const size = plural(model.lineCount, "line");
        add("closed", {
          kind: "note",
          text:
            reason === "generated"
              ? `Written by a tool, ${size}. Closed so it does not get in the way.`
              : reason === "large"
                ? `A large difference, ${size}.`
                : `Closed, ${size}.`,
          canShow: model.lineCount > 0,
        });
      }
      add("gap", { kind: "gap" });
    });
    return { items, heads, indexOf };
  }, [models, layout, closed, viewed, placed, draft]);

  const geometries = useMemo(
    () => models.map((model) => geometry(width, char, model.digits, layout)),
    [models, width, char, layout],
  );
  const heightOf = (item: Item): { height: number; certain: boolean } => {
    if (item.kind === "head") return { height: HEADER_HEIGHT, certain: true };
    if (item.kind === "gap") return { height: GAP, certain: true };
    if (item.kind === "note") return { height: 40, certain: false };
    if (item.kind === "composer") return { height: 128, certain: false };
    if (item.kind === "threads") return { height: 150 * item.threads.length, certain: false };
    const { row } = item;
    if (row.type === "hunk") return { height: HUNK_HEIGHT, certain: true };
    if (row.type === "end") return { height: LINE_HEIGHT, certain: true };
    const { columns } = geometries[item.file] as Geometry;
    let [lines, certain] = [1, true];
    for (const line of row.type === "line" ? [row.line] : [row.old, row.new]) {
      if (!line) continue;
      const size = wrap(line.text, columns);
      lines = Math.max(lines, size.lines);
      certain &&= size.certain;
    }
    return { height: lines * LINE_HEIGHT, certain };
  };

  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const update = () =>
      setMargin((before) => {
        const next = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        return Math.abs(next - before) < 1 ? before : next;
      });
    update();
    // What stands above, such as comments on files that are gone, can change its height at any time.
    const observer = new ResizeObserver(update);
    for (const each of scroller.children) observer.observe(each);
    return () => observer.disconnect();
  }, [scroller]);
  // Only now is there something to scroll.
  useLayoutEffect(() => remember(scroller), [scroller, remember]);

  const pins = [pinned, draft && `${draft.path}\ncomposer`].flatMap((key) => (key ? (indexOf.get(key) ?? []) : []));
  // A new function tells the virtualiser that sizes have to be worked out again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the geometry changes the sizes, not the keys
  const getItemKey = useCallback((index: number) => items[index]?.key ?? index, [items, geometries]);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller,
    estimateSize: (index) => heightOf(items[index] as Item).height,
    getItemKey,
    scrollMargin: margin,
    overscan: 12,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      const missing = pins.filter((index) => index < (indexes[0] ?? 0) || index > (indexes.at(-1) ?? 0));
      return missing.length > 0 ? [...indexes, ...missing].sort((a, b) => a - b) : indexes;
    },
  });
  const virtualItems = virtualizer.getVirtualItems();
  const startOf = (index: number) =>
    index < items.length
      ? (virtualizer.measurementsCache[index]?.start ?? margin)
      : virtualizer.getTotalSize() + margin;

  /* ── Where the reader is ── */

  const fileAt = (offset: number) => {
    let [low, high] = [0, heads.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (startOf(heads[middle] as number) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const isAt = (offset: number) => chosen !== null && Math.abs(chosen.at - offset) < 2;
  const chosenPath = isAt(virtualizer.scrollOffset ?? 0) ? (chosen?.path ?? null) : null;
  const currentPath =
    chosenPath ?? models[fileAt((virtualizer.scrollOffset ?? 0) + HEADER_HEIGHT - 2)]?.file.path ?? null;
  useEffect(() => onCurrent(currentPath), [currentPath, onCurrent]);

  const scrollTo = (offset: number) => {
    scroller.scrollTop = offset;
  };
  /** Shows a line without moving more than needed. */
  const reveal = (index: number) => {
    const [start, end] = [startOf(index), startOf(index + 1)];
    const [top, bottom] = [scroller.scrollTop + HEADER_HEIGHT, scroller.scrollTop + scroller.clientHeight];
    if (start < top + 8 || end > bottom - 60) scrollTo(start - HEADER_HEIGHT - ABOVE);
  };
  const toFile = (path: string) => {
    const index = indexOf.get(`${path}\nhead`);
    if (index === undefined) return;
    scrollTo(startOf(index));
    setChosen({ path, at: scroller.scrollTop });
  };
  const markRow = (item: Item & { kind: "row" }) => {
    const { path } = (models[item.file] as FileModel).file;
    setMarked({ path, from: item.row.key, to: item.row.key, side: undefined });
  };
  /** The row the keyboard is on, if it is still in sight. Someone who scrolled on continues from what they see. */
  const position = (): number | null => {
    const index = marked ? indexOf.get(`${marked.path}\n${marked.to}`) : undefined;
    if (index === undefined) return null;
    const start = startOf(index);
    return start >= scroller.scrollTop && start < scroller.scrollTop + scroller.clientHeight ? index : null;
  };
  const step = (what: "change" | "file", by: 1 | -1) => {
    if (what === "file") {
      const line = position();
      const reached = line === null && isAt(scroller.scrollTop) ? chosen : null;
      const now =
        line !== null
          ? (items[line] as Item).file
          : reached
            ? models.findIndex((model) => model.file.path === reached.path)
            : fileAt(scroller.scrollTop + 1);
      const isAtStart = line === null && (reached !== null || scroller.scrollTop <= startOf(heads[now] as number) + 1);
      const next = models[by === 1 ? now + 1 : isAtStart ? now - 1 : now];
      if (next) {
        setMarked(null);
        toFile(next.file.path);
      }
      return;
    }
    const from = position();
    const line = scroller.scrollTop + HEADER_HEIGHT;
    for (let i = from === null ? (by === 1 ? 0 : items.length - 1) : from + by; i >= 0 && i < items.length; i += by) {
      const item = items[i] as Item;
      if (item.kind !== "row" || !isStop(models[item.file] as FileModel, item.row)) continue;
      if (from === null && (by === 1 ? startOf(i) < line : startOf(i) >= line)) continue;
      markRow(item);
      reveal(i);
      return;
    }
  };
  const move = (by: 1 | -1, extend: boolean) => {
    const from = position();
    if (from === null || !marked) return;
    for (let i = from + by; i >= 0 && i < items.length; i += by) {
      const item = items[i] as Item;
      if (item.kind !== "row" || !lineOf(item.row)) {
        if (extend && item.kind !== "threads" && item.kind !== "composer") return;
        continue;
      }
      const { path } = (models[item.file] as FileModel).file;
      if (extend) {
        if (path === marked.path) setMarked({ ...marked, to: item.row.key });
      } else markRow(item);
      reveal(i);
      return;
    }
  };
  const compose = (range: Marked | null) => {
    if (!range || !canComment) return;
    const [a, b] = [range.from, range.to].map((key) => indexOf.get(`${range.path}\n${key}`));
    if (a === undefined || b === undefined) return;
    const rows = items
      .slice(Math.min(a, b), Math.max(a, b) + 1)
      .flatMap((item) => (item.kind === "row" && lineOf(item.row) ? [item.row] : []));
    const anchor = anchorOf(rows, range.side);
    if (anchor) setDraft({ path: range.path, below: (rows.at(-1) as Row).key, ...anchor });
  };
  const toComment = (id: string): boolean => {
    const index = items.findIndex(
      (item) =>
        item.kind === "threads" && item.threads.some((thread) => thread.comments.some((each) => each.id === id)),
    );
    if (index < 0) return false;
    scrollTo(startOf(index) - HEADER_HEIGHT - ABOVE);
    return true;
  };
  useImperativeHandle(ref, () => ({ toFile, toComment, step }));

  const view = (path: string, isViewed: boolean) => {
    // Closing a file that began above the screen would throw the reader somewhere into the next ones.
    const head = indexOf.get(`${path}\nhead`);
    if (isViewed && head !== undefined && startOf(head) < scroller.scrollTop) toFile(path);
    onView(path, isViewed);
  };
  const close = (path: string, isClosed: boolean) => {
    const head = indexOf.get(`${path}\nhead`);
    if (isClosed && head !== undefined && startOf(head) < scroller.scrollTop) toFile(path);
    onClose(path, isClosed);
  };

  /* ── Keys ── */

  const live = useRef({
    step,
    move,
    compose,
    view,
    marked,
    draft,
    viewed,
    currentPath,
    ownsKeys,
    onSwitchLayout,
    canComment,
  });
  useLayoutEffect(() => {
    live.current = {
      step,
      move,
      compose,
      view,
      marked,
      draft,
      viewed,
      currentPath,
      ownsKeys,
      onSwitchLayout,
      canComment,
    };
  });
  useCommands(
    useMemo((): Command[] => {
      const owns = () => live.current.ownsKeys();
      const onLine = () => owns() && live.current.marked !== null;
      const command = (id: string, title: string, shortcut: string, run: () => void, more: Partial<Command> = {}) => ({
        id: `diff.${id}`,
        title,
        shortcut,
        run,
        group: "View" as const,
        when: owns,
        ...more,
      });
      return [
        command("next-change", "Next change", "n", () => live.current.step("change", 1), { repeat: true }),
        command("previous-change", "Previous change", "p", () => live.current.step("change", -1), { repeat: true }),
        command("next-file", "Next changed file", "shift+n", () => live.current.step("file", 1), { repeat: true }),
        command("previous-file", "Previous changed file", "shift+p", () => live.current.step("file", -1), {
          repeat: true,
        }),
        command("line-down", "Next line", "down", () => live.current.move(1, false), {
          repeat: true,
          hidden: true,
          when: onLine,
        }),
        command("line-up", "Previous line", "up", () => live.current.move(-1, false), {
          repeat: true,
          hidden: true,
          when: onLine,
        }),
        command("extend-down", "Extend the marked lines down", "shift+down", () => live.current.move(1, true), {
          repeat: true,
          hidden: true,
          when: onLine,
        }),
        command("extend-up", "Extend the marked lines up", "shift+up", () => live.current.move(-1, true), {
          repeat: true,
          hidden: true,
          when: onLine,
        }),
        command("comment", "Comment on the marked lines", "enter", () => live.current.compose(live.current.marked), {
          when: () => onLine() && live.current.canComment,
        }),
        command("clear", "Leave the line", "esc", () => setMarked(null), { hidden: true, when: onLine }),
        command("viewed", "Mark the file as viewed, or not", "v", () => {
          const { currentPath: path, marked: at, viewed: done, view: change } = live.current;
          const target = at?.path ?? path;
          if (!target) return;
          setMarked(null);
          change(target, !done.has(target));
        }),
        command("layout", "Switch between unified and side by side", "u", () => live.current.onSwitchLayout()),
      ];
    }, []),
  );

  /* ── Choosing lines with the pointer ── */

  const dragging = useRef<Marked | null>(null);
  const rowUnder = (target: EventTarget | null): (Item & { kind: "row" }) | null => {
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-row]") : null;
    const item = element ? items[Number(element.dataset.row)] : undefined;
    return item?.kind === "row" ? item : null;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const item = rowUnder(target);
    if (!item || event.button !== 0) return;
    const gutter = target.closest<HTMLElement>("[data-gutter]");
    if (gutter && canComment && gutter.dataset.number) {
      event.preventDefault();
      const { path } = (models[item.file] as FileModel).file;
      const side = layout === "split" ? (gutter.dataset.gutter as "old" | "new") : undefined;
      const start =
        event.shiftKey && marked?.path === path
          ? { ...marked, to: item.row.key }
          : { path, from: item.row.key, to: item.row.key, side };
      dragging.current = start;
      setMarked(start);
      return;
    }
    // One side at a time, so a selection reads as the old or as the new version and never as both.
    const side = target.closest<HTMLElement>("[data-side]")?.dataset.side;
    if (root.current && side) root.current.dataset.selecting = layout === "split" ? side : "both";
    setPinned(item.key);
  };
  const onPointerOver = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragging.current;
    const item = start && rowUnder(event.target);
    if (!start || !item || models[item.file]?.file.path !== start.path || !lineOf(item.row)) return;
    dragging.current = { ...start, to: item.row.key };
    setMarked(dragging.current);
  };
  const finish = useRef(compose);
  useLayoutEffect(() => {
    finish.current = compose;
  });
  useEffect(() => {
    const up = () => {
      const range = dragging.current;
      dragging.current = null;
      if (range) finish.current(range);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);

  /** Copied from the difference itself: lines outside the screen are not in the page, yet belong to the selection. */
  const onCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (
      !selection ||
      selection.rangeCount === 0 ||
      (event.target as Element).closest?.("input, textarea, [contenteditable]")
    )
      return;
    const range = selection.getRangeAt(0);
    const [first, last] = [edgeOf(range, "start"), edgeOf(range, "end")];
    if (!first || !last || first.index === last.index) return;
    const side = root.current?.dataset.selecting;
    const texts: string[] = [];
    for (let i = first.index; i <= last.index; i++) {
      const item = items[i];
      const line = item?.kind === "row" ? lineOf(item.row, side === "old" || side === "new" ? side : undefined) : null;
      if (!line) continue;
      const text = line.text.replace(/\r$/, "");
      texts.push(text.slice(i === first.index ? first.offset : 0, i === last.index ? last.offset : undefined));
    }
    event.clipboardData.setData("text/plain", texts.join("\n"));
    event.preventDefault();
  };

  /* ── Drawing ── */

  const showWhole = useCallback((line: Line) => setWhole((before) => new Set(before).add(line)), []);
  const markedRange = marked && [marked.from, marked.to].map((key) => indexOf.get(`${marked.path}\n${key}`) ?? -1);
  const [markFrom, markTo] = markedRange ? [Math.min(...markedRange), Math.max(...markedRange)] : [-1, -1];
  const markOf = (index: number) =>
    markedRange && index >= markFrom && index <= markTo && markFrom >= 0
      ? index === markedRange[1]
        ? "current"
        : "range"
      : null;

  const sections = new Map<number, typeof virtualItems>();
  for (const virtual of virtualItems) {
    const { file } = items[virtual.index] as Item;
    const section = sections.get(file);
    if (section) section.push(virtual);
    else sections.set(file, [virtual]);
  }
  return (
    <div
      ref={root}
      onPointerDown={onPointerDown}
      onPointerOver={onPointerOver}
      onCopy={onCopy}
      style={{ height: virtualizer.getTotalSize() }}
      className="relative data-[selecting=new]:[&_[data-side=old]]:select-none data-[selecting=old]:[&_[data-side=new]]:select-none"
    >
      {[...sections].map(([file, section]) => {
        const model = models[file] as FileModel;
        const { path } = model.file;
        const { gutter, bothNumbers } = geometries[file] as Geometry;
        const top = startOf(heads[file] as number);
        return (
          <section
            key={path}
            aria-label={path}
            data-file={path}
            className="absolute inset-x-0"
            style={{ top: top - margin, height: startOf(heads[file + 1] ?? items.length) - top - GAP }}
          >
            <FileHeader
              model={model}
              isViewed={viewed.has(path)}
              isClosed={closed.has(path)}
              isChosen={chosenPath === path}
              onView={view}
              onClose={close}
            />
            {section.map((virtual) => {
              const item = items[virtual.index] as Item;
              if (item.kind === "head" || item.kind === "gap") return null;
              const offset = virtual.start - top;
              if (item.kind === "row") {
                const line = lineOf(item.row);
                return (
                  <DiffRow
                    key={item.key}
                    model={model}
                    row={item.row}
                    index={virtual.index}
                    top={offset}
                    height={heightOf(item).height}
                    measure={heightOf(item).certain ? null : virtualizer.measureElement}
                    gutter={gutter}
                    bothNumbers={bothNumbers}
                    split={layout === "split"}
                    canComment={canComment}
                    mark={markOf(virtual.index)}
                    whole={line !== null && whole.has(line)}
                    onShowWhole={showWhole}
                  />
                );
              }
              return (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={virtual.index}
                  className={cn(
                    "absolute inset-x-0 top-0",
                    item.kind === "note"
                      ? "px-3 py-2.5 text-xs text-muted"
                      : "border-y border-line bg-canvas px-3 py-2",
                  )}
                  style={{ transform: `translateY(${offset}px)` }}
                >
                  {item.kind === "note" && (
                    <>
                      {item.text}
                      {item.canShow && (
                        <button
                          type="button"
                          onClick={() => close(path, false)}
                          className="ml-2 font-medium text-ink underline underline-offset-2"
                        >
                          Show it
                        </button>
                      )}
                    </>
                  )}
                  {item.kind === "threads" &&
                    subject &&
                    item.threads.map((thread) => (
                      <ThreadView
                        key={thread.key}
                        thread={thread}
                        subject={subject}
                        {...(item.lost
                          ? {
                              note:
                                thread.anchor.sha === headSha
                                  ? "This line is not part of the difference"
                                  : `Written on an earlier commit, ${thread.anchor.sha.slice(0, 7)}`,
                            }
                          : {})}
                      />
                    ))}
                  {item.kind === "composer" && draft && subject && headSha && (
                    <div className="max-w-[720px]">
                      {draft.from !== draft.line && (
                        <p className="mb-1.5 text-xs text-muted">{rangeLabel(draft.from, draft.line)}</p>
                      )}
                      <LineComposer
                        key={`${draft.side}:${draft.line}`}
                        subject={subject}
                        anchor={{ path, line: draft.line, side: draft.side, sha: headSha }}
                        from={draft.from}
                        label="Comment"
                        onDone={() => {
                          setDraft(null);
                          // The keys keep working from here, also beside another page.
                          scroller.focus({ preventScroll: true });
                          setMarked((before) => before && { ...before, from: before.to });
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

const keysOf = (row: Row & { type: "line" | "pair" }): string[] => {
  const lines = row.type === "line" ? [row.line] : [row.old, row.new];
  return [...new Set(lines.flatMap((line) => (line ? [line.new === null ? `o${line.old}` : `n${line.new}`] : [])))];
};
/** The first row of a change, which is where the keyboard stops. */
const isStop = (model: FileModel, row: Row) =>
  (row.type === "line" && model.changes.has(row.line)) ||
  (row.type === "pair" && [row.old, row.new].some((line) => line !== null && model.changes.has(line)));

/** The row and the character where a selection starts or ends. */
function edgeOf(range: Range, edge: "start" | "end"): { index: number; offset: number } | null {
  const [node, at] =
    edge === "start" ? [range.startContainer, range.startOffset] : [range.endContainer, range.endOffset];
  const element = node instanceof Element ? node : node.parentElement;
  const row = element?.closest<HTMLElement>("[data-row]");
  if (!row) return null;
  const code = element?.closest("code");
  const index = Number(row.dataset.row);
  if (!code) return { index, offset: edge === "start" ? 0 : Number.POSITIVE_INFINITY };
  const before = document.createRange();
  before.setStart(code, 0);
  before.setEnd(node, at);
  return { index, offset: before.toString().length };
}

const FileHeader = memo(function FileHeader({
  model,
  isViewed,
  isClosed,
  isChosen,
  onView,
  onClose,
}: {
  model: FileModel;
  isViewed: boolean;
  isClosed: boolean;
  isChosen: boolean;
  onView: (path: string, viewed: boolean) => void;
  onClose: (path: string, closed: boolean) => void;
}) {
  const { file } = model;
  const folder = folderOf(file.path);
  return (
    <div
      className={cn(
        "group/head sticky top-0 z-2 flex items-center gap-2 border-y border-line pr-3 pl-1.5 text-xs",
        isChosen ? "bg-raised" : "bg-surface",
      )}
      style={{ height: HEADER_HEIGHT }}
    >
      <button
        type="button"
        aria-expanded={!isClosed}
        aria-label={isClosed ? `Show ${file.path}` : `Close ${file.path}`}
        onClick={() => onClose(file.path, !isClosed)}
        className="grid size-7 shrink-0 place-items-center rounded-md text-faint pointer-coarse:h-9 pointer-coarse:w-10 hover:bg-hover hover:text-ink"
      >
        <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", isClosed && "-rotate-90")} />
      </button>
      <StatusMark status={file.status} />
      <h3 className="flex min-w-0 font-mono" data-tip={file.path}>
        <span className="min-w-0 truncate text-muted">{folder}</span>
        <span className="max-w-[70cqw] shrink-0 truncate font-medium">{file.path.slice(folder.length)}</span>
      </h3>
      {file.oldPath && file.oldPath !== file.path && (
        <span className="hidden min-w-0 truncate text-muted @3xl/diff:inline" data-tip={file.oldPath}>
          renamed from <span className="font-mono">{file.oldPath}</span>
        </span>
      )}
      <CopyButton
        text={file.path}
        label="Copy path"
        className="-ml-1 size-6 opacity-0 focus-visible:opacity-100 group-hover/head:opacity-100 pointer-coarse:hidden"
      />
      <span className="ml-auto flex shrink-0 items-center gap-2.5">
        {file.outOfScope && (
          <span data-tip={OUTSIDE}>
            <Badge tone="warn">
              <span className="@xl/diff:hidden">Outside</span>
              <span className="hidden @xl/diff:inline">Outside the allowed paths</span>
            </Badge>
          </span>
        )}
        {file.isTest && <Badge className="hidden @xl/diff:inline-flex">Test</Badge>}
        <Counts additions={file.additions} deletions={file.deletions} />
        <span className="flex items-center gap-1.5">
          <Checkbox
            checked={isViewed}
            onChange={() => onView(file.path, !isViewed)}
            label={`Viewed ${file.path}`}
            className="pointer-coarse:after:-inset-x-[13px] pointer-coarse:after:-inset-y-[11px]"
          />
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => onView(file.path, !isViewed)}
            className="hidden text-muted hover:text-ink @xl/diff:inline"
          >
            Viewed
          </button>
        </span>
      </span>
    </div>
  );
});
