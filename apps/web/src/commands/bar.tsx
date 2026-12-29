import { type ActivityHit, OBJECT_TYPES, type ObjectRef, type ObjectType, type SearchHit } from "@helix/contracts";
import { fuzzyScore, type SearchMatch } from "@helix/search";
import { ChevronLeft, ChevronRight, Clock, CornerDownLeft, Search } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ActivityWords } from "@/components/activity-text.tsx";
import { Kbd, Time } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { filterOptions } from "@/components/ui/picker.tsx";
import { hrefFor, OBJECT_LABEL, refKey, titleOf } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { noteSearch, useRecents } from "@/data/recents.ts";
import { store } from "@/data/store.ts";
import { returnFocus } from "@/lib/focus-return.ts";
import { cn } from "@/lib/utils.ts";
import { navigate } from "@/nav/router.ts";
import { PreviewCard } from "@/preview/cards.tsx";
import { finishIndexing, index } from "@/search/local.ts";
import { chordOf } from "./keys.ts";
import { type QueryRow, queryHelp } from "./query-help.ts";
import {
  allCommands,
  type Command,
  type CommandContext,
  closeCommandBar,
  commandTitle,
  getCommand,
  type Icon,
  isAvailable,
  openCommandBar,
  shortcutOf,
  useCommandBar,
} from "./registry.ts";

/**
 * One bar for finding things and doing things. It answers from memory on every keystroke; the server adds matches in
 * long text (comments, documents, logs, code) below, so nothing already on screen moves when they arrive.
 */
interface Entry {
  key: string;
  title: string;
  /** Parts of the title that matched, [start, end). */
  ranges?: readonly (readonly [number, number])[] | undefined;
  mark?: ReactNode;
  icon?: Icon | undefined;
  hint?: ReactNode;
  detail?: ReactNode;
  shortcut?: string | undefined;
  danger?: boolean | undefined;
  selected?: boolean | undefined;
  target?: ObjectRef;
  href?: string;
  command?: Command;
  /** What the command acts on. */
  context?: CommandContext;
  keepOpen?: boolean | undefined;
  run: () => void;
}
interface Group {
  title: string;
  entries: Entry[];
}

const TABS: { id: string; label: string; types: readonly ObjectType[] | null }[] = [
  { id: "all", label: "Everything", types: null },
  { id: "issues", label: "Issues", types: ["issue"] },
  { id: "feedback", label: "Feedback", types: ["feedback", "customer", "error_group"] },
  { id: "runs", label: "Runs", types: ["execution", "agent", "runner"] },
  { id: "code", label: "Code", types: ["pull_request", "commit", "file", "repository"] },
  { id: "docs", label: "Documents", types: ["document"] },
  { id: "commands", label: "Commands", types: [] },
];

export function CommandBar() {
  const { open, commandId } = useCommandBar();
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    // Not when the bar goes on to ask for more: only once it is gone, unless what was chosen took the focus.
    if (wasOpen.current && !open) returnFocus();
    wasOpen.current = open;
  }, [open]);
  if (!open) return null;
  // A new key for each question, so its text and position start fresh.
  return createPortal(<Bar key={commandId ?? "search"} />, document.body);
}

