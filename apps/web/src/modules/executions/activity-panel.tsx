import { type Execution, isActiveExecution } from "@helix/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ChevronRight,
  CircleAlert,
  FilePen,
  Gauge,
  MessageSquareText,
  Search,
  ShieldCheck,
  SquareTerminal,
  UserRoundCheck,
  X,
} from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { CopyButton } from "@/components/code.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, EmptyState, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { dateTime, duration, plural, timeOfDay } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { type RunLogState, useRunLog } from "./run-log.ts";
import {
  inFilter,
  outputExcerpt,
  type Progress,
  STORY_FILTERS,
  type StoryItem,
  storyText,
  tellStory,
} from "./story.ts";
import { useChoice } from "./use-address.ts";

/** What happened in a run, as it happens. Only the entries on screen are drawn, so a very long run scrolls like a short one. */
export function ActivityPanel({
  run,
  inAddress,
  openFile,
}: {
  run: Execution;
  inAddress: boolean;
  openFile: (path: string) => void;
}) {
  const log = useRunLog(run);
  const [chosen, setChosen] = useChoice("show", inAddress);
  const [find, setFind] = useChoice("find", inAddress);
  const filter = STORY_FILTERS.find((each) => each.id === chosen)?.id ?? "all";
  const needle = useDeferredValue((find ?? "").trim());
  const field = useRef<HTMLInputElement>(null);

  const story = useMemo(() => tellStory(log.events), [log.events]);
  const counts = useMemo(
    () => new Map(STORY_FILTERS.map(({ id }) => [id, story.filter((item) => inFilter(item, id)).length])),
    [story],
  );
  const shown = useMemo(() => {
    const words = needle.toLowerCase();
    return story.filter((item) => inFilter(item, filter) && (!words || storyText(item).toLowerCase().includes(words)));
  }, [story, filter, needle]);

  const showAll = () => {
    setChosen(null);
    setFind(null);
  };

  const commands = useMemo(
    (): Command[] => [
      {
        id: "run.findActivity",
        title: "Search activity",
        group: "Execution",
        icon: Search,
        shortcut: "f",
        run: () => field.current?.focus(),
      },
    ],
    [],
  );
  useCommands(commands);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-2">
        <div className="hx-no-scrollbar -mx-1 min-w-0 overflow-x-auto px-1">
          <Parts className="w-max">
            <Segmented
              label="Show"
              value={filter}
              options={STORY_FILTERS.filter(({ id }) => id === "all" || id === filter || counts.get(id)).map(
                ({ id, label }) => ({ id, label, ...(id === "all" ? {} : { count: counts.get(id) ?? 0 }) }),
              )}
              onChange={(id) => setChosen(id === "all" ? null : id)}
            />
          </Parts>
        </div>
        <label className="ml-auto flex h-7 min-w-36 flex-1 items-center @2xl/run:max-w-64 gap-1.5 rounded-md bg-raised px-2 shadow-control focus-within:shadow-[0_0_0_1.5px_var(--hx-agent)]">
          <Search className="size-3.5 shrink-0 text-faint" aria-hidden />
          <input
            ref={field}
            type="text"
            aria-label="Search the activity"
            placeholder="Find in activity"
            value={find ?? ""}
            onChange={(event) => setFind(event.target.value || null)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setFind(null);
              event.currentTarget.blur();
            }}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
          {find && (
            <button
              type="button"
              aria-label="Clear the search"
              onClick={() => setFind(null)}
              className="text-subtle hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </label>
        <Connection log={log} run={run} />
      </div>
      {log.error && (
        <LoadError
          what={log.events.length > 0 ? "the newest activity" : "the activity"}
          error={log.error}
          retry={log.reload}
        />
      )}
      {shown.length > 0 ? (
        <Story
          key={`${run.id}:${filter}:${needle}`}
          items={shown}
          needle={needle}
          active={isActiveExecution(run.state) && run.state !== "paused"}
          openFile={openFile}
        />
      ) : log.loaded ? (
        <Nothing run={run} narrowed={story.length > 0} clear={showAll} />
      ) : (
        !log.error && <Skeleton lines={9} className="p-5" />
      )}
    </div>
  );
}

