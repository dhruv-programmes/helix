import type { Notification, ObjectRef } from "@helix/contracts";
import {
  AlarmClock,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  CheckCheck,
  Inbox as InboxIcon,
  Mail,
  MailOpen,
  Maximize2,
  Undo2,
} from "lucide-react";
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { updateNotifications } from "@/actions/other.ts";
import { DETAILS } from "@/app/routes.ts";
import { Guard } from "@/app/shell.tsx";
import { type Command, type CommandOption, runCommand, useCommands, useTargets } from "@/commands/registry.ts";
import { SelectionBar } from "@/components/list.tsx";
import { DashboardFilterMenu } from "@/components/obsidian/dashboard-shell.tsx";
import { Page } from "@/components/page.tsx";
import { Button, Checkbox, CommandKeys, EmptyState, IconButton, Kbd, Skeleton, Time } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useMyId } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { change } from "@/data/mutate.ts";
import { collectionOf, hrefFor, OBJECT_LABEL, useTitle } from "@/data/objects.ts";
import { usePreference } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { focusLater } from "@/lib/focus-later.ts";
import { dateTime, plural } from "@/lib/format.ts";
import { useLoaded } from "@/lib/loadable.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, setQuery, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { PreviewCard } from "@/preview/cards.tsx";
import {
  byDay,
  describe,
  groupByObject,
  type InboxGroup,
  isMine,
  isSnoozed,
  isWaiting,
  nextAfter,
  snoozeChoices,
} from "./groups.ts";

type View = "all" | "unread" | "later" | "archived";
const KINDS: { value: string; label: string; kinds: Notification["kind"][] }[] = [
  { value: "mentions", label: "Mentions", kinds: ["mention"] },
  { value: "assigned", label: "Assigned to you", kinds: ["assigned"] },
  { value: "comments", label: "Comments", kinds: ["comment"] },
  { value: "reviews", label: "Waiting for a review", kinds: ["review_requested", "execution_ready"] },
  { value: "failed", label: "Failed runs", kinds: ["execution_failed"] },
  { value: "feedback", label: "Customer feedback", kinds: ["feedback"] },
  { value: "status", label: "Status changes", kinds: ["status"] },
  { value: "system", label: "Notices from rules and HELIX", kinds: ["system"] },
];
const KIND_OPTIONS = [{ value: "", label: "Everything" }, ...KINDS.map(({ value, label }) => ({ value, label }))];

/** The list and the object fit beside each other from this width of the page. */
const WIDE = 860;
/** Passing over an entry is not reading it. */
const READ_AFTER = 700;

/** The newest change that put entries away, for the undo key. */
interface Handled {
  ids: string[];
  back: { archived: boolean } | { snoozedUntil: null };
  group: string | null;
}