function Bar() {
  "use no memo"; // Lists what the store holds right now; see data/hooks.ts.
  const [, redraw] = useState(0);
  const { commandId, context, nearby, initialQuery, searched: searchedFor } = useCommandBar();
  const command = commandId ? getCommand(commandId) : undefined;
  const [query, setQuery] = useState(() => initialQuery || (command?.input?.initial?.(context) ?? ""));
  const [tab, setTab] = useState(0);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  // What was typed appears at once even when a very large workspace makes results take a moment longer.
  const deferred = useDeferredValue(query);

  const isSearch = !command;
  const searched = useMemo(
    () => (command ? null : searchGroups(deferred, tab, context, nearby)),
    [command, context, nearby, deferred, tab],
  );
  const groups = searched ?? optionGroups(command as Command, context, deferred);
  const server = useServerHits(isSearch ? deferred : "", tab);
  const { hits, activity } = server;
  const all = useMemo(() => withServerHits(groups, { hits, activity }), [groups, hits, activity]);
  const entries = useMemo(() => all.flatMap((group) => group.entries), [all]);
  const at = Math.min(active, Math.max(0, entries.length - 1));
  const current = entries[at];

  useLayoutEffect(() => {
    input.current?.focus();
    if (commandId) input.current?.select();
  }, [commandId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active entry in view as it moves
  useLayoutEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at, all]);

  const choose = (entry: Entry | undefined, newTab = false) => {
    if (!entry) return;
    if (isSearch && query.trim()) noteSearch(query);
    if (newTab && entry.href) window.open(entry.href, "_blank", "noopener");
    else if (entry.command && (entry.command.options || entry.command.input))
      return void openCommandBar({
        commandId: entry.command.id,
        context: entry.context ?? context,
        searched: isSearch ? { query, context } : searchedFor,
      });
    if (!entry.keepOpen) closeCommandBar();
    if (!(newTab && entry.href)) entry.run();
    // Picking several labels: show the new marks.
    if (entry.keepOpen) redraw((n) => n + 1);
  };
  const back = () =>
    openCommandBar({ context: searchedFor?.context ?? context, initialQuery: searchedFor?.query ?? "" });

  // On the whole bar and not only its field: a click on the preview moves the focus, and the keys go on working.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const chord = chordOf(event.nativeEvent);
    // The next letter belongs in the field. Copying text that was selected in the preview must still work.
    if (event.target !== input.current && !event.ctrlKey && !event.metaKey) input.current?.focus();
    const step = chord === "down" || chord === "ctrl+n" ? 1 : chord === "up" || chord === "ctrl+p" ? -1 : 0;
    if (step) {
      event.preventDefault();
      if (entries.length > 0) setActive((at + step + entries.length) % entries.length);
    } else if (chord === "enter" || chord === "mod+enter") {
      event.preventDefault();
      if (command?.input) {
        const text = query.trim();
        if (!text) return;
        closeCommandBar();
        command.input.submit(text, context);
        return;
      }
      // Faster than the results: answer what was typed, not what was shown a moment ago.
      const latest =
        deferred === query
          ? current
          : (command ? optionGroups(command, context, query) : searchGroups(query, tab, context, nearby))[0]
              ?.entries[0];
      choose(latest, chord === "mod+enter");
    } else if (chord === "esc") {
      event.preventDefault();
      event.stopPropagation();
      if (commandId && searchedFor) back();
      else if (commandId) closeCommandBar();
      else if (query) setQuery("");
      else closeCommandBar();
    } else if (chord === "backspace" && !query && commandId) {
      event.preventDefault();
      back();
    } else if (chord === "backspace" && !query && context.targets.length > 0 && !event.repeat) {
      event.preventDefault();
      openCommandBar({ context: { targets: [], path: context.path } });
    } else if (chord === "tab" || chord === "shift+tab") {
      // The page behind is not part of this, so Tab never leaves the field.
      event.preventDefault();
      if (!isSearch) return;
      setTab((tab + (chord === "tab" ? 1 : TABS.length - 1)) % TABS.length);
      setActive(0);
    } else if (chord === "mod+k" && isSearch) {
      // Again on a result: what can be done with it.
      event.preventDefault();
      if (current?.target) {
        useCommandBar.setState({ context: { targets: [current.target], path: context.path } });
        setQuery("");
        setActive(0);
      } else closeCommandBar();
    }
  };

  const showPreview = isSearch && Boolean(current?.target);
  return (
    <div className="fixed inset-0 z-[60]">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it from the keyboard */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a backdrop */}
      <div data-layer="" className="absolute inset-0 animate-fade-in bg-(--hx-scrim)" onClick={closeCommandBar} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={command ? commandTitle(command, context) : "Search and commands"}
        data-layer=""
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={() => {
          if (!window.getSelection()?.toString()) input.current?.focus();
        }}
        className={cn(
          "obsidian-dashboard-shell-layer absolute left-1/2 top-[min(14vh,120px)] flex max-h-[min(560px,74vh)] w-[calc(100vw-24px)] -translate-x-1/2 animate-fade-in flex-col overflow-hidden rounded-xl bg-raised text-sm text-ink shadow-panel outline-none",
          isSearch ? "max-w-[860px]" : "max-w-[560px]",
        )}
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          {command ? (
            <button
              type="button"
              aria-label="Back to search"
              onClick={back}
              className="-ml-1 grid size-6 place-items-center rounded-md text-muted hover:bg-hover"
            >
              <ChevronLeft className="size-4" />
            </button>
          ) : (
            <Search className="size-4 shrink-0 text-subtle" aria-hidden />
          )}
          <TargetChips context={context} />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-autocomplete="list"
            aria-activedescendant={current ? `${id}-${at}` : undefined}
            aria-label={command ? commandTitle(command, context) : "Search everything, or type a command"}
            placeholder={
              command
                ? (command.input?.placeholder ?? command.placeholder ?? `${commandTitle(command, context)}…`)
                : context.targets.length > 0
                  ? "Choose an action, or search"
                  : "Search everything, or type a command"
            }
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-subtle"
          />
        </div>
        {isSearch && (
          <div
            role="tablist"
            aria-label="What to search"
            className="hx-scroll flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-2.5 py-1.5"
          >
            {TABS.map((item, i) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={i === tab}
                tabIndex={-1}
                onClick={() => {
                  setTab(i);
                  setActive(0);
                }}
                className={cn(
                  "h-6 shrink-0 rounded-md px-2 text-xs text-muted hover:text-ink",
                  i === tab && "bg-active font-medium text-ink",
                )}
              >
                {item.label}
              </button>
            ))}
            <span className="ml-auto hidden shrink-0 items-center gap-1 pl-3 sm:flex">
              <Kbd keys="tab" />
            </span>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <div
            ref={list}
            id={id}
            role="listbox"
            aria-label="Results"
            className="hx-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
          >
            {command?.input ? (
              <p className="px-2.5 py-3 text-muted">
                Press <Kbd keys="enter" className="align-middle" /> to save, <Kbd keys="esc" className="align-middle" />{" "}
                to go back.
              </p>
            ) : (
              <Results groups={all} id={id} active={at} onPoint={setActive} onChoose={choose} />
            )}
            {!command?.input && entries.length === 0 && <NoResults query={query} loading={server.loading} />}
          </div>
          {showPreview && current?.target && (
            <aside
              aria-label="Preview"
              className="hx-scroll hidden w-[320px] shrink-0 overflow-y-auto border-l border-line bg-surface md:block"
            >
              <PreviewCard key={refKey(current.target)} target={current.target} />
            </aside>
          )}
        </div>
        {isSearch && (
          <footer className="flex h-8 shrink-0 items-center gap-4 border-t border-line px-3.5 text-2xs text-subtle">
            <span className="flex items-center gap-1.5">
              <Kbd keys="enter" /> Open
            </span>
            {current?.target && (
              <>
                <span className="flex items-center gap-1.5">
                  <Kbd keys="mod+k" /> Actions
                </span>
                <span className="hidden items-center gap-1.5 sm:flex">
                  <Kbd keys="mod+enter" /> New tab
                </span>
              </>
            )}
            <span className="ml-auto" aria-live="polite">
              {server.loading ? "Searching text and code" : ""}
            </span>
          </footer>
        )}
      </div>
    </div>
  );
}

