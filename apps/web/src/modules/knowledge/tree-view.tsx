import {
  type Announcements,
  DndContext,
  DragOverlay,
  type DragStartEvent,
  type Modifier,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { getEventCoordinates } from "@dnd-kit/utilities";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, FilePlus2, MoreHorizontal, Plus, Search, X } from "lucide-react";
import { type KeyboardEvent, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { type Command, openCommandBar, registerCommands, useCommands, useTargets } from "@/commands/registry.ts";
import { IconButton, ProjectMark } from "@/components/ui/basics.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useRow, useTable } from "@/data/hooks.ts";
import { prefetchApi } from "@/data/queries.ts";
import { focusLater } from "@/lib/focus-later.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, useScrollMemory } from "@/nav/router.ts";
import { closePreview } from "@/preview/layer.tsx";
import { newDocumentOptions, TREE_MOVES } from "./commands.tsx";
import { moveDocument, nameOf, openNewDocument, useDocumentTitle } from "./documents.ts";
import { DocumentIcon } from "./icons.tsx";
import {
  buildShelves,
  dropPlace,
  filterShelves,
  findBranch,
  idsIn,
  type Place,
  type Row,
  rowsOf,
  type Shelf,
} from "./tree.ts";

/** Fingers need more room than a pointer. */
const TOUCH = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const ROW = TOUCH ? 42 : 28;
const HEADING = TOUCH ? 42 : 32;
const INDENT = 14;
/** Left edge of the first level, in front of its fold arrow. */
const EDGE = 6;
const UNFOLD_AFTER = 600;

/* ── What is folded, on this device ── */

const FOLDS = "helix:knowledge:";
/** Large trees start folded. Smaller ones show everything. */
const FOLD_FROM = 150;
const useFolds = create<{ owner: string; open: Record<string, boolean> }>()(() => ({ owner: "", open: {} }));
function loadFolds(owner: string): void {
  if (useFolds.getState().owner === owner) return;
  let open: Record<string, boolean> = {};
  try {
    open = JSON.parse(localStorage.getItem(FOLDS + owner) ?? "{}") as Record<string, boolean>;
  } catch {
    // Damaged or blocked. Everything starts as it would for someone new.
  }
  useFolds.setState({ owner, open });
}
function setOpen(keys: readonly string[], value: boolean): void {
  const { owner, open } = useFolds.getState();
  if (keys.every((key) => open[key] === value)) return;
  const next = { ...open, ...Object.fromEntries(keys.map((key) => [key, value])) };
  useFolds.setState({ open: next });
  try {
    localStorage.setItem(FOLDS + owner, JSON.stringify(next));
  } catch {
    // It lasts until the page is closed.
  }
}

function useShelves(): Shelf[] {
  const documents = useTable("documents");
  const projects = useTable("projects");
  return useMemo(() => buildShelves(documents, projects), [documents, projects]);
}
const prefetch = (id: string) => prefetchApi("documents.get", { params: { id } });

interface Drop {
  place: Place;
  /** Where the line is drawn, or which row is lit. */
  top: number;
  depth: number;
  inside: string | null;
}

export function DocumentTree({ currentId, archivedCount }: { currentId: string | null; archivedCount: number }) {
  const shelves = useShelves();
  const canWrite = useCan("documents.write");
  const me = useMyId();
  useLayoutEffect(() => loadFolds(me), [me]);
  const folds = useFolds((state) => state.open);
  const [query, setQuery] = useState("");
  const isFiltering = query.trim() !== "";
  const total = useTable("documents").length;
  const rows = useMemo(
    () =>
      isFiltering
        ? rowsOf(filterShelves(shelves, query), () => true)
        : rowsOf(shelves, (key) => folds[key] ?? (total < FOLD_FROM || shelves.some((shelf) => shelf.key === key))),
    [shelves, folds, query, isFiltering, total],
  );

  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const draggedAt = rows.findIndex((row) => row.key === dragged);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.kind === "shelf" ? HEADING : ROW),
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
    // The row being dragged must stay, or the drag ends when it scrolls away.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      return draggedAt < 0 || shown.includes(draggedAt) ? shown : [...shown, draggedAt].sort((a, b) => a - b);
    },
  });
  const live = useRef({ rows, virtualizer, shelves });
  useLayoutEffect(() => {
    live.current = { rows, virtualizer, shelves };
  });

  /* The document that is open is always in sight: its parents unfold and the list scrolls to it. */
  useEffect(() => {
    if (!currentId) return;
    const path = findBranch(live.current.shelves, currentId);
    if (path) setOpen([path.shelf.key, ...path.path.map((branch) => branch.document.id)], true);
    const frame = requestAnimationFrame(() => {
      const at = live.current.rows.findIndex((row) => row.key === currentId);
      if (at >= 0) live.current.virtualizer.scrollToIndex(at, { align: "auto" });
    });
    return () => cancelAnimationFrame(frame);
  }, [currentId]);

  /* ── Keyboard ── */

  const [focused, setFocused] = useState<string | null>(null);
  const stop = [focused, currentId, rows[0]?.key].find((key) => key && rows.some((row) => row.key === key)) ?? null;
  const focusRow = useCallback((at: number) => {
    const row = live.current.rows[at];
    if (!row) return;
    setFocused(row.key);
    live.current.virtualizer.scrollToIndex(at, { align: "auto" });
    focusLater(() => scroller.current?.querySelector<HTMLElement>(`[data-tree-item="${CSS.escape(row.key)}"]`));
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const at = rows.findIndex((row) => row.key === (event.target as HTMLElement).dataset.treeItem);
    const row = rows[at];
    if (!row) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const canOpen = row.kind === "shelf" || row.hasChildren;
    switch (event.key) {
      case "ArrowDown":
        focusRow(at + 1);
        return handled();
      case "ArrowUp":
        if (at === 0) field.current?.focus();
        else focusRow(at - 1);
        return handled();
      case "ArrowRight":
        if (canOpen && !row.isOpen) setOpen([row.key], true);
        else if (row.isOpen) focusRow(at + 1);
        return handled();
      case "ArrowLeft":
        if (canOpen && row.isOpen && !isFiltering) setOpen([row.key], false);
        else if (row.kind === "document")
          focusRow(rows.findIndex((each) => each.key === (row.parentId ?? row.shelf.key)));
        return handled();
      case "Home":
        focusRow(0);
        return handled();
      case "End":
        focusRow(rows.length - 1);
        return handled();
      case "Enter":
      case " ":
        if (row.kind !== "shelf") return;
        setOpen([row.key], !row.isOpen);
        return handled();
    }
  };
  const commands = useMemo(
    (): Command[] => [
      {
        id: "knowledge.filter",
        title: "Filter documents",
        group: "Document",
        icon: Search,
        shortcut: "f",
        keywords: "find tree list",
        when: () => Boolean(field.current?.offsetParent),
        run: () => field.current?.focus(),
      },
    ],
    [],
  );
  useCommands(commands);
  // As commands and not in onKeyDown, so "g k" still goes to Knowledge from here.
  const treeCommands = useMemo((): Command[] => {
    const step = (key: string, title: string, by: 1 | -1): Command => ({
      id: `document.tree.${key}`,
      title,
      group: "View",
      shortcut: key,
      hidden: true,
      repeat: true,
      run: () => {
        const { treeItem } = (document.activeElement as HTMLElement | null)?.dataset ?? {};
        focusRow(Math.max(0, live.current.rows.findIndex((row) => row.key === treeItem) + by));
      },
    });
    return [step("j", "Next document", 1), step("k", "Previous document", -1), ...TREE_MOVES];
  }, [focusRow]);
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);

  /* ── Dragging ── */

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );
  const [drop, setDrop] = useState<Drop | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  useEffect(() => {
    if (!dragged) return;
    const follow = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
      closePreview();
    };
    // Preview cards of the rows passed on the way would cover the place to drop on.
    const keepQuiet = (event: PointerEvent) => event.stopPropagation();
    window.addEventListener("pointermove", follow, { capture: true, passive: true });
    window.addEventListener("pointerover", keepQuiet, { capture: true });
    return () => {
      window.removeEventListener("pointermove", follow, { capture: true });
      window.removeEventListener("pointerover", keepQuiet, { capture: true });
    };
  }, [dragged]);
  const moving = useRef<ReadonlySet<string>>(new Set());
  const unfold = useRef<{ key: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const forgetUnfold = () => {
    if (unfold.current) clearTimeout(unfold.current.timer);
    unfold.current = null;
  };
  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const id = String(active.id);
    pointer.current = getEventCoordinates(activatorEvent) ?? pointer.current;
    const found = findBranch(shelves, id);
    moving.current = new Set(found ? idsIn(found.branch) : [id]);
    setDragged(id);
  };
  const onDragMove = () => {
    const frame = scroller.current?.getBoundingClientRect();
    if (!frame) return;
    const x = pointer.current.x - frame.left;
    const y = pointer.current.y - frame.top;
    if (x < -40 || x > frame.width + 40 || y < 0 || y > frame.height) {
      forgetUnfold();
      setDrop(null);
      return;
    }
    const offset = y + (scroller.current?.scrollTop ?? 0);
    const item = virtualizer.getVirtualItemForOffset(offset);
    const row = item && rows[item.index];
    if (!item || !row) return;
    const part = (offset - item.start) / item.size;
    const zone = part < 0.3 ? "before" : part > 0.7 ? "after" : "inside";
    const depth = Math.floor((x - EDGE - INDENT) / INDENT);
    const place = dropPlace(rows, item.index, zone, depth, moving.current);
    if (zone === "inside" && row.kind === "document" && row.hasChildren && !row.isOpen) {
      if (unfold.current?.key !== row.key) {
        forgetUnfold();
        unfold.current = { key: row.key, timer: setTimeout(() => setOpen([row.key], true), UNFOLD_AFTER) };
      }
    } else forgetUnfold();
    if (!place) {
      setDrop(null);
      return;
    }
    const parent = rows.find((each) => each.key === place.parentId);
    const isInside = zone === "inside" || (row.kind === "shelf" && zone === "after");
    setDrop({
      place,
      top: zone === "before" ? item.start : item.end,
      depth: parent?.kind === "document" ? parent.depth + 1 : 0,
      inside: isInside ? row.key : null,
    });
  };
  const endDrag = () => {
    forgetUnfold();
    setDragged(null);
    setDrop(null);
  };
  const onDragEnd = () => {
    if (dragged && drop) {
      moveDocument(dragged, drop.place, true);
      if (drop.place.parentId) setOpen([drop.place.parentId], true);
    }
    endDrag();
  };
  const announcements: Announcements = {
    onDragStart: () => "Picked up the document.",
    onDragOver: () => undefined,
    onDragEnd: () => (drop ? "Moved the document." : "The document stays where it was."),
    onDragCancel: () => "The document stays where it was.",
  };

  const remember = useScrollMemory("document-tree");
  const setScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scroller.current = element;
      return remember(element);
    },
    [remember],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-document-tree="" data-preview-side="right">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1.5">
        <label className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2 size-3.5 text-faint" aria-hidden />
          <input
            ref={field}
            type="text"
            aria-label="Filter documents"
            placeholder="Filter by title"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                if (query) setQuery("");
                else event.currentTarget.blur();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                focusRow(0);
              } else if (event.key === "Enter" && isFiltering) {
                const first = filterMatch(rows, query);
                if (first) navigate(`/knowledge/${first}`);
              }
            }}
            className="h-7 w-full rounded-md bg-transparent pr-7 pl-7 text-sm pointer-coarse:h-10 pointer-coarse:pr-10 outline-none transition-colors hover:bg-hover focus:bg-hover"
          />
          {query && (
            <IconButton label="Clear the filter" className="absolute right-0.5 size-6" onClick={() => setQuery("")}>
              <X className="size-3.5!" />
            </IconButton>
          )}
        </label>
        {canWrite && (
          <Picker
            label="New document"
            shortcut="shift+d"
            placeholder="Where does it belong?"
            align="end"
            width={264}
            options={newDocumentOptions}
            className="size-7 justify-center text-muted hover:text-ink pointer-coarse:min-w-10"
          >
            <FilePlus2 className="size-4" />
          </Picker>
        )}
      </div>
      <DndContext
        sensors={sensors}
        accessibility={{
          announcements,
          screenReaderInstructions: { draggable: "Shift with the arrow keys moves a document." },
        }}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={endDrag}
      >
        <div
          ref={setScroller}
          className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3"
        >
          {rows.length === 0 && isFiltering ? (
            <div className="px-2 py-3 text-xs text-muted">
              <p>No title contains “{query.trim()}”.</p>
              <button
                type="button"
                onClick={() =>
                  openCommandBar({ initialQuery: query.trim(), context: { targets: [], path: "/knowledge" } })
                }
                className="mt-1.5 text-ink underline decoration-line-strong underline-offset-3 hover:decoration-ink"
              >
                Search inside documents
              </button>
            </div>
          ) : (
            <div
              role="tree"
              aria-label="Documents"
              className="relative"
              style={{ height: virtualizer.getTotalSize() }}
              onKeyDown={onKeyDown}
              onFocus={() => {
                release.current ??= registerCommands(treeCommands);
              }}
              onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                release.current?.();
                release.current = null;
                useTargets.setState({ cursor: null });
              }}
            >
              {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index];
                if (!row) return null;
                return (
                  <div
                    key={item.key}
                    role="none"
                    className="absolute inset-x-0 top-0"
                    style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                  >
                    {row.kind === "shelf" ? (
                      <ShelfHeading
                        row={row}
                        isStop={row.key === stop}
                        isTarget={drop?.inside === row.key}
                        canWrite={canWrite}
                        onFocus={setFocused}
                      />
                    ) : (
                      <DocumentRow
                        id={row.key}
                        title={row.document.title}
                        icon={row.document.icon}
                        depth={row.depth}
                        position={row.position}
                        size={row.siblings.length}
                        isOpen={row.hasChildren ? row.isOpen : null}
                        isCurrent={row.key === currentId}
                        isStop={row.key === stop}
                        isTarget={drop?.inside === row.key}
                        isMoving={dragged !== null && moving.current.has(row.key)}
                        canWrite={canWrite}
                        canDrag={canWrite && !isFiltering}
                        onFocus={setFocused}
                      />
                    )}
                  </div>
                );
              })}
              {drop && !drop.inside && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1 z-10 h-0.5 -translate-y-px rounded-full bg-ink"
                  style={{ top: drop.top, left: EDGE + INDENT + drop.depth * INDENT }}
                />
              )}
            </div>
          )}
        </div>
        <DragOverlay dropAnimation={null} modifiers={BESIDE_POINTER}>
          {dragged && <Dragged id={dragged} />}
        </DragOverlay>
      </DndContext>
      {archivedCount > 0 && (
        <Link
          href="/knowledge?show=archived"
          className="flex h-9 shrink-0 items-center gap-2 border-t border-line px-4 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          Archived
          <span className="tabular-nums text-subtle">{archivedCount}</span>
        </Link>
      )}
    </div>
  );
}
/** The first document whose own title matches, not one that is only on the way to it. */
function filterMatch(rows: readonly Row[], query: string): string | null {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  const match = rows.find(
    (row) => row.kind === "document" && wanted.every((word) => row.document.title.toLowerCase().includes(word)),
  );
  return match?.key ?? null;
}