export function InboxPage(_props: { params: Record<string, string> }) {
  const view = (useQueryParam("view") ?? "all") as View;
  const kind = useQueryParam("kind") ?? "";
  const onlyMine = useQueryParam("mine") === "1";
  const openId = useQueryParam("open");
  const me = useMyId();
  const now = useNow();
  const notifications = useTable("notifications");
  /** Null means that everything counts. */
  const mine = useDerived(
    ["notifications", "issues", "executions", "pullRequests"],
    () =>
      onlyMine
        ? store
            .all("notifications")
            .filter((item) => isMine(item, me, LOOKUP))
            .map((item) => item.id)
        : null,
    [onlyMine, me],
  );
  /** Read here, and kept in the unread list until the person leaves it, so rows do not vanish while reading. */
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());

  const { groups, counts } = useMemo(() => {
    const kinds = KINDS.find((each) => each.value === kind)?.kinds;
    const allowed = mine && new Set(mine);
    const matching = notifications.filter(
      (item) => (!kinds || kinds.includes(item.kind)) && (!allowed || allowed.has(item.id)),
    );
    const waiting = groupByObject(
      matching.filter((item) => isWaiting(item, now)),
      now,
    );
    const later = matching.filter((item) => isSnoozed(item, now));
    const archived = matching.filter((item) => item.archivedAt !== null);
    const shown =
      view === "later"
        ? groupByObject(later, now)
        : view === "archived"
          ? groupByObject(archived, now)
          : view === "unread"
            ? waiting.filter((group) => group.unread > 0 || group.id === openId || kept.has(group.id))
            : waiting;
    return {
      groups: shown,
      counts: {
        // Messages, not entries: the sidebar counts the same way.
        unread: waiting.reduce((sum, group) => sum + group.unread, 0),
        unreadEntries: waiting.filter((group) => group.unread > 0).length,
        later: groupByObject(later, now).length,
        archived: archived.length,
      },
    };
  }, [notifications, mine, kind, view, openId, kept, now]);
  const days = useMemo(() => byDay(groups, now), [groups, now]);

  const [frame, wide] = useWide();
  const [cursor, setCursor] = useState<string | null>(null);
  const open = groups.find((group) => group.id === openId) ?? null;
  const at = open?.id ?? (groups.some((group) => group.id === cursor) ? cursor : null);
  const list = useRef<HTMLDivElement>(null);
  const last = useRef<Handled | null>(null);
  /** Whether opening the entry added a history step, which closing it should take back. */
  const stepped = useRef(false);

  const show = (id: string | null) => {
    setCursor(id);
    // On a phone the entry replaces the list, so the browser's Back must lead to the list again.
    const step = !wide && !open && id !== null;
    if (step) stepped.current = true;
    setQuery({ open: id }, { replace: !step });
  };
  const close = () => {
    if (stepped.current) history.back();
    else setQuery({ open: null });
    stepped.current = false;
  };
  const move = (step: 1 | -1, extend = false) => {
    const from = groups.findIndex((group) => group.id === at);
    const next = groups[from < 0 ? (step === 1 ? 0 : groups.length - 1) : from + step];
    if (!next) return;
    const origin = groups[from];
    if (extend && origin) {
      const { selection } = useTargets.getState();
      if (selection.some((ref) => keyOf(ref) === next.id)) select([origin], false);
      else select([origin, next], true);
    }
    if (wide || open) show(next.id);
    else setCursor(next.id);
    focusLater(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"]`);
      row?.scrollIntoView({ block: "nearest" });
      return row?.querySelector<HTMLElement>("[data-row-link]");
    });
  };
  /** The selected entries, else the one that is open or under the cursor. */
  const acting = () => {
    const { selection } = useTargets.getState();
    const chosen = selection.length > 0 ? new Set(selection.map(keyOf)) : new Set([at]);
    return groups.filter((group) => chosen.has(group.id));
  };
  const idsOf = (chosen: readonly InboxGroup[], which: (item: Notification) => boolean = () => true) =>
    chosen.flatMap((group) => group.items.filter(which).map((item) => item.id)).slice(0, 500);

  /** Entries leave the list; the next one takes their place. */
  const putAway = (chosen: readonly InboxGroup[]) => {
    const next = nextAfter(
      groups.map((group) => group.id),
      new Set(chosen.map((group) => group.id)),
      at,
    );
    useTargets.setState({ selection: [] });
    if (open) show(next);
    else setCursor(next);
  };
  const setArchived = (chosen: readonly InboxGroup[], archived: boolean) => {
    const ids = idsOf(chosen);
    if (ids.length === 0) return;
    putAway(chosen);
    last.current = { ids, back: { archived: !archived }, group: chosen[0]?.id ?? null };
    updateNotifications(ids, { archived });
  };
  const snooze = (chosen: readonly InboxGroup[], until: Date | null) => {
    const ids = idsOf(chosen);
    if (ids.length === 0) return;
    putAway(chosen);
    const snoozedUntil = until?.toISOString() ?? null;
    last.current = { ids, back: { snoozedUntil: null }, group: chosen[0]?.id ?? null };
    // It comes back unread, because coming back is the point.
    const patch = { snoozedUntil, ...(until ? { read: false } : {}) };
    change(
      "notifications.update",
      { body: { ids, ...patch } },
      {
        optimistic: ids.map((id) => ({
          collection: "notifications",
          id,
          change: { snoozedUntil, ...(until ? { readAt: null } : {}) },
        })),
        failure: "change when this comes back",
        ...(until && snoozedUntil
          ? {
              undo: {
                message: `Comes back ${dateTime(snoozedUntil)}`,
                run: () => updateNotifications(ids, { snoozedUntil: null }),
              },
            }
          : {}),
      },
    );
  };
  const setRead = (chosen: readonly InboxGroup[], read: boolean) => {
    // Unread marks one message, the newest, so the count grows by what the person asked for.
    const ids = read
      ? idsOf(chosen, (item) => item.readAt === null)
      : chosen.flatMap((group) => group.items.slice(0, 1).map((item) => item.id));
    if (ids.length > 0) updateNotifications(ids, { read });
    setKept((current) => new Set([...current].filter((id) => !chosen.some((group) => group.id === id))));
  };
  const undo = () => {
    const handled = last.current;
    if (!handled) return;
    last.current = null;
    updateNotifications(handled.ids, handled.back);
    if (handled.group && (wide || open)) show(handled.group);
  };

  // Commands are registered once and read the newest state through this.
  const actions = { show, close, move, acting, setArchived, snooze, setRead, undo, groups, at, open, wide, view, last };
  const live = useRef(actions);
  useLayoutEffect(() => {
    live.current = actions;
  });
  const commands = useMemo((): Command[] => inboxCommands(live), []);
  useCommands(commands);

  // What commands such as "assign" act on: the entry in front of the person.
  useEffect(() => {
    useTargets.setState({ cursor: at ? refOf(at) : null });
  }, [at]);
  useEffect(() => () => useTargets.setState({ selection: [], cursor: null }), []);
  useEffect(() => {
    const present = new Set(groups.map((group) => group.id));
    useTargets.setState(({ selection }) => ({ selection: selection.filter((ref) => present.has(keyOf(ref))) }));
  }, [groups]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another view starts afresh
  useEffect(() => {
    setKept(new Set());
    useTargets.setState({ selection: [] });
  }, [view, kind, onlyMine]);

  const newest = open?.items[0]?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when an entry opens or grows, not when it is marked unread
  useEffect(() => {
    if (!open || open.unread === 0 || view === "later" || view === "archived") return;
    const timer = setTimeout(() => {
      const group = live.current.open;
      const ids = group?.items.filter((item) => item.readAt === null).map((item) => item.id) ?? [];
      if (!group || ids.length === 0 || document.hidden) return;
      setKept((current) => new Set([...current, group.id]));
      updateNotifications(ids, { read: true });
    }, READ_AFTER);
    return () => clearTimeout(timer);
  }, [open?.id, newest, view]);

  const pick = useCallback((id: string) => live.current.show(id), []);
  const toggle = useCallback((id: string, shiftKey: boolean) => {
    const { groups: all } = live.current;
    const { selection } = useTargets.getState();
    const anchor = selection.at(-1);
    const group = all.find((each) => each.id === id);
    if (!group) return;
    if (shiftKey && anchor) {
      const [from = 0, to = 0] = [
        all.findIndex((each) => each.id === keyOf(anchor)),
        all.findIndex((each) => each.id === id),
      ].sort((a, b) => a - b);
      select(all.slice(Math.max(0, from), to + 1), true);
    } else select([group], !selection.some((ref) => keyOf(ref) === id));
  }, []);
  const archiveOne = useCallback((id: string) => {
    const { groups: all, setArchived: put, view: shown } = live.current;
    put(
      all.filter((group) => group.id === id),
      shown !== "archived",
    );
  }, []);
  const scroller = useScrollMemory(`inbox:${view}`);

  const isFiltered = kind !== "" || onlyMine;
  const hasUnread = counts.unread > 0;
  const showList = wide || !open;
  /** Without any entry there is nothing to put beside the list. */
  const isEmpty = groups.length === 0 && !open;
  const showEntry = !isEmpty && (wide || open !== null);
  return (
    <Page
      title="Inbox"
      scroll={false}
      tabs={[
        { value: "all", label: "All" },
        { value: "unread", label: "Unread", ...(hasUnread ? { count: counts.unread } : {}) },
        { value: "later", label: "Later", ...(counts.later > 0 ? { count: counts.later } : {}) },
        // Archived entries are not sent to the browser again, so this exists only while there is something in it.
        ...(counts.archived > 0 || view === "archived" ? [{ value: "archived", label: "Archived" }] : []),
      ]}
      tab={view}
      onTabChange={(value) => setQuery({ view: value === "all" ? null : value, open: null }, {})}
      headerActions={
        showList &&
        hasUnread && (
          <Button onClick={() => runCommand("inbox.readAll")}>
            <CheckCheck /> Mark all as read
          </Button>
        )
      }
      filters={
        showList ? (
          <>
            <DashboardFilterMenu
              label="Show"
              value={kind}
              options={KIND_OPTIONS}
              onValueChange={(value) => setQuery({ kind: value || null, open: null })}
            />
            <Button
              variant={onlyMine ? "muted" : "secondary"}
              aria-pressed={onlyMine}
              data-tip="Mentions, reviews, and work you own or started"
              onClick={() => setQuery({ mine: onlyMine ? null : "1", open: null })}
            >
              Only mine
            </Button>
          </>
        ) : undefined
      }
    >
      <div ref={frame} className="flex min-h-0 flex-1">
        {showList && (
          <div
            className={cn(
              "relative flex min-h-0 min-w-0 flex-col",
              wide && !isEmpty ? "w-[min(400px,38%)] shrink-0 border-r border-line" : "flex-1",
            )}
          >
            <div
              ref={(element) => {
                list.current = element;
                return scroller(element);
              }}
              className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              {groups.length === 0 ? (
                <NothingHere view={view} isFiltered={isFiltered} />
              ) : (
                days.map((day) => (
                  <section key={day.key} aria-label={day.label}>
                    <h2 className="sticky top-0 z-[2] flex h-8 items-center border-b border-line bg-canvas px-4 text-xs font-medium">
                      {day.label}
                    </h2>
                    <ul>
                      {day.groups.map((group) => (
                        <Row
                          key={group.id}
                          group={group}
                          isCurrent={group.id === at}
                          isArchived={view === "archived"}
                          isBeside={wide}
                          onOpen={pick}
                          onToggle={toggle}
                          onArchive={archiveOne}
                        />
                      ))}
                    </ul>
                  </section>
                ))
              )}
              {view === "archived" && groups.length > 0 && (
                <p className="px-4 py-3 text-xs text-subtle">
                  This list holds what was archived recently. HELIX leaves archived notifications out when it loads the
                  workspace again.
                </p>
              )}
            </div>
            <Bulk
              view={view}
              onRead={(read) => setRead(acting(), read)}
              onArchive={() => setArchived(acting(), view !== "archived")}
              onSnooze={(until) => snooze(acting(), until)}
            />
          </div>
        )}
        {showEntry &&
          (open ? (
            <Entry
              key={open.id}
              group={open}
              view={view}
              onBack={wide ? null : close}
              onRead={(read) => setRead([open], read)}
              onArchive={() => setArchived([open], view !== "archived")}
              onSnooze={(until) => snooze([open], until)}
            />
          ) : (
            <Overview unread={counts.unread} entries={counts.unreadEntries} />
          ))}
      </div>
    </Page>
  );
}

