import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { type Issue, isActiveExecution, type ViewDisplay } from "@helix/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { MessageSquareText, Plus } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { updateIssue, updateIssues } from "@/actions/issues.ts";
import { openCreateIssue } from "@/app/dialogs.ts";
import { type Command, useCommands, useTargets } from "@/commands/registry.ts";
import { Avatar, IconButton } from "@/components/ui/basics.tsx";
import { ExecutionIcon, PriorityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { Strand } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { hrefFor } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { focusLater } from "@/lib/focus-later.ts";
import { cn } from "@/lib/utils.ts";
import { navigate, useScrollMemory } from "@/nav/router.ts";
import { provenLine } from "@/preview/cards.tsx";
import { between, type GroupBy, type IssueGroup, patchFor } from "./arrange.ts";
import { GroupHeading } from "./collection.tsx";

const CARD = 86;
const GAP = 6;

/** Issues as cards in columns. Dragging a card to a column changes what the column stands for. */
export function Board({ id, groups, display }: { id: string; groups: readonly IssueGroup[]; display: ViewDisplay }) {
  const { groupBy, sortBy } = display;
  const canEdit = useCan("issues.write");
  const canDrop = canEdit && patchFor(groupBy, "none") !== null;
  const [dragging, setDragging] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );
  const live = useRef(groups);
  useEffect(() => {
    live.current = groups;
  }, [groups]);

  const move = (issueId: string, from: string, to: string, index: number | null) => {
    const issue = store.get("issues", issueId);
    const patch = from === to ? {} : patchFor(groupBy, to);
    if (!issue || !patch) return;
    if (sortBy !== "manual") {
      if (from !== to) updateIssues([issueId], patch);
      return;
    }
    const cards = (live.current.find((group) => group.key === to)?.items ?? []).filter((item) => item.id !== issueId);
    const at = index === null ? 0 : Math.max(0, Math.min(index, cards.length));
    void updateIssue(issueId, { ...patch, sortOrder: between(cards[at - 1], cards[at]) }).catch(() => {});
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    if (!over) return;
    const from = active.data.current?.group as string;
    const top = active.rect.current.translated?.top ?? 0;
    const scroller = (over.data.current as { scroller: { current: HTMLElement | null } } | undefined)?.scroller.current;
    const y = scroller ? top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
    move(active.data.current?.issueId as string, from, String(over.id), Math.round(y / (CARD + GAP)));
  };

  const commands = useMemo((): Command[] => {
    const locate = () => {
      const { cursor } = useTargets.getState();
      const column = live.current.findIndex((group) => group.items.some((item) => item.id === cursor?.id));
      return {
        column,
        row: column < 0 ? -1 : (live.current[column]?.items.findIndex((item) => item.id === cursor?.id) ?? -1),
      };
    };
    const point = (column: number, row: number) => {
      const issue = live.current[column]?.items[row];
      if (!issue) return;
      useTargets.setState({ cursor: { type: "issue", id: issue.id } });
      window.dispatchEvent(
        new CustomEvent("helix:board-reveal", { detail: { group: live.current[column]?.key, row, id: issue.id } }),
      );
    };
    const step = (dx: number, dy: number) => {
      const { column, row } = locate();
      if (column < 0) {
        point(
          live.current.findIndex((group) => group.items.length > 0),
          0,
        );
        return;
      }
      if (dy !== 0) {
        point(column, row + dy);
        return;
      }
      let next = column + dx;
      while (live.current[next] && live.current[next]?.items.length === 0) next += dx;
      const target = live.current[next];
      if (target) point(next, Math.min(row, target.items.length - 1));
    };
    const shift = (dx: 1 | -1) => {
      const { column } = locate();
      const from = live.current[column];
      const to = live.current[column + dx];
      const { cursor } = useTargets.getState();
      const patch = to && patchFor(groupBy, to.key);
      if (from && patch && cursor) updateIssues([cursor.id], patch);
    };
    const key = (name: string, title: string, shortcut: string, run: () => void): Command => ({
      id: `board.${name}`,
      title,
      group: "View",
      shortcut,
      hidden: true,
      repeat: true,
      run,
    });
    return [
      key("down", "Next card", "down", () => step(0, 1)),
      key("downJ", "Next card", "j", () => step(0, 1)),
      key("up", "Previous card", "up", () => step(0, -1)),
      key("upK", "Previous card", "k", () => step(0, -1)),
      key("left", "Column to the left", "left", () => step(-1, 0)),
      key("leftH", "Column to the left", "h", () => step(-1, 0)),
      key("right", "Column to the right", "right", () => step(1, 0)),
      {
        id: "board.open",
        title: "Open the card",
        group: "View",
        shortcut: "enter",
        hidden: true,
        when: () => useTargets.getState().cursor !== null,
        run: () => {
          const { cursor } = useTargets.getState();
          if (cursor) navigate(hrefFor(cursor));
        },
      },
      {
        id: "board.select",
        title: "Select the card",
        group: "View",
        shortcut: "x",
        hidden: true,
        when: () => useTargets.getState().cursor !== null,
        run: () =>
          useTargets.setState(({ cursor, selection }) => {
            if (!cursor) return {};
            const rest = selection.filter((ref) => ref.id !== cursor.id);
            return { selection: rest.length < selection.length ? rest : [...selection, cursor] };
          }),
      },
      {
        id: "board.clear",
        title: "Clear selection",
        group: "View",
        shortcut: "esc",
        hidden: true,
        when: () => useTargets.getState().selection.length > 0,
        run: () => useTargets.setState({ selection: [] }),
      },
      ...(canDrop
        ? [
            {
              ...key("moveRight", "Move the card one column right", "shift+right", () => shift(1)),
              hidden: false,
              repeat: false,
            },
            {
              ...key("moveLeft", "Move the card one column left", "shift+left", () => shift(-1)),
              hidden: false,
              repeat: false,
            },
          ]
        : []),
    ];
  }, [groupBy, canDrop]);
  useCommands(commands);
  useEffect(() => () => useTargets.setState({ selection: [], cursor: null }), []);

  const remember = useScrollMemory(`${id}:board`);
  const name = (key: unknown) => groups.find((group) => group.key === key)?.label ?? "the column";
  const announcements: Announcements = {
    onDragStart: () => "Picked up the card.",
    onDragOver: ({ over }) => (over ? `Over ${name(over.id)}.` : undefined),
    onDragEnd: ({ over }) => (over ? `Dropped in ${name(over.id)}.` : "Dropped where it was."),
    onDragCancel: () => "Put back.",
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      accessibility={{ announcements }}
      onDragStart={({ active }) => setDragging(active.data.current?.issueId as string)}
      onDragCancel={() => setDragging(null)}
      onDragEnd={onDragEnd}
    >
      <div
        ref={remember}
        className="obsidian-dashboard-shell-scroll flex min-h-0 flex-1 gap-2 overflow-x-auto overflow-y-hidden p-3"
      >
        {groups.map((group) => (
          <Column key={group.key} group={group} display={display} canDrop={canDrop} isDragging={dragging !== null} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{dragging && <DraggedCard id={dragging} by={groupBy} />}</DragOverlay>
    </DndContext>
  );
}

function Column({
  group,
  display,
  canDrop,
  isDragging,
}: {
  group: IssueGroup;
  display: ViewDisplay;
  canDrop: boolean;
  isDragging: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const canEdit = useCan("issues.write");
  const { setNodeRef, isOver } = useDroppable({ id: group.key, disabled: !canDrop, data: { scroller } });
  const virtualizer = useVirtualizer({
    count: group.items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => CARD + GAP,
    getItemKey: (index) => group.items[index]?.id ?? index,
    overscan: 5,
  });
  useEffect(() => {
    const reveal = (event: Event) => {
      const { group: key, row, id } = (event as CustomEvent<{ group: string; row: number; id: string }>).detail;
      if (key !== group.key) return;
      virtualizer.scrollToIndex(row, { align: "auto" });
      focusLater(() => {
        const card = scroller.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
        card?.scrollIntoView({ block: "nearest", inline: "nearest" });
        return card?.querySelector<HTMLElement>("a");
      });
    };
    window.addEventListener("helix:board-reveal", reveal);
    return () => window.removeEventListener("helix:board-reveal", reveal);
  }, [group.key, virtualizer]);
  const defaults = patchFor(display.groupBy, group.key);
  return (
    <section
      ref={setNodeRef}
      aria-label={`${group.label}, ${group.items.length}`}
      className={cn(
        "flex w-[272px] shrink-0 flex-col rounded-[10px] bg-sunken transition-shadow",
        isOver && "shadow-[inset_0_0_0_1.5px_var(--hx-line-strong)]",
      )}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 pl-3 pr-1.5 text-xs font-medium">
        <GroupHeading by={display.groupBy} group={group} />
        <span className="font-normal tabular-nums text-subtle">{group.items.length}</span>
        {canEdit && group.key !== "closed" && group.key !== "resolved" && (
          <IconButton
            label={`New issue in ${group.label}`}
            className="ml-auto size-6 text-subtle"
            onClick={() =>
              openCreateIssue({
                ...(display.groupBy === "label" && group.key !== "none"
                  ? { labelIds: [group.key] }
                  : (defaults as object)),
              })
            }
          >
            <Plus className="size-3.5!" />
          </IconButton>
        )}
      </header>
      <div
        ref={scroller}
        className={cn(
          "obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5",
          isDragging && "overflow-anchor-none",
        )}
      >
        <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const issue = group.items[item.index];
            return issue ? (
              <li
                key={item.key}
                className="absolute inset-x-0 top-0"
                style={{ height: CARD, transform: `translateY(${item.start}px)` }}
              >
                <DraggableCard issue={issue} group={group.key} by={display.groupBy} disabled={!canDrop} />
              </li>
            ) : null;
          })}
        </ul>
      </div>
    </section>
  );
}

const DraggableCard = memo(function DraggableCard({
  issue,
  group,
  by,
  disabled,
}: {
  issue: Issue;
  group: string;
  by: GroupBy;
  disabled: boolean;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `${group}/${issue.id}`,
    disabled,
    data: { issueId: issue.id, group },
  });
  return (
    <div ref={setNodeRef} {...listeners} className={cn("h-full", isDragging && "opacity-40")}>
      <Card issue={issue} by={by} />
    </div>
  );
});
function DraggedCard({ id, by }: { id: string; by: GroupBy }) {
  const issue = useRow("issues", id);
  return (
    <div className="h-[86px] w-[260px] rotate-1 cursor-grabbing rounded-lg shadow-layer">
      {issue && <Card issue={issue} by={by} />}
    </div>
  );
}