function ShelfHeading({
  row,
  isStop,
  isTarget,
  canWrite,
  onFocus,
}: {
  row: Extract<Row, { kind: "shelf" }>;
  isStop: boolean;
  isTarget: boolean;
  canWrite: boolean;
  onFocus: (key: string) => void;
}) {
  const { shelf, isOpen, count } = row;
  const project = useRow("projects", shelf.projectId);
  const name = project?.name ?? "Workspace";
  return (
    <div className="group/row relative flex h-full items-end pb-0.5">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the tree handles the keys */}
      <div
        role="treeitem"
        aria-level={1}
        aria-expanded={isOpen}
        aria-selected={false}
        aria-label={name}
        data-tree-item={row.key}
        data-obj={project ? `project:${project.id}` : undefined}
        tabIndex={isStop ? 0 : -1}
        onFocus={() => {
          onFocus(row.key);
          useTargets.setState({ cursor: project ? { type: "project", id: project.id } : null });
        }}
        onClick={() => setOpen([row.key], !isOpen)}
        className={cn(
          "flex h-[26px] pointer-coarse:h-10 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md pr-8 pl-1.5 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink",
          isTarget && "bg-active text-ink shadow-[inset_0_0_0_1.5px_var(--hx-line-strong)]",
        )}
      >
        <ChevronRight
          className={cn("size-3 shrink-0 text-faint transition-transform", isOpen && "rotate-90")}
          aria-hidden
        />
        {project && <ProjectMark project={project} size={14} />}
        <span className="truncate">{name}</span>
        {!isOpen && <span className="font-normal tabular-nums text-subtle">{count}</span>}
      </div>
      {canWrite && !project?.archivedAt && (
        <IconButton
          label={`New document in ${name}`}
          tabIndex={-1}
          className={cn("absolute right-1 bottom-1 size-5 pointer-coarse:bottom-0", REVEAL)}
          onClick={() => openNewDocument({ projectId: shelf.projectId })}
        >
          <Plus className="size-3.5!" />
        </IconButton>
      )}
    </div>
  );
}
const REVEAL =
  "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100";