function targetLabel({ targets }: CommandContext): string | undefined {
  const [first] = targets;
  if (!first) return undefined;
  if (targets.length > 1) {
    const alike = targets.every(({ type }) => type === first.type);
    return `${targets.length} ${alike ? OBJECT_LABEL[first.type].many.toLowerCase() : "objects"}`;
  }
  return first.type === "issue"
    ? store.get("issues", first.id)?.identifier
    : (titleOf(first) ?? OBJECT_LABEL[first.type].one);
}
function TargetChips({ context }: { context: CommandContext }) {
  const [first] = context.targets;
  if (!first) return null;
  return (
    <span className="flex h-6 max-w-48 shrink-0 items-center gap-1.5 rounded-md bg-active px-2 text-xs">
      <ObjectMark target={first} className="size-3" />
      <span className="truncate">{targetLabel(context)}</span>
      <button
        type="button"
        aria-label="Search everything instead"
        className="-mr-1 grid size-4 place-items-center rounded text-subtle hover:text-ink"
        onClick={() => openCommandBar({ context: { targets: [], path: context.path } })}
      >
        ×
      </button>
    </span>
  );
}

function Results({
  groups,
  id,
  active,
  onPoint,
  onChoose,
}: {
  groups: Group[];
  id: string;
  active: number;
  onPoint: (index: number) => void;
  onChoose: (entry: Entry, newTab?: boolean) => void;
}) {
  let i = -1;
  return groups.map((group) => (
    // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox
    <div key={group.title} role="group" aria-label={group.title}>
      <div aria-hidden="true" className="px-2.5 pb-1 pt-2.5 text-2xs font-medium text-subtle first:pt-1">
        {group.title}
      </div>
      {group.entries.map((entry) => {
        i++;
        const position = i;
        const { icon: EntryIcon } = entry;
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keyboard
          // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input, as the combobox pattern asks
          <div
            key={entry.key}
            id={`${id}-${position}`}
            role="option"
            aria-selected={entry.selected ?? position === active}
            data-active={position === active}
            onPointerMove={() => position !== active && onPoint(position)}
            onClick={(event) => onChoose(entry, event.metaKey || event.ctrlKey)}
            className={cn(
              "flex min-h-[34px] cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1 data-[active=true]:bg-active",
              entry.danger && "text-bad",
            )}
          >
            <span className="grid size-4 shrink-0 place-items-center">
              {entry.mark ?? (EntryIcon && <EntryIcon className="size-4 text-muted" />)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-baseline gap-2">
                <span dir="auto" className="truncate">
                  <Highlighted text={entry.title} ranges={entry.ranges} />
                </span>
                {entry.hint && <span className="shrink-0 text-xs text-subtle">{entry.hint}</span>}
              </span>
              {entry.detail && <span className="block truncate text-xs text-muted">{entry.detail}</span>}
            </span>
            {entry.selected && <span className="shrink-0 text-xs text-muted">Current</span>}
            {entry.shortcut && <Kbd keys={entry.shortcut} />}
            {entry.command && (entry.command.options || entry.command.input) && (
              <ChevronRight className="size-3.5 shrink-0 text-faint" aria-hidden />
            )}
          </div>
        );
      })}
    </div>
  ));
}