function Connection({ log, run }: { log: RunLogState; run: Execution }) {
  if (log.connection === "off") {
    if (log.loaded || log.events.length === 0) return null;
    return <span className="text-xs text-subtle">Loading more</span>;
  }
  const live = log.connection === "live";
  return (
    <span
      role="status"
      data-tip={
        live ? `New activity of run ${run.number} appears by itself` : "The connection was lost. HELIX is trying again"
      }
      className={cn("flex items-center gap-1.5 text-xs", live ? "text-agent" : "text-warn")}
    >
      <span className={cn("size-1.5 rounded-full bg-current", live && "hx-live")} aria-hidden />
      {live ? "Live" : "Connecting"}
    </span>
  );
}

function Nothing({ run, narrowed, clear }: { run: Execution; narrowed: boolean; clear: () => void }) {
  if (narrowed)
    return (
      <EmptyState title="Nothing here matches" action={<Button onClick={clear}>Show everything</Button>}>
        Try another word, or look at all of the activity.
      </EmptyState>
    );
  return (
    <EmptyState title={run.state === "queued" ? "This run has not started" : "Nothing was recorded"}>
      {run.state === "queued"
        ? `${run.currentActivity ?? "It waits for a runner"}. What the agent does appears here as it happens.`
        : "The run ended before a runner reported anything."}
    </EmptyState>
  );
}

/* ── The list ── */

const NEAR_END = 40;
/** How long after a wheel, key or touch a movement counts as the person's. */
const INTENT_MS = 400;

function Story({
  items,
  needle,
  active,
  openFile,
}: {
  items: readonly StoryItem[];
  needle: string;
  active: boolean;
  openFile: (path: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // A run in progress is read from its end, a finished one from its start.
  const [following, setFollowing] = useState(active);
  const [seen, setSeen] = useState(items.length);
  const touched = useRef({ at: 0, held: false, top: 0 });
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (key: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => ESTIMATE[items[index]?.kind ?? "state"],
    getItemKey: (index) => items[index]?.key ?? index,
    overscan: 8,
    paddingStart: 12,
    paddingEnd: 32,
  });
  const height = virtualizer.getTotalSize();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again whenever the content grows
  useLayoutEffect(() => {
    if (following && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [following, height, items.length]);
  useEffect(() => {
    if (following) setSeen(items.length);
  }, [following, items.length]);
  useEffect(() => {
    const release = () => {
      touched.current.held = false;
    };
    window.addEventListener("pointerup", release);
    return () => window.removeEventListener("pointerup", release);
  }, []);

  const touch = () => {
    touched.current.at = performance.now();
  };
  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const { at, held, top } = touched.current;
    const byPerson = held || performance.now() - at < INTENT_MS;
    const left = element.scrollHeight - element.scrollTop - element.clientHeight;
    // Entries above the view can turn out shorter than expected and move it. Only a person stops the following.
    if (byPerson && element.scrollTop < top - 1) setFollowing(false);
    else if (byPerson && active && left < NEAR_END) setFollowing(true);
    touched.current.top = element.scrollTop;
  };
  const fresh = Math.max(0, items.length - seen);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        role="log"
        aria-label="Activity of the run"
        aria-live="off"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area has to be reachable with the keyboard
        tabIndex={0}
        onScroll={onScroll}
        onWheel={touch}
        onTouchMove={touch}
        onKeyDown={touch}
        onPointerDown={() => {
          touched.current.held = true;
        }}
        className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain -outline-offset-2 [overflow-anchor:none]"
      >
        <ol className="relative" style={{ height }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const item = items[virtual.index];
            return (
              item && (
                <li
                  key={virtual.key}
                  data-index={virtual.index}
                  ref={virtualizer.measureElement}
                  className="absolute inset-x-0 top-0 px-5"
                  style={{ transform: `translateY(${virtual.start}px)` }}
                >
                  <Entry
                    item={item}
                    needle={needle}
                    active={active}
                    open={open.has(item.key)}
                    onToggle={toggle}
                    openFile={openFile}
                  />
                </li>
              )
            );
          })}
        </ol>
      </div>
      {active && !following && (
        <Button className="absolute bottom-4 left-1/2 -translate-x-1/2 shadow-layer" onClick={() => setFollowing(true)}>
          <ArrowDown /> {fresh > 0 ? `${plural(fresh, "new entry", "new entries")}` : "Follow the end"}
        </Button>
      )}
    </div>
  );
}
const ESTIMATE: Record<StoryItem["kind"], number> = {
  message: 64,
  command: 72,
  steps: 28,
  edits: 28,
  check: 72,
  output: 72,
  state: 28,
  error: 48,
  usage: 28,
  review: 48,
};

/* ── One entry ── */