const DocumentRow = memo(function DocumentRow({
  id,
  title: stored,
  icon,
  depth,
  position,
  size,
  isOpen,
  isCurrent,
  isStop,
  isTarget,
  isMoving,
  canWrite,
  canDrag,
  onFocus,
}: {
  id: string;
  title: string;
  icon: string | null;
  depth: number;
  position: number;
  size: number;
  /** Null when there is nothing inside. */
  isOpen: boolean | null;
  isCurrent: boolean;
  isStop: boolean;
  isTarget: boolean;
  isMoving: boolean;
  canWrite: boolean;
  canDrag: boolean;
  onFocus: (key: string) => void;
}) {
  const title = useDocumentTitle(id, stored);
  const { setNodeRef, listeners } = useDraggable({ id, disabled: !canDrag });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      role="none"
      onPointerEnter={() => prefetch(id)}
      className={cn("group/row relative flex h-full items-center", isMoving && "opacity-45")}
    >
      <Link
        href={`/knowledge/${id}`}
        role="treeitem"
        aria-level={depth + 2}
        aria-setsize={size}
        aria-posinset={position + 1}
        aria-selected={isCurrent}
        aria-current={isCurrent ? "page" : undefined}
        aria-label={nameOf(title)}
        {...(isOpen === null ? {} : { "aria-expanded": isOpen })}
        data-tree-item={id}
        data-obj={`document:${id}`}
        draggable={false}
        tabIndex={isStop ? 0 : -1}
        onFocus={() => {
          onFocus(id);
          prefetch(id);
          useTargets.setState({ cursor: { type: "document", id } });
        }}
        className={cn(
          "flex h-[calc(100%-2px)] min-w-0 flex-1 items-center gap-1.5 rounded-md pr-2 text-sm text-muted transition-colors hover:bg-hover hover:text-ink",
          canWrite && "group-hover/row:pr-[50px] pointer-coarse:pr-[86px]",
          isCurrent && "bg-active font-medium text-ink hover:bg-active",
          isTarget && "bg-active shadow-[inset_0_0_0_1.5px_var(--hx-line-strong)]",
        )}
        style={{ paddingLeft: EDGE + INDENT + depth * INDENT }}
      >
        <DocumentIcon icon={icon} className={cn("size-3.5", isCurrent && "text-ink")} />
        <span className={cn("truncate", !title.trim() && "text-subtle")}>{nameOf(title)}</span>
      </Link>
      {isOpen !== null && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={isOpen ? `Fold ${nameOf(title)}` : `Unfold ${nameOf(title)}`}
          onClick={() => setOpen([id], !isOpen)}
          className="absolute grid size-5 place-items-center rounded text-faint transition-colors hover:bg-active hover:text-ink pointer-coarse:size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-y-1.5 pointer-coarse:after:-left-2 pointer-coarse:after:-right-1"
          style={{ left: EDGE + depth * INDENT - 6 }}
        >
          <ChevronRight className={cn("size-3 transition-transform", isOpen && "rotate-90")} />
        </button>
      )}
      <span className={cn("absolute right-1 flex items-center", REVEAL)}>
        <IconButton
          label="Actions"
          tabIndex={-1}
          className="size-5"
          onClick={(event) => openContextMenu({ type: "document", id }, event.currentTarget)}
        >
          <MoreHorizontal className="size-3.5!" />
        </IconButton>
        {canWrite && (
          <IconButton
            label="New document inside"
            tabIndex={-1}
            className="size-5"
            onClick={() => {
              setOpen([id], true);
              openNewDocument({ parentId: id });
            }}
          >
            <Plus className="size-3.5!" />
          </IconButton>
        )}
      </span>
    </div>
  );
});

/** Where it goes has to stay visible, so the document hangs below the pointer. */
const BESIDE_POINTER: Modifier[] = [
  ({ transform, activatorEvent, draggingNodeRect }) => {
    const at = activatorEvent && getEventCoordinates(activatorEvent);
    if (!at || !draggingNodeRect) return transform;
    return {
      ...transform,
      x: transform.x + at.x - draggingNodeRect.left + 12,
      y: transform.y + at.y - draggingNodeRect.top + 14,
    };
  },
];
function Dragged({ id }: { id: string }) {
  const document = useRow("documents", id);
  return (
    <div className="flex h-7 w-fit max-w-52 cursor-grabbing items-center gap-1.5 rounded-md bg-raised px-2 text-sm shadow-layer">
      <DocumentIcon icon={document?.icon ?? null} />
      <span className="truncate">{nameOf(document?.title ?? "")}</span>
    </div>
  );
}
