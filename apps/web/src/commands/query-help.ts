import type { ObjectRef, ObjectType } from "@helix/contracts";
import { FILTER_FIELDS, type FilterType, parseQuery, stringifyQuery, understand } from "@helix/search";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { compileFilter, filterContext } from "@/search/filters.ts";

export interface QueryRow {
  title: string;
  detail?: string;
  href: string;
}
export interface QueryHelp {
  /** What is left to search for once the filters are taken out. */
  text: string;
  matches: (ref: ObjectRef) => boolean;
  rows: QueryRow[];
  /** What the filters let through, the last changed first. Null when there are words to find objects by. */
  latest: ObjectRef[] | null;
}

type Listed = { id: string; updatedAt: string };
type Collection = "issues" | "feedback" | "executions" | "pullRequests" | "customers";
const LISTS: Record<FilterType, { path: string; one: string; many: string; collection: Collection }> = {
  issue: { path: "/issues", one: "issue", many: "issues", collection: "issues" },
  feedback: { path: "/feedback", one: "report", many: "reports", collection: "feedback" },
  execution: { path: "/executions", one: "run", many: "runs", collection: "executions" },
  pull_request: { path: "/development", one: "pull request", many: "pull requests", collection: "pullRequests" },
  customer: { path: "/customers", one: "customer", many: "customers", collection: "customers" },
};
/** As many as one look at the bar can take in. The row above opens all of them as a list. */
const LATEST = 24;

/**
 * Filters typed into the command bar ("priority:urgent login") and plain requests ("my urgent bugs"). Both end in a
 * list you can open, and the filter it used is always shown, so nobody has to guess what was understood.
 */
export function queryHelp(query: string, types: readonly ObjectType[] | null): QueryHelp | null {
  const parsed = parseQuery(query);
  if (parsed.filters.length > 0) {
    const type = pickType(
      parsed.filters.map((filter) => filter.field),
      types,
    );
    if (!type) return null;
    const matches = compileFilter(type, stringifyQuery({ ...parsed, text: "" }));
    const { collection } = LISTS[type];
    const found = matching(type, query);
    return {
      text: parsed.text,
      matches: (ref) => {
        const item = ref.type === type ? store.get(collection, ref.id) : undefined;
        return item !== undefined && matches(item as never);
      },
      rows: [row(type, query, found.length)],
      latest: parsed.text ? null : latest(found).map(({ id }) => ({ type, id })),
    };
  }
  if (!query.includes(" ") || types) return null;
  const meant = understand(query, filterContext());
  if (!meant) return null;
  const type =
    ("type" in meant ? (meant.type as FilterType) : null) ??
    pickType(
      parseQuery(meant.query).filters.map((filter) => filter.field),
      null,
    );
  if (!type) return null;
  // The words still find objects by name: this only adds a way to the list.
  return {
    text: query,
    matches: () => true,
    rows: [{ ...row(type, meant.query, matching(type, meant.query).length), detail: meant.explanation }],
    latest: null,
  };
}

function matching(type: FilterType, query: string): Listed[] {
  const matches = compileFilter(type, query) as (row: never) => boolean;
  return (store.all(LISTS[type].collection) as readonly Listed[]).filter((item) => matches(item as never));
}
/** Runs on every key press, so it looks at each once and does not sort them all. */
function latest(items: readonly Listed[]): Listed[] {
  const top: Listed[] = [];
  for (const item of items) {
    if (top.length === LATEST && item.updatedAt <= (top[LATEST - 1] as Listed).updatedAt) continue;
    const at = top.findIndex((other) => other.updatedAt < item.updatedAt);
    top.splice(at < 0 ? top.length : at, 0, item);
    top.length = Math.min(top.length, LATEST);
  }
  return top;
}
function row(type: FilterType, query: string, count: number): QueryRow {
  const list = LISTS[type];
  return {
    title: `Show ${plural(count, list.one, list.many)}`,
    detail: query,
    href: `${list.path}?q=${encodeURIComponent(query)}`,
  };
}
function pickType(fields: string[], types: readonly ObjectType[] | null): FilterType | null {
  const candidates = (Object.keys(LISTS) as FilterType[]).filter((type) => !types || types.includes(type));
  return (
    candidates.find((type) => fields.every((field) => FILTER_FIELDS[type].some((each) => each.name === field))) ?? null
  );
}