const LOOKUP: Parameters<typeof isMine>[2] = {
  issue: (id) => store.get("issues", id),
  execution: (id) => store.get("executions", id),
  pullRequest: (id) => store.get("pullRequests", id),
};
const keyOf = (ref: ObjectRef) => `${ref.type}:${ref.id}`;
const refOf = (key: string): ObjectRef => {
  const split = key.indexOf(":");
  return { type: key.slice(0, split) as ObjectRef["type"], id: key.slice(split + 1) };
};
function select(groups: readonly InboxGroup[], on: boolean): void {
  const ids = new Set(groups.map((group) => group.id));
  useTargets.setState(({ selection }) => {
    const rest = selection.filter((ref) => !ids.has(keyOf(ref)));
    return { selection: on ? [...rest, ...groups.map((group) => group.ref)] : rest };
  });
}

/** Whether both panes fit. Measured on the page itself, because the sidebar and the side panel take room as well. */
function useWide(): [(element: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= WIDE + 220);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setWide(element.clientWidth >= WIDE);
    const observer = new ResizeObserver(() => setWide(element.clientWidth >= WIDE));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [measure, wide];
}

const at = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const snoozeOptions = (choose: (until: Date) => void): CommandOption[] =>
  snoozeChoices(new Date()).map(({ id, title, until }) => ({
    id,
    title,
    hint: at.format(until),
    run: () => choose(until),
  }));

