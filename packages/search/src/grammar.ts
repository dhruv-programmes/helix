import { canonicalField, FILTER_FIELDS, FILTER_TYPES, foldValue } from "./fields.ts";

/*
 *   query   = ( filter | text )*          separated by white space
 *   filter  = [ "-" ] field ":" [ ">" | ">=" | "<" | "<=" ] value ( "," value )*
 *   value   = word | '"' anything '"'     \" and \\ inside quotes stand for " and \
 *
 * Commas mean "or", separate filters mean "and". Anything that is not a known field is text to search for, so there
 * are no errors, only filters that are not finished yet.
 */

export type FilterOp = "eq" | "gt" | "gte" | "lt" | "lte";
export interface QueryFilter {
  /** Lower case, with aliases resolved: "tag" becomes "label". */
  field: string;
  values: string[];
  negated: boolean;
  op: FilterOp;
}
export interface QueryToken {
  kind: "text" | "field" | "value" | "operator";
  start: number;
  end: number;
}
export interface ParsedQuery {
  text: string;
  filters: QueryFilter[];
  /** In order and without gaps other than white space, for colouring an input. */
  tokens: QueryToken[];
}

const OPERATORS: Record<string, FilterOp> = { "": "eq", "=": "eq", ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" };
const SYMBOL: Record<FilterOp, string> = { eq: "", gt: ">", gte: ">=", lt: "<", lte: "<=" };
const FIELD = /(-?)([a-z][a-z_]*):/iy;
const COMPARISON = /[<>]=?|=|/y;
const SPACE = /\s/;

export interface Segment {
  start: number;
  end: number;
  filter: QueryFilter | null;
  text: string;
  /** A quote was opened and not closed, so nothing can simply be written after it. */
  unfinished: boolean;
}

/** Splits a query into filters and words, keeping their positions. Never throws, whatever the input. */
export function scan(input: string): { segments: Segment[]; tokens: QueryToken[] } {
  const segments: Segment[] = [];
  const tokens: QueryToken[] = [];
  let at = 0;
  const token = (kind: QueryToken["kind"], start: number, end: number) => {
    if (end > start) tokens.push({ kind, start, end });
  };
  const quoted = (): { value: string; closed: boolean } => {
    let value = "";
    at++;
    while (at < input.length) {
      const character = input[at++]!;
      if (character === '"') return { value, closed: true };
      const next = input[at];
      if (character === "\\" && (next === '"' || next === "\\")) {
        value += next;
        at++;
      } else value += character;
    }
    return { value, closed: false };
  };
  const bare = (stopAtComma: boolean): string => {
    const start = at;
    while (at < input.length && !SPACE.test(input[at]!) && !(stopAtComma && input[at] === ",")) at++;
    return input.slice(start, at);
  };

  while (at < input.length) {
    if (SPACE.test(input[at]!)) {
      at++;
      continue;
    }
    const start = at;
    FIELD.lastIndex = at;
    const match = FIELD.exec(input);
    const field = match && canonicalField(match[2]!);
    let unfinished = false;
    if (!match || !field) {
      let text: string;
      if (input[at] === '"') {
        const { value, closed } = quoted();
        text = value;
        unfinished = !closed;
      } else text = bare(false);
      token("text", start, at);
      segments.push({ start, end: at, filter: null, text, unfinished });
      continue;
    }

    const name = start + match[1]!.length;
    token("operator", start, name);
    token("field", name, name + match[2]!.length);
    at += match[0].length;
    token("operator", at - 1, at);
    COMPARISON.lastIndex = at;
    const symbol = COMPARISON.exec(input)?.[0] ?? "";
    token("operator", at, at + symbol.length);
    at += symbol.length;
    const values: string[] = [];
    while (at < input.length && !SPACE.test(input[at]!)) {
      const from = at;
      if (input[at] === ",") {
        at++;
        token("operator", from, at);
        continue;
      }
      let value: string;
      if (input[at] === '"') {
        const result = quoted();
        value = result.value;
        unfinished = !result.closed;
      } else value = bare(true);
      token("value", from, at);
      if (value.trim() !== "") values.push(value);
      if (input[at] !== ",") break;
    }
    const filter = { field, values, negated: match[1] === "-", op: OPERATORS[symbol]! };
    segments.push({ start, end: at, filter, text: "", unfinished });
  }
  return { segments, tokens };
}

/** Reads a query. Filters without a value yet, such as "status:", are left out until they have one. */
export function parseQuery(input: string): ParsedQuery {
  const { segments, tokens } = scan(input);
  const filters: QueryFilter[] = [];
  const words: string[] = [];
  for (const { filter, text } of segments) {
    if (!filter) words.push(text);
    else if (filter.values.length > 0) filters.push(filter);
  }
  return { text: words.join(" ").replace(/\s+/g, " ").trim(), filters, tokens };
}

const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

/** Writes a value so that it is read back unchanged. */
export const formatValue = (value: string) => (/[\s,"]|^[<>=]/.test(value) ? quote(value) : value);

function formatFilter({ field, values, negated, op }: QueryFilter): string {
  const written = values.filter((value) => value.trim() !== "").map(formatValue);
  return written.length > 0 ? `${negated ? "-" : ""}${field}:${SYMBOL[op]}${written.join(",")}` : "";
}

function formatText(text: string): string {
  const words = text.split(/\s+/).filter((word) => word !== "");
  // A word that would be read as a filter is quoted, so that text stays text.
  const needsQuotes = (word: string) => word.startsWith('"') || scan(word).segments[0]?.filter != null;
  return words.map((word) => (needsQuotes(word) ? quote(word) : word)).join(" ");
}

const join = (parts: string[]) => parts.filter((part) => part !== "").join(" ");

/** The opposite of parseQuery: filters first, then the text. */
export function stringifyQuery(query: { text: string; filters: readonly QueryFilter[] }): string {
  return join([...query.filters.map(formatFilter), formatText(query.text)]);
}

/** Rebuilds a query piece by piece, leaving everything that is not changed exactly as it was typed. */
function rewrite(query: string, change: (filter: QueryFilter) => QueryFilter | null, added?: QueryFilter): string {
  const parts = scan(query).segments.map((segment) => {
    const { filter, text, unfinished } = segment;
    const next = filter && change(filter);
    if (filter && next !== filter) return next ? formatFilter(next) : "";
    if (!unfinished) return query.slice(segment.start, segment.end);
    return filter ? formatFilter(filter) : quote(text);
  });
  return join(added ? [...parts, formatFilter(added)] : parts);
}

const flags = new Set(
  FILTER_TYPES.flatMap((type) => FILTER_FIELDS[type].filter(({ kind }) => kind === "flag").map(({ name }) => name)),
);
const sameValue = (a: string, b: string) => foldValue(a) === foldValue(b);

/** Makes `field` match exactly these values, replacing what was there. No values removes it. */
export function setFilter(
  query: string,
  field: string,
  values: string | readonly string[],
  { op = "eq", negated = false }: { op?: FilterOp; negated?: boolean } = {},
): string {
  const name = canonicalField(field) ?? field;
  let next: QueryFilter | null = { field: name, values: [values].flat() as string[], op, negated };
  const changed = rewrite(query, (filter) => {
    if (filter.field !== name || filter.negated !== negated) return filter;
    const replacement = next;
    next = null;
    return replacement;
  });
  return next ? join([changed, formatFilter(next)]) : changed;
}

/** Removes a field, or only one of its values. */
export function removeFilter(query: string, field: string, value?: string): string {
  const name = canonicalField(field) ?? field;
  return rewrite(query, (filter) => {
    if (filter.field !== name) return filter;
    if (value === undefined) return null;
    const values = filter.values.filter((each) => !sameValue(each, value));
    return values.length === filter.values.length ? filter : { ...filter, values };
  });
}

/**
 * Adds a value, or removes it when it is already there. Values of one field are alternatives, except for the
 * yes-or-no fields: `is:open` and `is:mine` become two filters, because both should hold.
 */
export function toggleFilterValue(query: string, field: string, value: string, negated = false): string {
  const name = canonicalField(field) ?? field;
  const applies = (filter: QueryFilter) => filter.field === name && filter.negated === negated && filter.op === "eq";
  const present = scan(query).segments.some(
    ({ filter }) => filter && applies(filter) && filter.values.some((each) => sameValue(each, value)),
  );
  let pending = !present;
  const changed = rewrite(query, (filter) => {
    if (!applies(filter)) return filter;
    if (present) {
      const values = filter.values.filter((each) => !sameValue(each, value));
      return values.length === filter.values.length ? filter : { ...filter, values };
    }
    if (!pending || (flags.has(name) && filter.values.length > 0)) return filter;
    pending = false;
    return { ...filter, values: [...filter.values, value] };
  });
  return pending ? join([changed, formatFilter({ field: name, values: [value], negated, op: "eq" })]) : changed;
}
