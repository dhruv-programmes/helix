import type { ObjectRef, ObjectType } from "@helix/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown } from "lucide-react";
import {
  memo,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Command, useCommands, useTargets } from "@/commands/registry.ts";
import { hrefFor, useTitle } from "@/data/objects.ts";
import { usePreference } from "@/data/preferences.ts";
import { focusLater } from "@/lib/focus-later.ts";
import { cn } from "@/lib/utils.ts";
import { navigate, useScrollMemory } from "@/nav/router.ts";
import { Checkbox } from "./ui/basics.tsx";

/**
 * The list every module uses. It renders only the rows on screen, so ten thousand rows scroll like fifty. A row is
 * drawn again only when its own data, the cursor or its selection changes.
 *
 * Keyboard: j and k or the arrows move, Enter opens, Space opens beside the page, x selects, Shift extends.
 */
export interface ListGroup<T> {
  key: string;
  /** Left out for a plain list. */
  header?: ReactNode;
  items: readonly T[];
}
type Entry<T> = { kind: "header"; key: string; group: ListGroup<T> } | { kind: "row"; key: string; item: T };

const selectedSets = new WeakMap<ObjectRef[], Set<string>>();
const isSelected = (selection: ObjectRef[], id: string) => {
  let set = selectedSets.get(selection);
  if (!set) {
    set = new Set(selection.map((ref) => ref.id));
    selectedSets.set(selection, set);
  }
  return set.has(id);
};
/** Where the cursor was in each list, to continue there after going back. */
const lastCursor = new Map<string, string>();

export interface ObjectListProps<T> {
  /** Identifies this list, for its scroll and cursor position. */
  id: string;
  type: ObjectType;
  label: string;
  groups: readonly ListGroup<T>[];
  /** Must be stable: define it outside the component, or memoise it. */
  renderRow: (item: T) => ReactNode;
  /** Opens a row. Leave it out to go to the object's page. */
  onOpen?: (item: T) => void;
  selectable?: boolean;
  /** Two-line rows are taller. The unit is one row of the chosen density. */
  lines?: 1 | 2;
  empty?: ReactNode;
  className?: string;
  /** Marks the row whose detail is open beside the list. */
  openId?: string | null;
}

/** The heights in tokens.css, as numbers: rows that are not on screen have none to measure. */
const TOUCH = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