interface Live {
  show: (id: string | null) => void;
  close: () => void;
  move: (step: 1 | -1, extend?: boolean) => void;
  acting: () => InboxGroup[];
  setArchived: (chosen: readonly InboxGroup[], archived: boolean) => void;
  snooze: (chosen: readonly InboxGroup[], until: Date | null) => void;
  setRead: (chosen: readonly InboxGroup[], read: boolean) => void;
  undo: () => void;
  groups: readonly InboxGroup[];
  at: string | null;
  open: InboxGroup | null;
  wide: boolean;
  view: View;
  last: { current: Handled | null };
}
function inboxCommands(live: { current: Live }): Command[] {
  const has = () => live.current.acting().length > 0;
  const step = (id: string, title: string, shortcut: string, by: 1 | -1, extend = false): Command => ({
    id,
    title,
    group: "View",
    shortcut,
    repeat: true,
    hidden: true,
    run: () => live.current.move(by, extend),
  });
  const enter = (id: string, shortcut: string): Command => ({
    id,
    title: "Open the row",
    group: "View",
    shortcut,
    hidden: true,
    when: () => live.current.at !== null,
    run: () => {
      const { at: current, open, show } = live.current;
      if (!current) return;
      // Beside the list the entry is already open, so Enter goes to the object itself.
      if (open) navigate(placeOf(open.ref));
      else show(current);
    },
  });
  return [
    step("list.next", "Next row", "j", 1),
    step("list.previous", "Previous row", "k", -1),
    step("list.down", "Next row", "down", 1),
    step("list.up", "Previous row", "up", -1),
    step("list.extendDown", "Select downwards", "shift+down", 1, true),
    step("list.extendUp", "Select upwards", "shift+up", -1, true),
    enter("list.open", "enter"),
    enter("list.openO", "o"),
    {
      id: "list.select",
      title: "Select the row",
      group: "View",
      shortcut: "x",
      hidden: true,
      when: () => live.current.at !== null,
      run: () => {
        const { at: current, groups } = live.current;
        const { selection } = useTargets.getState();
        select(
          groups.filter((group) => group.id === current),
          !selection.some((ref) => keyOf(ref) === current),
        );
      },
    },
    {
      id: "list.selectAll",
      title: "Select all",
      group: "View",
      shortcut: "mod+a",
      run: () => select(live.current.groups, true),
    },
    {
      id: "inbox.back",
      title: "Back to list",
      group: "View",
      shortcut: "esc",
      hidden: true,
      when: () => live.current.open !== null && !live.current.wide,
      run: () => live.current.close(),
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
    {
      id: "inbox.archive",
      title: () => (live.current.view === "archived" ? "Move to inbox" : "Archive"),
      group: "Suggested",
      icon: Archive,
      shortcut: "d",
      keywords: "done dismiss clear",
      when: has,
      run: () => live.current.setArchived(live.current.acting(), live.current.view !== "archived"),
    },
    {
      id: "inbox.toggleRead",
      title: () => (live.current.acting().some((group) => group.unread > 0) ? "Mark as read" : "Mark as unread"),
      group: "Suggested",
      icon: MailOpen,
      shortcut: "u",
      when: has,
      run: () => {
        const chosen = live.current.acting();
        live.current.setRead(
          chosen,
          chosen.some((group) => group.unread > 0),
        );
      },
    },
    {
      id: "inbox.snooze",
      title: "Snooze",
      group: "Suggested",
      icon: AlarmClock,
      shortcut: "h",
      keywords: "snooze remind hide",
      when: () => has() && live.current.view !== "archived",
      options: () => {
        const chosen = live.current.acting();
        return snoozeOptions((until) => live.current.snooze(chosen, until));
      },
    },
    {
      id: "inbox.undo",
      title: "Undo",
      group: "Suggested",
      icon: Undo2,
      shortcut: "mod+z",
      keywords: "undo restore archive",
      when: () => live.current.last.current !== null,
      run: () => live.current.undo(),
    },
  ];
}

/* ── The list ── */

/** What it is about. A run is named by its issue, because nobody remembers run numbers. */
function useSubject(group: InboxGroup): { identifier: string | null; title: string; isMissing: boolean } {
  const { ref, items } = group;
  const row = useRow(collectionOf(ref.type) ?? "issues", collectionOf(ref.type) ? ref.id : null);
  const title = useTitle(ref);
  const run = useRow("executions", ref.type === "execution" ? ref.id : null);
  const issue = useRow("issues", ref.type === "issue" ? ref.id : (run?.issueId ?? null));
  if (run) return { identifier: `Run ${run.number}`, title: issue?.title ?? "The issue was deleted", isMissing: false };
  if (issue) return { identifier: issue.identifier, title: issue.title, isMissing: false };
  return {
    identifier: null,
    title: (row && title) || items[0]?.title || OBJECT_LABEL[ref.type].one,
    isMissing: collectionOf(ref.type) !== null && !row,
  };
}

const Row = memo(function Row({
  group,
  isCurrent,
  isArchived,
  isBeside,
  onOpen,
  onToggle,
  onArchive,
}: {
  group: InboxGroup;
  isCurrent: boolean;
  isArchived: boolean;
  /** The object opens beside the list, so a preview over the whole row would only repeat it. */
  isBeside: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string, shiftKey: boolean) => void;
  onArchive: (id: string) => void;
}) {
  const selected = useTargets((state) => state.selection.some((ref) => keyOf(ref) === group.id));
  const selecting = useTargets((state) => state.selection.length > 0);
  const compact = usePreference("density") === "compact";
  const { identifier, title, isMissing } = useSubject(group);
  const newest = group.items[0] as Notification;
  const { text, quote } = describe(newest);
  const isUnread = group.unread > 0;
  return (
    <li
      data-row={group.id}
      data-selected={selected}
      className={cn(
        "group/row relative flex items-start gap-2.5 border-b border-line pr-4 pl-2.5 text-sm [content-visibility:auto] hover:bg-hover data-[selected=true]:bg-selected",
        compact ? "py-1.5 [contain-intrinsic-size:auto_49px]" : "py-2.5 [contain-intrinsic-size:auto_57px]",
        isCurrent && "bg-active!",
      )}
    >
      <a
        href={placeOf(group.ref)}
        data-row-link=""
        data-obj={isBeside ? undefined : group.id}
        aria-current={isCurrent || undefined}
        className="absolute inset-0 -outline-offset-2"
        onClick={(event) => {
          if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey) return;
          event.preventDefault();
          if (event.shiftKey) onToggle(group.id, true);
          else onOpen(group.id);
        }}
      >
        <span className="sr-only">
          {isUnread ? "Unread: " : ""}
          {identifier} {title}. {text}
        </span>
      </a>
      {/* The unread dot gives way to the checkbox, in the same place. */}
      <span className="relative grid h-5 w-3.5 shrink-0 place-items-center">
        {isUnread && (
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full bg-info group-hover/row:opacity-0 pointer-coarse:opacity-100!",
              (selected || selecting) && "opacity-0",
            )}
          />
        )}
        <Checkbox
          checked={selected}
          label={`Select ${identifier ?? title}`}
          onChange={({ shiftKey }) => onToggle(group.id, shiftKey)}
          className={cn(
            "absolute! z-[1] opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden",
            (selected || selecting) && "opacity-100",
          )}
        />
      </span>
      <span className="relative z-[1] flex h-5 shrink-0 items-center" data-obj={group.id}>
        <ObjectMark target={group.ref} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5" aria-hidden="true">
        <span className="flex items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate", isUnread ? "font-medium" : "text-muted")}>
            {identifier && <span className="mr-1.5 font-normal tabular-nums text-subtle">{identifier}</span>}
            {title}
          </span>
          <Time iso={group.at} className="relative z-[1] shrink-0 text-xs text-subtle group-hover/row:invisible" />
        </span>
        <span className="flex items-baseline gap-2 text-xs text-muted">
          <span className="min-w-0 flex-1 truncate">
            {group.reminded && <span className="text-ink">Back as you asked. </span>}
            {isMissing ? newest.body || "No longer available" : text}
            {quote && !isMissing && <span className="text-subtle"> {oneLine(quote)}</span>}
          </span>
          {group.items.length > 1 && (
            <span
              data-tip={plural(group.items.length, "notification")}
              className="relative z-[1] shrink-0 tabular-nums"
            >
              {group.items.length}
            </span>
          )}
        </span>
      </span>
      <span className="absolute top-1.5 right-3 z-[1] hidden group-hover/row:block pointer-coarse:hidden!">
        <IconButton
          label={isArchived ? "Move back to the inbox" : "Archive"}
          shortcut="d"
          onClick={() => onArchive(group.id)}
        >
          {isArchived ? <ArchiveRestore className="size-3.5!" /> : <Archive className="size-3.5!" />}
        </IconButton>
      </span>
    </li>
  );
});
/** Markdown signs and line breaks say nothing in one line of a list. */
const oneLine = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