function Card({ issue, by }: { issue: Issue; by: GroupBy }) {
  const isCursor = useTargets((state) => state.cursor?.id === issue.id);
  const isSelected = useTargets((state) => state.selection.some((ref) => ref.id === issue.id));
  const assignee = useRow("users", issue.assigneeId);
  const run = useRow("executions", issue.latestExecutionId);
  const labels = useDerived(["labels"], () => issue.labelIds.flatMap((id) => store.get("labels", id) ?? []), [
    issue.labelIds,
  ]);
  const href = `/issues/${issue.identifier}`;
  return (
    <article
      data-card={issue.id}
      data-cursor={isCursor}
      data-selected={isSelected}
      onPointerMove={(event) => {
        if (!isCursor && (event.movementX !== 0 || event.movementY !== 0))
          useTargets.setState({ cursor: { type: "issue", id: issue.id } });
      }}
      className="relative flex h-full flex-col rounded-lg bg-raised px-3 py-2.5 text-sm shadow-control data-[cursor=true]:shadow-[0_0_0_1px_var(--hx-line-strong)] data-[selected=true]:bg-selected"
    >
      <a
        href={href}
        draggable={false}
        data-obj={`issue:${issue.id}`}
        tabIndex={isCursor ? 0 : -1}
        className="absolute inset-0 rounded-lg"
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
          event.preventDefault();
          if (event.shiftKey)
            useTargets.setState(({ selection }) => ({
              selection: selection.some((ref) => ref.id === issue.id)
                ? selection.filter((ref) => ref.id !== issue.id)
                : [...selection, { type: "issue", id: issue.id }],
            }));
          else navigate(href);
        }}
      >
        <span className="sr-only">
          {issue.identifier} {issue.title}
        </span>
      </a>
      <p className="line-clamp-2 min-h-0 flex-1 text-pretty leading-[18px]">{issue.title}</p>
      <div className="flex h-4 items-center gap-2 whitespace-nowrap text-2xs text-subtle">
        <PriorityIcon priority={issue.priority} />
        {by !== "status" && <StatusIcon status={issue.status} className="size-3" />}
        <span className="shrink-0 tabular-nums">{issue.identifier}</span>
        {issue.feedbackCount > 0 && (
          <span className="flex shrink-0 items-center gap-1 tabular-nums">
            <MessageSquareText className="size-3" />
            {issue.feedbackCount}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{labels.map((label) => label.name).join(", ")}</span>
        {run && (
          <span data-tip={provenLine(run)} className="shrink-0">
            {isActiveExecution(run.state) ? <ExecutionIcon state={run.state} /> : <Strand evidence={run.evidence} />}
          </span>
        )}
        {assignee && <Avatar user={assignee} size={16} />}
      </div>
    </article>
  );
}