export function Highlighted({
  text,
  ranges,
}: {
  text: string;
  ranges?: readonly (readonly [number, number])[] | undefined;
}) {
  if (!ranges || ranges.length === 0) return text;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of ranges) {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(
      <mark
        key={start}
        className="bg-transparent font-semibold text-inherit underline decoration-line-strong decoration-2 underline-offset-2"
      >
        {text.slice(start, end)}
      </mark>,
    );
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}

function NoResults({ query, loading }: { query: string; loading: boolean }) {
  if (loading) return <p className="px-2.5 py-6 text-center text-muted">Looking through text and code</p>;
  return (
    <div className="px-4 py-8 text-center">
      <p className="font-medium">Nothing matches “{query}”</p>
      <p className="mt-1 text-muted">Try fewer words, or a filter such as status:todo or assignee:me.</p>
    </div>
  );
}

/* ── What the bar shows ── */

const rangesOf = (matches: SearchMatch[]) => matches.find((match) => match.field === "title")?.ranges;

function objectEntry(target: ObjectRef, extra: Partial<Entry> = {}): Entry {
  const issue = target.type === "issue" ? store.get("issues", target.id) : undefined;
  const href = hrefFor(target);
  return {
    key: refKey(target),
    title: titleOf(target) ?? OBJECT_LABEL[target.type].one,
    mark: <ObjectMark target={target} className="size-4" />,
    hint: issue?.identifier,
    target,
    href,
    run: () => navigate(href),
    ...extra,
  };
}
function commandEntry(command: Command, context: CommandContext, ranges?: Entry["ranges"]): Entry {
  return {
    key: `command:${command.id}`,
    title: commandTitle(command, context),
    ranges,
    icon: command.icon ?? CornerDownLeft,
    shortcut: shortcutOf(command),
    danger: command.danger,
    command,
    context,
    run: () => command.run?.(context),
  };
}
/** Says which object a command would change when the search itself does not. */
const withTarget = (entry: Entry, context: CommandContext): Entry =>
  entry.command?.menu ? { ...entry, hint: targetLabel(context) } : entry;