interface EntryProps {
  item: StoryItem;
  needle: string;
  active: boolean;
  open: boolean;
  onToggle: (key: number) => void;
  openFile: (path: string) => void;
}
function Entry({ item, needle, active, open, onToggle, openFile }: EntryProps) {
  const toggle = () => onToggle(item.key);
  switch (item.kind) {
    case "message":
      return (
        <Line at={item.at} mark={<MessageSquareText className="text-agent" aria-label="The agent says" />} roomy>
          <Markdown source={item.text} className="max-w-[72ch]" />
        </Line>
      );
    case "command":
    case "check": {
      const lost = item.state === "running" && !active;
      const isCheck = item.kind === "check";
      return (
        <Line
          at={item.at}
          roomy
          mark={
            isCheck ? (
              <ShieldCheck className="text-muted" aria-label="HELIX ran" />
            ) : (
              <SquareTerminal className="text-subtle" aria-label="The agent ran" />
            )
          }
          aside={<Result state={item.state} lost={lost} exitCode={item.exitCode} durationMs={item.durationMs} />}
        >
          <p className="min-w-0 leading-5">
            {isCheck && <span className="mr-2 font-medium">{item.name}</span>}
            <code className="font-mono text-xs [overflow-wrap:anywhere]">
              <Marked text={item.command} needle={needle} />
            </code>
          </p>
          <Output
            text={item.output}
            needle={needle}
            open={open}
            onToggle={toggle}
            lines={item.state === "failed" ? 12 : 4}
          />
        </Line>
      );
    }
    case "steps": {
      const failed = item.steps.filter((step) => step.failed !== null);
      const long = item.steps.length > 1 || failed.length > 0;
      return (
        <Line at={item.at} mark={<Search className="text-faint" aria-label="The agent looked at" />}>
          {long ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="group/steps flex w-full min-w-0 items-center gap-1.5 text-left text-muted hover:text-ink"
            >
              <span className="truncate font-mono text-xs">
                <Marked text={item.steps.map((step) => step.label).join(", ")} needle={needle} />
              </span>
              {failed.length > 0 && <span className="shrink-0 text-xs text-warn">{failed.length} did not work</span>}
              <ChevronRight className={cn("size-3 shrink-0 text-faint transition-transform", open && "rotate-90")} />
            </button>
          ) : (
            <span className="block truncate font-mono text-xs text-muted" title={item.steps[0]?.label}>
              <Marked text={item.steps[0]?.label ?? ""} needle={needle} />
            </span>
          )}
          {long && open && (
            <ul className="mt-1 mb-2 flex flex-col gap-1 font-mono text-xs text-muted">
              {item.steps.map((step, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  {step.label}
                  {step.failed !== null && <span className="block whitespace-pre-wrap text-warn">{step.failed}</span>}
                </li>
              ))}
            </ul>
          )}
        </Line>
      );
    }
    case "edits":
      return (
        <Line at={item.at} mark={<FilePen className="text-ink" aria-label="The agent edited" />}>
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 leading-5">
            {item.paths.map((path) => (
              <button
                key={path}
                type="button"
                data-tip="Show this file in the changes"
                onClick={() => openFile(path)}
                className="min-w-0 text-left font-mono text-xs underline-offset-3 [overflow-wrap:anywhere] hover:underline"
              >
                <Marked text={path} needle={needle} />
              </button>
            ))}
          </span>
        </Line>
      );
    case "output":
      return (
        <Line at={item.at} roomy mark={<SquareTerminal className="text-faint" aria-label="Printed" />}>
          <Output text={item.text} needle={needle} open={open} onToggle={toggle} lines={6} level={item.level} />
        </Line>
      );
    case "review":
      return (
        <Line at={item.at} roomy mark={<UserRoundCheck className={LEVEL_TONE[item.level]} aria-label="Review" />}>
          <p className="font-medium">{item.title}</p>
          {item.detail && <Markdown source={item.detail} className="mt-1 max-w-[72ch]" />}
        </Line>
      );
    default:
      return (
        <Line
          at={item.at}
          mark={
            item.kind === "usage" ? (
              <Gauge className="text-faint" aria-hidden />
            ) : item.level === "error" || item.level === "warn" ? (
              <CircleAlert className={LEVEL_TONE[item.level]} aria-hidden />
            ) : (
              <span
                className={cn(
                  "size-1.5 rounded-full bg-current",
                  item.level === "success" ? "text-good" : "text-faint",
                )}
                aria-hidden
              />
            )
          }
        >
          <span
            className={cn(
              "[overflow-wrap:anywhere]",
              item.level === "error" ? "font-medium text-bad" : item.level === "warn" ? "text-warn" : "text-muted",
            )}
          >
            <Marked text={item.title} needle={needle} />
          </span>
          {item.detail && item.level !== "error" && (
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="ml-2 inline-flex items-center gap-0.5 text-xs text-subtle hover:text-ink"
            >
              Details <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
            </button>
          )}
          {item.detail && (open || item.level === "error") && (
            <p className="mt-1 mb-2 max-w-[90ch] whitespace-pre-wrap text-xs text-muted [overflow-wrap:anywhere]">
              {item.detail}
            </p>
          )}
        </Line>
      );
  }
}
const LEVEL_TONE = { info: "text-subtle", success: "text-good", warn: "text-warn", error: "text-bad" } as const;

