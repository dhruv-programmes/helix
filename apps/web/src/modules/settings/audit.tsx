import type { AuditEntry, ObjectRef } from "@helix/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button, EmptyState, IconButton, Input, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { useRow, useTable } from "@/data/hooks.ts";
import { collectionOf } from "@/data/objects.ts";
import { useSession } from "@/data/sync.ts";
import { api } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { dateTime, plural, timeOfDay } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import {
  AUDIT_TOPICS,
  type AuditFilter,
  type AuditTopic,
  auditDetails,
  auditTarget,
  describeAudit,
  matchesAudit,
} from "./audit-text.ts";
import { Group, selectClass } from "./parts.tsx";

const PAGE = 100;
/** The server cannot filter, so a filter reads older pages by itself until it has a screenful, up to this many. */
const PAGES_AT_ONCE = 10;
const ENOUGH = 20;

const isTopic = (value: string | null): value is AuditTopic => value !== null && value in AUDIT_TOPICS;

export function AuditLog() {
  const who = useQueryParam("who");
  const what = useQueryParam("what");
  const query = useQueryParam("q") ?? "";
  const text = useDeferredValue(query);
  const topic = isTopic(what) ? what : null;
  const days = useSession((session) => session.workspace?.settings.retention.auditDays);
  const { data, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ["audit.list"],
    queryFn: ({ pageParam, signal }) =>
      api("audit.list", { query: { limit: PAGE, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 5_000,
  });
  const pages = data?.pages;
  const loaded = useMemo(() => pages?.flatMap((page) => page.items) ?? [], [pages]);
  const isFiltered = who !== null || topic !== null || text.trim() !== "";
  const shown = useMemo(() => {
    const filter: AuditFilter = { who, topic, query: text };
    return loaded.filter((entry) => matchesAudit(entry, filter));
  }, [loaded, who, topic, text]);
  const pageCount = pages?.length ?? 0;
  const isSearching = isFiltered && hasNextPage && shown.length < ENOUGH && pageCount < PAGES_AT_ONCE && !error;
  useEffect(() => {
    if (isSearching && !isFetchingNextPage) void fetchNextPage();
  }, [isSearching, isFetchingNextPage, fetchNextPage]);

  const oldest = loaded.at(-1);
  return (
    <Group
      id="log"
      title="What people and HELIX did here"
      note={days ? `Kept for ${plural(days, "day")}. Entries cannot be edited.` : undefined}
    >
      <div className="flex flex-wrap items-center gap-2 border-t border-line py-2.5">
        <Input
          aria-label="Search the audit log"
          placeholder="Search"
          value={query}
          onChange={(event) => setQuery({ q: event.target.value || null })}
          className="flex-1 basis-40"
        />
        <PersonFilter value={who} entries={loaded} />
        <select
          aria-label="Topic"
          value={topic ?? ""}
          onChange={(event) => setQuery({ what: event.target.value || null })}
          className={cn(selectClass, "flex-1 basis-40 @xl/settings:flex-none @xl/settings:basis-auto")}
        >
          <option value="">Everything</option>
          {(Object.entries(AUDIT_TOPICS) as [AuditTopic, string][]).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        {isFiltered && (
          <Button variant="ghost" onClick={() => setQuery({ q: null, who: null, what: null })}>
            Clear
          </Button>
        )}
      </div>
      {error && !data ? (
        <LoadError error={error} retry={() => void refetch()} what="the audit log" />
      ) : !data ? (
        <Skeleton lines={8} className="border-t border-line py-4" />
      ) : (
        <>
          <Days entries={shown} />
          {shown.length === 0 && !isSearching && (
            <EmptyState title="Nothing matches" className="py-10">
              {hasNextPage ? "Look further back, or change the filter." : "Change the filter to see more."}
            </EmptyState>
          )}
          <div className="flex min-h-12 flex-wrap items-center gap-3 border-t border-line py-2 text-xs text-subtle">
            {hasNextPage && !isSearching && (
              <Button disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                {isFetchingNextPage ? "Loading" : isFiltered ? "Look further back" : "Load older entries"}
              </Button>
            )}
            <span role="status" className="tabular-nums">
              {isSearching
                ? "Looking through older entries"
                : isFiltered
                  ? `${plural(shown.length, "match", "matches")} in ${plural(loaded.length, "entry", "entries")}${
                      oldest && hasNextPage ? `, back to ${dateTime(oldest.createdAt)}` : ", which is all of them"
                    }`
                  : `${plural(loaded.length, "entry", "entries")}${hasNextPage ? "" : ", which is all of them"}`}
            </span>
          </div>
          {error && <LoadError error={error} retry={() => void fetchNextPage()} what="older entries" />}
        </>
      )}
    </Group>
  );
}

function PersonFilter({ value, entries }: { value: string | null; entries: readonly AuditEntry[] }) {
  const users = useTable("users");
  const options = useMemo(() => {
    const names = new Map(users.map((user) => [user.id, user.name]));
    // Tokens and people who left acted too.
    for (const { actor } of entries) if (actor.id && !names.has(actor.id)) names.set(actor.id, actor.name);
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [users, entries]);
  return (
    <select
      aria-label="Person"
      value={value ?? ""}
      onChange={(event) => setQuery({ who: event.target.value || null })}
      className={cn(
        selectClass,
        "flex-1 basis-32 @xl/settings:max-w-44 @xl/settings:flex-none @xl/settings:basis-auto",
      )}
    >
      <option value="">Everyone</option>
      {options.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}

const dayName = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
function Days({ entries }: { entries: readonly AuditEntry[] }) {
  const now = useNow();
  const days = useMemo(() => {
    const groups = new Map<string, AuditEntry[]>();
    for (const entry of entries) {
      const day = new Date(entry.createdAt).toDateString();
      const group = groups.get(day);
      if (group) group.push(entry);
      else groups.set(day, [entry]);
    }
    return [...groups];
  }, [entries]);
  const today = new Date(now).toDateString();
  const yesterday = new Date(now - 24 * 3600_000).toDateString();
  return days.map(([day, items]) => (
    <section key={day} aria-label={dayName.format(new Date(day))}>
      <h4 className="border-t border-line bg-canvas px-2 py-1.5 text-xs font-medium text-muted">
        {day === today ? "Today" : day === yesterday ? "Yesterday" : dayName.format(new Date(day))}
      </h4>
      <ul>
        {items.map((entry) => (
          <Entry key={entry.id} entry={entry} />
        ))}
      </ul>
    </section>
  ));
}

function Entry({ entry }: { entry: AuditEntry }) {
  const [open, setOpen] = useState(false);
  const { before, object, after } = describeAudit(entry);
  const details = auditDetails(entry.data);
  return (
    <li className="border-t border-line px-2 [contain-intrinsic-size:auto_36px] [content-visibility:auto]">
      <div className="flex min-h-9 items-start gap-x-3 py-1.5">
        <time
          dateTime={entry.createdAt}
          data-tip={dateTime(entry.createdAt)}
          className="w-16 shrink-0 text-xs leading-[18px] tabular-nums text-subtle"
        >
          {timeOfDay(entry.createdAt)}
        </time>
        <p className="min-w-0 flex-1 text-muted">
          <ActorName actor={entry.actor} className="text-ink" /> {before}
          {object && (
            <>
              {" "}
              <Thing target={auditTarget(entry)}>{object}</Thing>
            </>
          )}
          {after && ` ${after}`}
        </p>
        {entry.ip && (
          <span className="hidden shrink-0 font-mono text-xs leading-[18px] text-subtle @xl/settings:block">
            <span className="sr-only">From </span>
            {entry.ip}
          </span>
        )}
        <IconButton
          label={open ? "Hide details" : "Show details"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-my-1 size-7 [&_svg]:size-3.5"
        >
          <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
        </IconButton>
      </div>
      {open && (
        <dl className="mb-2.5 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 text-xs @md/settings:ml-[76px] @md/settings:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
          <Detail name="When">{dateTime(entry.createdAt)}</Detail>
          <Detail name="From">{entry.ip ?? "HELIX itself, or not recorded"}</Detail>
          <Detail name="Action">
            <span className="font-mono">{entry.action}</span>
          </Detail>
          {entry.targetId && (
            <Detail name="On">
              <span className="font-mono">{entry.targetId}</span>
            </Detail>
          )}
          {details.map(([name, value]) => (
            <Detail key={name} name={name}>
              {value.length > 500 ? `${value.slice(0, 500)} (shortened)` : value}
            </Detail>
          ))}
        </dl>
      )}
    </li>
  );
}
const Detail = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-subtle first-letter:uppercase">{name}</dt>
    <dd className="min-w-0 break-words text-muted max-[600px]:mb-1">{children}</dd>
  </>
);

/** A link while the object exists, and what it was called when it does not. */
function Thing({ target, children }: { target: ObjectRef | null; children: string }) {
  const collection = target ? collectionOf(target.type) : null;
  const row = useRow(collection ?? "issues", collection ? target?.id : null);
  return target && row ? (
    <ObjectLink target={target} mark={false} className="align-baseline font-medium text-ink" />
  ) : (
    <span className="font-medium text-ink">{children}</span>
  );
}