export function ObjectList<T extends { id: string }>({
  id,
  type,
  label,
  groups,
  renderRow,
  onOpen,
  selectable = true,
  lines = 1,
  empty,
  className,
  openId,
}: ObjectListProps<T>) {
  const scroller = useRef<HTMLDivElement>(null);
  const remember = useScrollMemory(id);
  const compact = usePreference("density") === "compact";
  const row = TOUCH ? 44 : compact ? 28 : 34;
  const height = lines === 2 ? row + 20 : row;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const entries = useMemo(() => {
    const list: Entry<T>[] = [];
    for (const group of groups) {
      if (group.header) list.push({ kind: "header", key: `group:${group.key}`, group });
      if (!collapsed.has(group.key))
        for (const item of group.items)
          list.push({ kind: "row", key: group.header ? `${group.key}:${item.id}` : item.id, item });
    }
    return list;
  }, [groups, collapsed]);

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (entries[index]?.kind === "header" ? (TOUCH ? 40 : 32) : height),
    getItemKey: (index) => entries[index]?.key ?? index,
    overscan: 14,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: sizes depend on the density
  useLayoutEffect(() => virtualizer.measure(), [height]);

  // Commands read the newest values through this, so they are registered once and not on every change of the list.
  const live = useRef({ entries, onOpen, virtualizer });
  live.current = { entries, onOpen, virtualizer };

  const setCursor = useCallback(
    (rowId: string) => {
      lastCursor.set(id, rowId);
      useTargets.setState({ cursor: { type, id: rowId } });
    },
    [id, type],
  );
  const commands = useMemo((): Command[] => {
    const position = () => {
      const { cursor } = useTargets.getState();
      return cursor
        ? live.current.entries.findIndex((entry) => entry.kind === "row" && entry.item.id === cursor.id)
        : -1;
    };
    const move = (step: 1 | -1, extend: boolean) => {
      const { entries: list, virtualizer: view } = live.current;
      const from = position();
      let next = from < 0 ? (step === 1 ? -1 : list.length) : from;
      do next += step;
      while (list[next]?.kind === "header");
      const entry = list[next];
      if (entry?.kind !== "row") return;
      const origin = list[from];
      if (extend && origin?.kind === "row") {
        const { selection } = useTargets.getState();
        // Moving back over a selected row lets go of the row that was left.
        if (isSelected(selection, entry.item.id)) select([origin.item.id], false);
        else select([origin.item.id, entry.item.id], true);
      }
      setCursor(entry.item.id);
      view.scrollToIndex(next, { align: "auto" });
      focusLater(() =>
        scroller.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(entry.item.id)}"] [data-row-link]`),
      );
    };
    const select = (ids: string[], on: boolean) =>
      useTargets.setState(({ selection }) => {
        const kept = selection.filter((ref) => !ids.includes(ref.id));
        return { selection: on ? [...kept, ...ids.map((each) => ({ type, id: each }))] : kept };
      });
    const hasCursor = () => position() >= 0;
    const open = () => {
      const entry = live.current.entries[position()];
      if (entry?.kind !== "row") return;
      if (live.current.onOpen) live.current.onOpen(entry.item);
      else navigate(hrefFor({ type, id: entry.item.id }));
    };
    return [
      {
        id: "list.next",
        title: "Next row",
        group: "View",
        shortcut: "j",
        repeat: true,
        hidden: true,
        run: () => move(1, false),
      },
      {
        id: "list.previous",
        title: "Previous row",
        group: "View",
        shortcut: "k",
        repeat: true,
        hidden: true,
        run: () => move(-1, false),
      },
      {
        id: "list.down",
        title: "Next row",
        group: "View",
        shortcut: "down",
        repeat: true,
        hidden: true,
        run: () => move(1, false),
      },
      {
        id: "list.up",
        title: "Previous row",
        group: "View",
        shortcut: "up",
        repeat: true,
        hidden: true,
        run: () => move(-1, false),
      },
      {
        id: "list.open",
        title: "Open the row",
        group: "View",
        shortcut: "enter",
        hidden: true,
        when: hasCursor,
        run: open,
      },
      {
        id: "list.openO",
        title: "Open the row",
        group: "View",
        shortcut: "o",
        hidden: true,
        when: hasCursor,
        run: open,
      },
      ...(selectable
        ? ([
            {
              id: "list.extendDown",
              title: "Select downwards",
              group: "View",
              shortcut: "shift+down",
              repeat: true,
              hidden: true,
              run: () => move(1, true),
            },
            {
              id: "list.extendUp",
              title: "Select upwards",
              group: "View",
              shortcut: "shift+up",
              repeat: true,
              hidden: true,
              run: () => move(-1, true),
            },
            {
              id: "list.select",
              title: "Select the row",
              group: "View",
              shortcut: "x",
              hidden: true,
              when: hasCursor,
              run: () => {
                const { cursor, selection } = useTargets.getState();
                if (cursor) select([cursor.id], !isSelected(selection, cursor.id));
              },
            },
            {
              id: "list.selectAll",
              title: "Select all",
              group: "View",
              shortcut: "mod+a",
              run: () =>
                useTargets.setState({
                  selection: live.current.entries
                    .flatMap((entry) => (entry.kind === "row" ? [{ type, id: entry.item.id }] : []))
                    .slice(0, 500),
                }),
            },
            {
              id: "list.clear",
              title: "Clear selection",
              group: "View",
              shortcut: "esc",
              hidden: true,
              when: () => useTargets.getState().selection.length > 0,
              run: () => useTargets.setState({ selection: [] }),
            },
          ] satisfies Command[])
        : []),
    ];
  }, [type, selectable, setCursor]);
  useCommands(commands);

  useEffect(() => {
    const saved = lastCursor.get(id);
    useTargets.setState({
      selection: [],
      cursor:
        saved && live.current.entries.some((entry) => entry.kind === "row" && entry.item.id === saved)
          ? { type, id: saved }
          : null,
    });
    return () => useTargets.setState({ selection: [], cursor: null });
  }, [id, type]);
  // Rows can leave the list while selected, for example by being closed. Commands must not act on what is not shown.
  useEffect(() => {
    const present = new Set(entries.flatMap((entry) => (entry.kind === "row" ? [entry.item.id] : [])));
    const { selection, cursor } = useTargets.getState();
    const kept = selection.filter((ref) => ref.type !== type || present.has(ref.id));
    const cursorGone = cursor?.type === type && !present.has(cursor.id);
    if (kept.length !== selection.length || cursorGone)
      useTargets.setState({ selection: kept, ...(cursorGone ? { cursor: null } : {}) });
  }, [entries, type]);

  const toggle = useCallback(
    (item: T, { shiftKey }: { shiftKey: boolean }) => {
      const { selection } = useTargets.getState();
      const rows = live.current.entries.flatMap((entry) => (entry.kind === "row" ? [entry.item.id] : []));
      const last = selection.at(-1);
      if (shiftKey && last) {
        const [a, b] = [rows.indexOf(last.id), rows.indexOf(item.id)].sort((x, y) => x - y) as [number, number];
        const range = rows.slice(Math.max(0, a), b + 1).filter((each) => !isSelected(selection, each));
        useTargets.setState({ selection: [...selection, ...range.map((each) => ({ type, id: each }))] });
      } else if (isSelected(selection, item.id))
        useTargets.setState({ selection: selection.filter((ref) => ref.id !== item.id) });
      else useTargets.setState({ selection: [...selection, { type, id: item.id }] });
      setCursor(item.id);
    },
    [type, setCursor],
  );

  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const setScroller: Ref<HTMLDivElement> = useCallback(
    (element: HTMLDivElement | null) => {
      scroller.current = element;
      return remember(element);
    },
    [remember],
  );
  return (
    <div
      ref={setScroller}
      className={cn("obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain", className)}
    >
      {total === 0 && !groups.some((group) => group.header) ? (
        empty
      ) : (
        <ul aria-label={label} className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const entry = entries[virtual.index];
            if (!entry) return null;
            const style = { height: virtual.size, transform: `translateY(${virtual.start}px)` };
            if (entry.kind === "header")
              return (
                <li key={virtual.key} className="absolute inset-x-0 top-0" style={style}>
                  <button
                    type="button"
                    aria-expanded={!collapsed.has(entry.group.key)}
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (!next.delete(entry.group.key)) next.add(entry.group.key);
                        return next;
                      })
                    }
                    className="group flex size-full items-center gap-2 border-b border-line bg-canvas px-4 text-left text-xs font-medium"
                  >
                    <ChevronDown
                      className={cn(
                        "size-3 text-faint transition-transform group-hover:text-muted",
                        collapsed.has(entry.group.key) && "-rotate-90",
                      )}
                      aria-hidden
                    />
                    {entry.group.header}
                    <span className="font-normal tabular-nums text-subtle">{entry.group.items.length}</span>
                  </button>
                </li>
              );
            return (
              <li key={virtual.key} className="absolute inset-x-0 top-0" style={style} aria-setsize={total}>
                <Row
                  item={entry.item}
                  type={type}
                  selectable={selectable}
                  renderRow={renderRow as (item: { id: string }) => ReactNode}
                  onOpen={onOpen as ((item: { id: string }) => void) | undefined}
                  onToggle={toggle as (item: { id: string }, event: { shiftKey: boolean }) => void}
                  onPoint={setCursor}
                  isOpen={openId === entry.item.id}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface RowProps {
  item: { id: string };
  type: ObjectType;
  selectable: boolean;
  isOpen: boolean;
  renderRow: (item: { id: string }) => ReactNode;
  onOpen: ((item: { id: string }) => void) | undefined;
  onToggle: (item: { id: string }, event: { shiftKey: boolean }) => void;
  onPoint: (id: string) => void;
}
const Row = memo(function Row({ item, type, selectable, isOpen, renderRow, onOpen, onToggle, onPoint }: RowProps) {
  const isCursor = useTargets((state) => state.cursor?.id === item.id);
  const selected = useTargets((state) => isSelected(state.selection, item.id));
  const selecting = useTargets((state) => state.selection.length > 0);
  const href = hrefFor({ type, id: item.id });
  const title = useTitle({ type, id: item.id });
  return (
    <div
      data-row={item.id}
      data-cursor={isCursor}
      data-selected={selected}
      onPointerMove={(event) => {
        // Rows also pass under a resting pointer while scrolling with the keyboard; only real movement counts.
        if (!isCursor && (event.movementX !== 0 || event.movementY !== 0)) onPoint(item.id);
      }}
      className={cn(
        "group/row relative flex h-full items-center gap-2.5 border-b border-line pr-4 text-sm data-[cursor=true]:bg-hover data-[selected=true]:bg-selected",
        selectable ? "pl-2.5" : "pl-4",
        isOpen && "bg-active!",
      )}
    >
      {/* The link covers the row; controls inside sit above it. */}
      <a
        href={href}
        data-row-link=""
        data-obj={`${type}:${item.id}`}
        tabIndex={isCursor ? 0 : -1}
        className="absolute inset-0 -outline-offset-2"
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.altKey) return;
          if (event.metaKey || event.ctrlKey) return;
          event.preventDefault();
          if (event.shiftKey && selectable) onToggle(item, { shiftKey: true });
          else if (onOpen) onOpen(item);
          else navigate(href);
        }}
      >
        <span className="sr-only">{title ?? "Open"}</span>
      </a>
      {selectable && (
        <Checkbox
          checked={selected}
          label={title ? `Select ${title}` : "Select"}
          onChange={(event) => onToggle(item, event)}
          className={cn(
            "z-[1] opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
            // Room for a finger, up to the edge of the list and to the control beside it.
            "pointer-coarse:after:-inset-y-[13px] pointer-coarse:after:-right-2.5 pointer-coarse:after:-left-4",
            (selected || selecting || isCursor) && "opacity-100",
          )}
        />
      )}
      {renderRow(item)}
    </div>
  );
});

/** Appears over a list while rows are selected. The children are the actions people use most; the rest is one key away. */
export function SelectionBar({ children, noun }: { children?: ReactNode; noun: string }) {
  const count = useTargets((state) => state.selection.length);
  if (count === 0) return null;
  return (
    <div
      role="toolbar"
      aria-label="Actions for the selection"
      data-layer=""
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 animate-fade-in items-center gap-1 rounded-xl bg-raised p-1.5 pl-3 text-sm shadow-layer"
    >
      <span className="mr-1.5 whitespace-nowrap tabular-nums" aria-live="polite">
        {count} {count === 1 ? noun : `${noun}s`} selected
      </span>
      {children}
    </div>
  );
}
