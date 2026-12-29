import {
  FILTER_FIELDS,
  type FilterField,
  type FilterType,
  type FilterValue,
  findField,
  type ValueKind,
} from "./fields.ts";
import { formatValue, type Segment, scan } from "./grammar.ts";
import { BAND, fuzzyScore } from "./rank.ts";

export interface Suggestion {
  kind: "field" | "value";
  /** For people: "Priority", "Urgent", or "Priority: Urgent" when no field was typed yet. */
  label: string;
  /** What it stands for: "priority:", "priority:urgent". */
  detail: string;
  /** Text to put in place of input.slice(start, end). The cursor belongs after it. */
  insert: string;
  start: number;
  end: number;
}
export interface SuggestContext {
  /** Names to offer for fields that refer to something in the workspace: people, projects, labels, plans. */
  options?(kind: ValueKind): readonly FilterValue[];
}

const REFERENCES: readonly ValueKind[] = ["user", "project", "label", "customer", "agent", "plan"];

/** What could be typed at the cursor: fields at the start of a word, values after "field:". */
export function suggestFilters(
  input: string,
  cursor: number,
  type: FilterType,
  context: SuggestContext = {},
): Suggestion[] {
  const { segments, tokens } = scan(input);
  const segment = segments.find(({ start, end }) => start < cursor && cursor <= end);
  if (!segment) return suggestFields("", "", cursor, cursor, type, context);
  if (!segment.filter) {
    const word = input.slice(segment.start, cursor);
    if (word.startsWith('"')) return [];
    const minus = word.startsWith("-") ? "-" : "";
    return suggestFields(word.slice(minus.length), minus, segment.start, segment.end, type, context);
  }

  const inside = tokens.filter(({ start, end }) => start >= segment.start && end <= segment.end);
  const name = inside.find(({ kind }) => kind === "field")!;
  if (cursor <= name.end) {
    const minus = segment.filter.negated ? "-" : "";
    const typed = input.slice(name.start, Math.max(name.start, cursor));
    return suggestFields(typed, minus, segment.start, name.end + 1, type, {}).filter(({ kind }) => kind === "field");
  }
  const field = findField(type, segment.filter.field);
  if (!field) return [];
  const value = inside.find(({ kind, start, end }) => kind === "value" && start <= cursor && cursor <= end);
  const typed = value ? input.slice(value.start, cursor).replace(/^"/, "") : "";
  const [start, end] = value ? [value.start, value.end] : [cursor, cursor];
  return suggestValues(field, typed, segment, start, end, end === input.length, context);
}

function optionsOf(field: FilterField, context: SuggestContext): FilterValue[] {
  const known = REFERENCES.includes(field.kind) ? (context.options?.(field.kind) ?? []) : field.values;
  const me = field.kind === "user" ? [{ value: "me", label: "Me" }] : [];
  const none = field.optional ? [{ value: "none", label: "None" }] : [];
  return [...me, ...known, ...none];
}

/** The options that fit what was typed, best first. */
function rank<T>(options: readonly T[], typed: string, names: (option: T) => readonly string[], atLeast = 0): T[] {
  if (typed.trim() === "") return [...options];
  return options
    .map((option) => ({
      option,
      score: Math.max(-1, ...names(option).map((name) => fuzzyScore(typed, name)?.score ?? -1)),
    }))
    .filter(({ score }) => score >= atLeast)
    .sort((a, b) => b.score - a.score)
    .map(({ option }) => option);
}
const namesOf = ({ value, label, aliases = [] }: FilterValue) => [value, label, ...aliases];

function suggestValues(
  field: FilterField,
  typed: string,
  segment: Segment,
  start: number,
  end: number,
  last: boolean,
  context: SuggestContext,
): Suggestion[] {
  const options = optionsOf(field, context);
  if (field.kind === "date" && /^\d{1,3}$/.test(typed)) {
    const units = [
      ["d", "days"],
      ["w", "weeks"],
      ["m", "months"],
    ];
    options.push(...units.map(([unit, name]) => ({ value: typed + unit, label: `${typed} ${name}` })));
  }
  const chosen = segment.filter!.values.filter((value) => value !== typed);
  return rank(options, typed, namesOf)
    .filter(({ value }) => !chosen.includes(value))
    .map(({ value, label }) => ({
      kind: "value",
      label,
      detail: `${field.name}:${formatValue(value)}`,
      insert: formatValue(value) + (last ? " " : ""),
      start,
      end,
    }));
}

function suggestFields(
  typed: string,
  minus: string,
  start: number,
  end: number,
  type: FilterType,
  context: SuggestContext,
): Suggestion[] {
  const all = FILTER_FIELDS[type];
  const fields = rank(all, typed, ({ name, label, aliases }) => [name, label, ...aliases], BAND.inOrder);
  const suggestions = fields.map(
    ({ name, label }): Suggestion => ({
      kind: "field",
      label,
      detail: `${name}:`,
      insert: `${minus}${name}:`,
      start,
      end,
    }),
  );
  // "urgent" is enough to be offered priority:urgent, without knowing that the field is called priority.
  if (typed.length < 2) return suggestions;
  const seen = new Set<ValueKind>();
  const pairs = all.flatMap((field) => {
    if (REFERENCES.includes(field.kind)) {
      if (seen.has(field.kind)) return [];
      seen.add(field.kind);
    } else if ((field.kind !== "enum" && field.kind !== "flag") || field.name === "has" || field.name === "no")
      return [];
    return optionsOf(field, context).map((option) => ({ field, option }));
  });
  const values = rank(pairs, typed, ({ option }) => namesOf(option), BAND.inOrder).map(
    ({ field, option }): Suggestion => ({
      kind: "value",
      label: `${field.label}: ${option.label}`,
      detail: `${field.name}:${formatValue(option.value)}`,
      insert: `${minus}${field.name}:${formatValue(option.value)} `,
      start,
      end,
    }),
  );
  return [...suggestions, ...values];
}