function Bulk({
  view,
  onRead,
  onArchive,
  onSnooze,
}: {
  view: View;
  onRead: (read: boolean) => void;
  onArchive: () => void;
  onSnooze: (until: Date | null) => void;
}) {
  return (
    <SelectionBar noun="item">
      <IconButton label="Mark as read" onClick={() => onRead(true)}>
        <MailOpen />
      </IconButton>
      <IconButton label="Mark as unread" onClick={() => onRead(false)}>
        <Mail />
      </IconButton>
      {view === "later" ? (
        <IconButton label="Bring back now" onClick={() => onSnooze(null)}>
          <Undo2 />
        </IconButton>
      ) : (
        view !== "archived" && (
          <Picker
            label="Put off until later"
            shortcut="h"
            align="end"
            width={240}
            className="size-(--hx-control) justify-center px-0 text-muted hover:text-ink"
            options={() => snoozeOptions(onSnooze)}
          >
            <AlarmClock className="size-4" />
          </Picker>
        )
      )}
      <Button variant="primary" onClick={onArchive}>
        {view === "archived" ? "Move back" : "Archive"}
      </Button>
    </SelectionBar>
  );
}

function NothingHere({ view, isFiltered }: { view: View; isFiltered: boolean }) {
  if (isFiltered)
    return (
      <EmptyState
        title="No notifications match"
        action={<Button onClick={() => setQuery({ kind: null, mine: null })}>Show everything</Button>}
      >
        Other kinds of notifications may be waiting.
      </EmptyState>
    );
  if (view === "unread")
    return (
      <EmptyState
        icon={<CheckCheck />}
        title="You have read everything"
        action={<Button onClick={() => setQuery({ view: null })}>Show all notifications</Button>}
      />
    );
  if (view === "later")
    return (
      <EmptyState icon={<AlarmClock />} title="Nothing is put off">
        Put a notification off with <Kbd keys="h" className="mx-0.5 align-middle" /> and it comes back here when you
        say.
      </EmptyState>
    );
  if (view === "archived") return <EmptyState icon={<Archive />} title="Nothing was archived recently" />;
  return (
    <EmptyState icon={<InboxIcon />} title="Nothing needs you">
      Mentions, assignments, replies, and runs that finished or failed appear here.
    </EmptyState>
  );
}