/** Time, mark, content, result: every entry has the same columns, so the eye can run down any of them. */
function Line({
  at,
  mark,
  aside,
  roomy,
  children,
}: {
  at: string;
  mark: ReactNode;
  aside?: ReactNode;
  roomy?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex items-start gap-2.5 text-sm", roomy ? "py-2" : "py-1")}>
      <span className="grid h-5 w-3.5 shrink-0 place-items-center [&_svg]:size-3.5">{mark}</span>
      <div className="min-w-0 flex-1">{children}</div>
      {aside}
      <time
        dateTime={at}
        title={dateTime(at)}
        className="hidden w-16 shrink-0 text-right text-2xs leading-5 tabular-nums text-subtle @xl/run:block"
      >
        {timeOfDay(at)}
      </time>
    </div>
  );
}

export function Result({
  state,
  lost,
  exitCode,
  durationMs,
}: {
  state: Progress;
  lost: boolean;
  exitCode: number | null;
  durationMs: number | null;
}) {
  const word = lost
    ? "Did not finish"
    : state === "running"
      ? "Running"
      : exitCode === null
        ? null
        : `Exit ${exitCode}`;
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs leading-5 tabular-nums text-subtle">
      {word && (
        <span
          className={cn(
            lost ? "text-warn" : state === "running" ? "text-agent" : state === "failed" ? "text-bad" : "text-good",
          )}
        >
          {word}
        </span>
      )}
      {!word && state === "failed" && <span className="text-bad">Failed</span>}
      {durationMs !== null && <span>{duration(durationMs)}</span>}
    </span>
  );
}

/** Marks what was searched for. */
function Marked({ text, needle }: { text: string; needle: string }) {
  if (!needle) return text;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  const wanted = needle.toLowerCase();
  let from = 0;
  for (let at = lower.indexOf(wanted); at >= 0 && parts.length < 400; at = lower.indexOf(wanted, from)) {
    parts.push(
      text.slice(from, at),
      <mark key={at} className="rounded-[2px] bg-warn/25 text-inherit">
        {text.slice(at, at + wanted.length)}
      </mark>,
    );
    from = at + wanted.length;
  }
  return [...parts, text.slice(from)];
}

/** What a command printed: its end at first, all of it on request. */
export function Output({
  text,
  needle = "",
  open,
  onToggle,
  lines,
  level = "info",
}: {
  text: string;
  needle?: string;
  open: boolean;
  onToggle: () => void;
  lines: number;
  level?: StoryItemLevel;
}) {
  if (!text) return null;
  const excerpt = outputExcerpt(text, lines, needle);
  return (
    <div className="group/output relative mt-1.5 overflow-hidden rounded-md bg-sunken shadow-[inset_0_0_0_1px_var(--hx-line)]">
      {excerpt.hidden > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-6 w-full items-center gap-1 border-b border-line px-2.5 text-left text-2xs text-subtle hover:text-ink"
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden />
          {open ? "Show less" : `${plural(excerpt.hidden, "more line")}`}
        </button>
      )}
      <pre
        className={cn(
          "hx-scroll overflow-auto px-2.5 py-1.5 font-mono text-2xs leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere]",
          level === "error" ? "text-bad" : level === "warn" ? "text-warn" : "text-muted",
          open && "max-h-[60vh]",
        )}
      >
        <Marked text={open ? text : excerpt.text} needle={needle} />
      </pre>
      <CopyButton
        text={text}
        label="Copy the output"
        className="absolute right-0.5 bottom-0.5 size-6 bg-sunken opacity-0 group-hover/output:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      />
    </div>
  );
}
type StoryItemLevel = "info" | "success" | "warn" | "error";