const usable = (context: CommandContext) =>
  allCommands().filter(
    (command) => !command.hidden && isAvailable(command, context) && !command.id.startsWith("search."),
  );

function matchCommands(query: string, context: CommandContext, limit: number): { entries: Entry[]; best: number } {
  const found = usable(context)
    .flatMap((command) => {
      const title = commandTitle(command, context);
      const byTitle = fuzzyScore(query, title);
      // Together with the title, so "toggle theme" finds a command that says one of the words and is known by the other.
      const byKeyword = command.keywords
        ? (fuzzyScore(query, command.keywords) ?? fuzzyScore(query, `${title} ${command.keywords}`))
        : null;
      const score = Math.max(byTitle?.score ?? 0, (byKeyword?.score ?? 0) * 0.7);
      return score > 0 ? [{ command, score, ranges: byTitle?.ranges }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return {
    entries: found.map(({ command, ranges }) => commandEntry(command, context, ranges)),
    best: found[0]?.score ?? 0,
  };
}
const queryEntry = (row: QueryRow): Entry => ({
  key: `query:${row.href}`,
  title: row.title,
  detail: row.detail,
  icon: Search,
  href: row.href,
  run: () => navigate(row.href),
});

function searchGroups(raw: string, tabIndex: number, context: CommandContext, nearby: CommandContext): Group[] {
  const query = raw.trim();
  const tab = TABS[tabIndex] as (typeof TABS)[number];
  const onlyCommands = tab.id === "commands" || query.startsWith(">");
  const text = query.startsWith(">") ? query.slice(1).trim() : query;
  const about = context.targets.length > 0 ? context : nearby;
  const named = (entries: Entry[]) => (about === context ? entries : entries.map((entry) => withTarget(entry, about)));
  if (onlyCommands)
    return compact([
      {
        title: "Commands",
        entries: named(
          text ? matchCommands(text, about, 40).entries : usable(about).map((command) => commandEntry(command, about)),
        ),
      },
    ]);
  if (!query) return emptyGroups(tab, context);

  const here = context.path;
  const help = queryHelp(query, tab.types);
  if (help?.latest) {
    const shown = help.latest.filter((ref) => hrefFor(ref) !== here);
    return compact([
      { title: "Open as a list", entries: help.rows.map(queryEntry) },
      { title: shown[0] ? OBJECT_LABEL[shown[0].type].many : "", entries: shown.map((ref) => objectEntry(ref)) },
    ]);
  }
  finishIndexing();
  const recent = new Set(useRecents.getState().objects.map(refKey));
  const boost = { boost: (doc: { key: string }) => (recent.has(doc.key) ? 1.08 : 1) };
  const results = index.search(help?.text ?? query, {
    limit: tab.types ? 40 : 24,
    ...boost,
    ...(tab.types ? { types: tab.types } : {}),
    ...(help ? { filter: (doc) => help.matches({ type: doc.type, id: doc.id }) } : {}),
  });
  const objects = results.filter((result) => hrefFor(result.doc) !== here);
  const commands = tab.types || help ? { entries: [], best: 0 } : matchCommands(query, about, 6);

  // Sections appear in the order of their best hit, so the first entry is the best answer whatever its kind.
  const groups: Group[] = [];
  if (help) groups.push({ title: "Open as a list", entries: help.rows.map(queryEntry) });
  const byType = new Map<ObjectType, Entry[]>();
  for (const { doc, matches } of objects) {
    const entries = byType.get(doc.type) ?? [];
    const snippet = matches.find((match) => match.field === "text");
    entries.push(
      objectEntry(doc, {
        ranges: rangesOf(matches),
        title: titleOf(doc) ?? doc.title,
        ...(snippet && !rangesOf(matches) && doc.text ? { detail: around(doc.text, snippet.ranges) } : {}),
      }),
    );
    byType.set(doc.type, entries);
  }
  const sections = [...byType].map(([type, entries]) => ({
    title: OBJECT_LABEL[type].many,
    entries: tab.types ? entries : entries.slice(0, 6),
  }));
  // With a command that matches as well as this, people usually mean the command.
  const commandFirst =
    commands.best > 0 && commands.best >= (fuzzyScore(query, objects[0]?.doc.title ?? "")?.score ?? 0);
  const commandGroup = { title: "Commands", entries: named(commands.entries) };
  return compact([
    ...groups,
    ...(commandFirst ? [commandGroup] : []),
    ...sections,
    ...(commandFirst ? [] : [commandGroup]),
  ]);
}

/** Before anything is typed: actions for what is selected, then where this person was. */
function emptyGroups(tab: (typeof TABS)[number], context: CommandContext): Group[] {
  const { objects, searches } = useRecents.getState();
  const recent = objects
    .filter(
      (ref) => (!tab.types || tab.types.includes(ref.type)) && titleOf(ref) !== null && hrefFor(ref) !== context.path,
    )
    .slice(0, tab.types ? 20 : 6);
  const recentGroup = { title: "Recent", entries: recent.map((ref) => objectEntry(ref)) };
  if (tab.types) return compact([recentGroup]);
  const commands = usable(context);
  if (context.targets.length > 0) {
    const forTarget = commands.filter((command) => command.menu);
    const titles = [...new Set(forTarget.map((command) => command.group))];
    return compact([
      ...titles.map((title) => ({
        title,
        entries: forTarget
          .filter((command) => command.group === title)
          .map((command) => commandEntry(command, context)),
      })),
      recentGroup,
    ]);
  }
  const inGroup = (...names: string[]) =>
    commands.filter((command) => names.includes(command.group)).map((command) => commandEntry(command, context));
  return compact([
    recentGroup,
    { title: "Create", entries: inGroup("Create") },
    { title: "Go to", entries: inGroup("Go to") },
    {
      title: "Recent searches",
      entries: searches.slice(0, 5).map((text) => ({
        key: `search:${text}`,
        title: text,
        icon: Clock,
        keepOpen: true,
        run: () => openCommandBar({ initialQuery: text, context }),
      })),
    },
    { title: "More", entries: inGroup("View", "Workspace", "Help") },
  ]);
}

function optionGroups(command: Command, context: CommandContext, query: string): Group[] {
  const options = filterOptions(command.options?.(context, query) ?? [], query);
  return compact([
    {
      title: commandTitle(command, context),
      entries: options.map((option) => ({
        key: option.id,
        title: option.title,
        icon: option.icon,
        hint: option.hint,
        selected: option.selected,
        keepOpen: option.keepOpen,
        run: option.run,
      })),
    },
  ]);
}
const compact = (groups: Group[]) => groups.filter((group) => group.entries.length > 0);

function around(text: string, ranges: readonly (readonly [number, number])[]): string {
  const start = Math.max(0, (ranges[0]?.[0] ?? 0) - 40);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 160)}`;
}

/* ── Matches in text the browser does not hold ── */

interface ServerHits {
  hits: readonly SearchHit[];
  activity: readonly ActivityHit[];
}
const NOTHING: ServerHits = { hits: [], activity: [] };
function useServerHits(query: string, tabIndex: number): ServerHits & { loading: boolean } {
  const text = query.trim();
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 140);
    return () => clearTimeout(timer);
  }, [text]);
  const { types } = TABS[tabIndex] as (typeof TABS)[number];
  const enabled = settled.length >= 3 && settled === text && !settled.startsWith(">") && types?.length !== 0;
  const { data, isFetching } = useApi(
    "search.query",
    { query: { q: settled || "-", ...(types ? { types: types.join(",") } : {}) } },
    { enabled, staleTime: 15_000 },
  );
  // A tab can be newer than its server for a while, and an older one does not know every group.
  const { hits = NOTHING.hits, activity = NOTHING.activity }: Partial<ServerHits> = (enabled && data) || NOTHING;
  return { hits, activity, loading: enabled && isFetching };
}
const isKnownType = (type: string): type is ObjectType => (OBJECT_TYPES as readonly string[]).includes(type);
function withServerHits(groups: Group[], { hits, activity }: ServerHits): Group[] {
  const shown = new Set(groups.flatMap((group) => group.entries.map((entry) => entry.key)));
  const entries = hits.flatMap((hit): Entry[] => {
    // A comment is not an object of its own. It opens where it was written.
    const comment = hit.id.startsWith("cmt_") && hit.parent;
    const target = comment || { type: hit.type, id: hit.id };
    if (!isKnownType(hit.type) || (!comment && shown.has(refKey(target)))) return [];
    const href = comment ? hrefAt(comment, hit.id) : hrefFor(target);
    return [
      objectEntry(target, {
        key: hit.id,
        href,
        run: () => navigate(href),
        title: hit.title || (titleOf(target) ?? OBJECT_LABEL[hit.type].one),
        hint: hit.parent ? (titleOf(hit.parent) ?? OBJECT_LABEL[hit.type].one) : OBJECT_LABEL[hit.type].one,
        detail: <Highlighted text={hit.snippet} ranges={hit.ranges} />,
      }),
    ];
  });
  const text = { title: "In text and code", entries };
  const happened = { title: "Activity", entries: activity.flatMap(activityEntry) };
  // Text that holds all the words comes first. For "maya approved" there is usually none, and what she did is meant.
  const isInText = (hits[0]?.score ?? 0) >= 1;
  return [...groups, ...compact(isInText ? [text, happened] : [happened, text])];
}
/** A place in the history of an object. That of a run is with its evidence, which is not what every run opens with. */
const hrefAt = (target: ObjectRef, entry: string) =>
  `${hrefFor(target)}${target.type === "execution" ? "?tab=evidence" : ""}#${entry}`;

/** Opens the object at the entry. A comment is an entry of its own there. */
function activityEntry(activity: ActivityHit): Entry[] {
  const target = { type: activity.subjectType, id: activity.subjectId };
  const title = activity.subjectTitle || titleOf(target);
  if (!title) return [];
  const { commentId } = activity.data;
  const at = activity.verb === "comment.added" && typeof commentId === "string" ? commentId : activity.id;
  const href = hrefAt(target, at);
  return [
    objectEntry(target, {
      key: activity.id,
      href,
      run: () => navigate(href),
      title,
      hint: <Time iso={activity.createdAt} />,
      detail: (
        <>
          {activity.actor.name} <ActivityWords activity={activity} />
        </>
      ),
    }),
  ];
}