/* ── The entry ── */

/** Beside the list while nothing is open. */
function Overview({ unread, entries }: { unread: number; entries: number }) {
  const keys: [string, string][] = [
    ["j", "Next notification"],
    ["k", "Previous notification"],
    ["d", "Archive it and go to the next"],
    ["h", "Put it off until later"],
    ["u", "Mark as read or unread"],
    ["mod+z", "Bring back the last one"],
  ];
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 p-6 text-sm">
      <p className="text-base font-medium">
        {unread === 0
          ? "You have read everything"
          : `${plural(unread, "unread notification")}${entries < unread ? ` about ${plural(entries, "item")}` : ""}`}
      </p>
      <dl className="flex flex-col gap-2 text-muted pointer-coarse:hidden">
        {keys.map(([key, text]) => (
          <div key={key} className="flex items-center gap-3">
            <dt className="w-16">
              <Kbd keys={key} />
            </dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const SHOWN = 3;
function Entry({
  group,
  view,
  onBack,
  onRead,
  onArchive,
  onSnooze,
}: {
  group: InboxGroup;
  view: View;
  onBack: (() => void) | null;
  onRead: (read: boolean) => void;
  onArchive: () => void;
  onSnooze: (until: Date | null) => void;
}) {
  const { ref, items } = group;
  const Detail = useLoaded(DETAILS[ref.type]);
  const [all, setAll] = useState(false);
  const { title, identifier } = useSubject(group);
  const until = items[0]?.snoozedUntil;
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <section aria-label={identifier ?? title} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-3">
        {onBack && (
          <IconButton label="Back to list" shortcut="esc" onClick={onBack} className="-ml-1">
            <ArrowLeft />
          </IconButton>
        )}
        <Button variant="secondary" onClick={onArchive}>
          {view === "archived" ? <ArchiveRestore /> : <Archive />}
          {view === "archived" ? "Move back to the inbox" : "Archive"}
          <CommandKeys id="inbox.archive" className="-mr-0.5" />
        </Button>
        {view === "later" ? (
          <Button variant="ghost" onClick={() => onSnooze(null)}>
            <Undo2 /> Bring back now
          </Button>
        ) : (
          view !== "archived" && (
            <Picker
              label="Put off until later"
              shortcut="h"
              width={240}
              className="h-(--hx-control) gap-1.5 px-2.5 text-xs font-medium text-muted hover:text-ink"
              options={() => snoozeOptions(onSnooze)}
            >
              <AlarmClock className="size-3.5" /> Later
            </Picker>
          )
        )}
        <span className="flex-1" />
        <IconButton
          label={group.unread > 0 ? "Mark as read" : "Mark as unread"}
          shortcut="u"
          onClick={() => onRead(group.unread > 0)}
        >
          {group.unread > 0 ? <MailOpen /> : <Mail />}
        </IconButton>
        <IconButton label={`Open the ${OBJECT_LABEL[ref.type].one.toLowerCase()}`} shortcut="enter" asChild>
          <Link href={placeOf(ref)}>
            <Maximize2 className="size-3.5!" />
          </Link>
        </IconButton>
      </header>
      <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="shrink-0 border-b border-line bg-canvas px-5 py-3">
          {view === "later" && until && <p className="mb-2 text-xs text-muted">Comes back {dateTime(until)}</p>}
          <ul className="flex flex-col gap-2 text-sm">
            {shown.map((item) => (
              <Reason key={item.id} item={item} />
            ))}
          </ul>
          {items.length > SHOWN && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll(!all)}
              className="mt-2 text-xs text-muted hover:text-ink"
            >
              {all ? "Show fewer" : `Show ${items.length - SHOWN} earlier`}
            </button>
          )}
        </div>
        <Guard>
          {DETAILS[ref.type] ? (
            Detail ? (
              <Detail id={ref.id} />
            ) : (
              <Skeleton lines={7} className="p-5" />
            )
          ) : (
            <div className="max-w-md p-5">
              <div className="overflow-hidden rounded-[10px] bg-raised shadow-control">
                <PreviewCard target={ref} />
              </div>
              {ref.type === "user" && (
                <Button asChild variant="primary" className="mt-3">
                  <Link href={placeOf(ref)}>Open members</Link>
                </Button>
              )}
            </div>
          )}
        </Guard>
      </div>
    </section>
  );
}

/** News about a person is for whoever manages them, so it leads there and not to their issues. */
const placeOf = (ref: InboxGroup["ref"]) => (ref.type === "user" ? "/settings/members" : hrefFor(ref));

/** Why this is in the inbox, in one or two lines each. */
function Reason({ item }: { item: Notification }): ReactNode {
  const { text, quote } = describe(item);
  return (
    <li className="flex items-baseline gap-3">
      <span className="min-w-0 flex-1">
        <span className={item.readAt === null ? "font-medium" : undefined}>{text}</span>
        {/* A failure says what to do about it, so it is shown whole, and with every character of a path. */}
        {quote && (
          <span
            className={cn(
              "text-muted",
              item.kind === "execution_failed" ? "block [overflow-wrap:anywhere]" : "line-clamp-2",
            )}
          >
            {item.kind === "execution_failed" ? quote : oneLine(quote)}
          </span>
        )}
      </span>
      <Time iso={item.createdAt} className="shrink-0 text-xs text-subtle" />
    </li>
  );
}
