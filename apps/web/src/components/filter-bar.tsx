import {
  FILTER_FIELDS,
  type FilterField,
  type FilterType,
  type FilterValue,
  parseQuery,
  type QueryFilter,
  removeFilter,
  setFilter,
  stringifyQuery,
  suggestFilters,
  toggleFilterValue,
  understand,
  type ValueKind,
} from "@helix/search";
import { ListFilter, Sparkles, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from "react";
import { type Command, type CommandOption, type Icon, useCommands } from "@/commands/registry.ts";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { filterContext } from "@/search/filters.ts";
import { DashboardPopover, DashboardPopoverAnchor, DashboardPopoverContent } from "./obsidian/dashboard-shell.tsx";
import { Kbd } from "./ui/basics.tsx";
import {
  ExecutionIcon,
  FeedbackKindIcon,
  IssueTypeIcon,
  PriorityIcon,
  PullRequestIcon,
  SeverityIcon,
  StatusIcon,
} from "./ui/icons.tsx";
import { Picker } from "./ui/picker.tsx";

type Options = Record<"user" | "project" | "label" | "customer" | "agent" | "plan", FilterValue[]>;
/** Names to offer for fields that refer to something in this workspace. */
function useFilterOptions(): Options {
  return useDerived(["users", "projects", "labels", "customers", "agents"], () => ({
    user: store
      .all("users")
      .filter((user) => user.active)
      .map((user) => ({ value: user.name, label: user.name, aliases: [user.email] })),
    project: store
      .all("projects")
      .map((project) => ({ value: project.key, label: project.name, aliases: [project.name] })),
    label: store.all("labels").map((label) => ({ value: label.name, label: label.name })),
    customer: store.all("customers").map((customer) => ({
      value: customer.name,
      label: customer.name,
      aliases: customer.company ? [customer.company] : [],
    })),
    agent: store.all("agents").map((agent) => ({ value: agent.name, label: agent.name })),
    plan: [...new Set(store.all("customers").flatMap((customer) => customer.plan ?? []))]
      .sort()
      .map((plan) => ({ value: plan, label: plan })),
  }));
}
const choicesFor = (field: FilterField, options: Options): FilterValue[] => [
  ...(field.kind === "user" ? [{ value: "me", label: "Me" }] : []),
  ...(field.kind in options ? options[field.kind as keyof Options] : field.values),
  ...(field.optional ? [{ value: "none", label: "None" }] : []),
];
const same = (a: string, b: string) =>
  a.toLowerCase().replace(/[\s_-]+/g, "") === b.toLowerCase().replace(/[\s_-]+/g, "");

/** The mark a value has everywhere else, so a filter looks like what it finds. */
function iconFor(type: FilterType, field: string, value: string): Icon | undefined {
  const known = FILTER_FIELDS[type].find((each) => each.name === field)?.values.some((each) => each.value === value);
  if (!known) return undefined;
  if (type === "issue" && field === "status") return (props) => <StatusIcon status={value as never} {...props} />;
  if (field === "priority") return (props) => <PriorityIcon priority={value as never} {...props} />;
  if (field === "severity") return (props) => <SeverityIcon severity={value as never} {...props} />;
  if (type === "issue" && field === "type") return (props) => <IssueTypeIcon type={value as never} {...props} />;
  if (type === "feedback" && field === "kind") return (props) => <FeedbackKindIcon kind={value as never} {...props} />;
  if ((type === "execution" && field === "state") || field === "execution")
    return (props) => <ExecutionIcon state={value as never} {...props} />;
  if (type === "pull_request" && field === "state")
    return (props) => <PullRequestIcon state={value as never} {...props} />;
  return undefined;
}

const OPERATOR: Record<QueryFilter["op"], string> = {
  eq: "is",
  gt: "more than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
};
const DATE_OPERATOR: Record<QueryFilter["op"], string> = {
  eq: "in",
  gt: "after",
  gte: "since",
  lt: "before",
  lte: "until",
};

/**
 * Narrows a list. The query is one line of text ("status:todo label:checkout timeout"), so it can be typed, shared as a
 * link and saved as a view; here its filters are shown as chips that can be changed with the mouse as well.
 */
export function FilterBar({
  type,
  value,
  onChange,
  noun,
  children,
}: {
  type: FilterType;
  value: string;
  onChange: (query: string) => void;
  /** What the list holds, for the placeholder: "issues". */
  noun: string;
  children?: ReactNode;
}) {
  const { filters, text } = parseQuery(value);
  const options = useFilterOptions();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [draft, setDraft] = useState({ text, for: value });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [cursor, setCursor] = useState(text.length);
  // The query changed from outside: a view was opened, a chip removed, or the page went back.
  if (draft.for !== value) setDraft({ text: sameText(draft.text, text) ? draft.text : text, for: value });

  const suggestions = open
    ? suggestFilters(draft.text, Math.min(cursor, draft.text.length), type, {
        options: (kind: ValueKind) => options[kind as keyof Options] ?? [],
      }).slice(0, 12)
    : [];
  const guess = open && draft.text.trim().includes(" ") ? guessed(draft.text, type) : null;
  const count = suggestions.length + (guess ? 1 : 0);
  // After "status:" the next thing is a value, so the first is ready for Enter. Plain words stay plain words.
  const choosing = /:\S*$/.test(draft.text.slice(0, cursor));
  const index = active < 0 ? (choosing && count > 0 ? 0 : -1) : Math.min(active, count - 1);

  /** Moves finished filters from the text into the query. While typing, only the words are searched for. */
  const apply = (next: string, finished: boolean) => {
    const parsed = parseQuery(next);
    if (!finished || parsed.filters.length === 0) {
      const query = stringifyQuery({ text: parsed.text, filters });
      setDraft({ text: next, for: query });
      if (query !== value) onChange(query);
      return;
    }
    let query = stringifyQuery({ text: parsed.text, filters });
    for (const filter of parsed.filters)
      query =
        filter.op === "eq"
          ? filter.values.reduce(
              (before, each) =>
                isSet(before, filter, each) ? before : toggleFilterValue(before, filter.field, each, filter.negated),
              query,
            )
          : setFilter(query, filter.field, filter.values, { op: filter.op, negated: filter.negated });
    const rest = parsed.text ? `${parsed.text} ` : "";
    setDraft({ text: rest, for: query });
    setCursor(rest.length);
    onChange(query);
  };
  const choose = (at: number) => {
    if (guess && at === suggestions.length) {
      setDraft({ text: "", for: guess.query });
      onChange(guess.query);
      setOpen(false);
      return;
    }
    const suggestion = suggestions[at];
    if (!suggestion) return;
    const next = draft.text.slice(0, suggestion.start) + suggestion.insert + draft.text.slice(suggestion.end);
    setActive(-1);
    setCursor(suggestion.start + suggestion.insert.length);
    apply(next, suggestion.kind === "value");
    input.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (count > 0) setActive(event.key === "ArrowDown" ? (index + 1) % count : (index <= 0 ? count : index) - 1);
    } else if (event.key === "Enter" || (event.key === "Tab" && index >= 0 && open)) {
      event.preventDefault();
      if (open && index >= 0) choose(index);
      else {
        apply(draft.text, true);
        setOpen(false);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (open) setOpen(false);
      else input.current?.blur();
    } else if (event.key === "Backspace" && draft.text === "" && filters.length > 0) {
      event.preventDefault();
      onChange(stringifyQuery({ text: "", filters: filters.slice(0, -1) }));
    }
  };

  const commands = useMemo<Command[]>(
    () => [
      {
        id: "view.filter",
        title: "Filter this list",
        group: "View",
        icon: ListFilter,
        shortcut: "f",
        run: () => {
          input.current?.focus();
          setOpen(true);
        },
      },
    ],
    [],
  );
  useCommands(commands);

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {filters.map((filter, i) => (
        <FilterChip
          key={`${filter.field}-${filter.negated}-${filter.op}-${i}`}
          type={type}
          filter={filter}
          options={options}
          query={value}
          onChange={onChange}
        />
      ))}
      <DashboardPopover open={open && (count > 0 || draft.text !== "")} onOpenChange={setOpen}>
        <DashboardPopoverAnchor asChild>
          <div className="flex h-(--hx-control) min-w-40 flex-1 pointer-coarse:min-w-32 items-center gap-2 rounded-md px-1.5 text-sm">
            <ListFilter aria-hidden="true" className="size-3.5 shrink-0 text-subtle" />
            <input
              ref={input}
              role="combobox"
              aria-label={`Filter ${noun}`}
              aria-expanded={open && count > 0}
              aria-controls={id}
              aria-activedescendant={index >= 0 ? `${id}-${index}` : undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder={filters.length > 0 ? "Add a filter" : `Filter ${noun}`}
              value={draft.text}
              onMouseDown={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKeyDown}
              onSelect={(event) => setCursor(event.currentTarget.selectionStart ?? draft.text.length)}
              onChange={(event) => {
                const next = event.target.value;
                setCursor(event.target.selectionStart ?? next.length);
                setActive(-1);
                setOpen(true);
                apply(next, next.endsWith(" ") && parseQuery(next).filters.length > 0);
              }}
              className="h-full min-w-0 flex-1 bg-transparent outline-none"
            />
            {!draft.text && filters.length === 0 && <Kbd keys="f" className="max-sm:hidden" />}
          </div>
        </DashboardPopoverAnchor>
        <DashboardPopoverContent
          align="start"
          sideOffset={4}
          className="w-72 p-1"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => input.current?.contains(event.target as Node) && event.preventDefault()}
        >
          <div id={id} role="listbox" aria-label="Filters" className="hx-scroll max-h-80 overflow-y-auto">
            {suggestions.map((suggestion, i) => (
              <Suggestion
                key={suggestion.detail}
                id={`${id}-${i}`}
                active={i === index}
                onPoint={() => setActive(i)}
                onChoose={() => choose(i)}
              >
                <span className="min-w-0 flex-1 truncate">{suggestion.label}</span>
                <span className="shrink-0 font-mono text-2xs text-subtle">{suggestion.detail}</span>
              </Suggestion>
            ))}
            {guess && (
              <Suggestion
                id={`${id}-${suggestions.length}`}
                active={index === suggestions.length}
                onPoint={() => setActive(suggestions.length)}
                onChoose={() => choose(suggestions.length)}
              >
                <Sparkles className="size-3.5 shrink-0 text-subtle" />
                <span className="min-w-0 flex-1 truncate">{guess.explanation}</span>
              </Suggestion>
            )}
            {count === 0 && (
              <p className="px-2 py-2 text-xs text-subtle">Searching for these words. Press Enter to close.</p>
            )}
          </div>
        </DashboardPopoverContent>
      </DashboardPopover>
      {filters.length + (text ? 1 : 0) > 1 && (
        <button
          type="button"
          onClick={() => onChange("")}
          className="h-(--hx-control) rounded-md px-2 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          Clear
        </button>
      )}
      {children}
    </div>
  );

  function guessed(sentence: string, wanted: FilterType) {
    const result = understand(sentence, filterContext());
    return result?.type === wanted ? result : null;
  }
}
const sameText = (typed: string, text: string) => parseQuery(typed).text === text;
const isSet = (query: string, { field, negated }: QueryFilter, value: string) =>
  parseQuery(query).filters.some(
    (filter) =>
      filter.field === field &&
      filter.negated === negated &&
      filter.op === "eq" &&
      filter.values.some((each) => same(each, value)),
  );

function Suggestion({
  id,
  active,
  onPoint,
  onChoose,
  children,
}: {
  id: string;
  active: boolean;
  onPoint: () => void;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keyboard
    // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input, as the combobox pattern asks
    <div
      id={id}
      role="option"
      aria-selected={active}
      onPointerMove={() => !active && onPoint()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cn("flex h-[30px] cursor-pointer items-center gap-2 rounded-md px-2 text-sm", active && "bg-active")}
    >
      {children}
    </div>
  );
}

/** One filter: what, how, which. The operator flips on click, the values open as a list. */
function FilterChip({
  type,
  filter,
  options,
  query,
  onChange,
}: {
  type: FilterType;
  filter: QueryFilter;
  options: Options;
  query: string;
  onChange: (query: string) => void;
}) {
  const field = FILTER_FIELDS[type].find((each) => each.name === filter.field);
  const choices = field ? choicesFor(field, options) : [];
  const labelOf = (value: string) =>
    choices.find((choice) => same(choice.value, value) || choice.aliases?.some((alias) => same(alias, value)))?.label ??
    value;
  const names = filter.values.map(labelOf);
  const flag = field?.kind === "flag";
  const operator =
    field?.kind === "date"
      ? DATE_OPERATOR[filter.op]
      : filter.op === "eq"
        ? filter.negated
          ? "is not"
          : filter.values.length > 1
            ? "is any of"
            : "is"
        : OPERATOR[filter.op];
  const FirstIcon =
    filter.values.length === 1 && filter.values[0] ? iconFor(type, filter.field, filter.values[0]) : undefined;
  const replace = (next: QueryFilter | null) =>
    onChange(
      stringifyQuery({
        text: parseQuery(query).text,
        filters: parseQuery(query).filters.flatMap((each) =>
          sameFilter(each, filter) ? (next ? [next] : []) : [each],
        ),
      }),
    );
  return (
    <span className="inline-flex h-(--hx-control) max-w-full items-center overflow-hidden rounded-md text-xs shadow-control">
      {!flag && <span className="pl-2 text-muted">{field?.label ?? filter.field}</span>}
      {filter.op === "eq" && field?.kind !== "date" ? (
        <button
          type="button"
          data-tip={filter.negated ? "Show matches instead" : "Exclude instead"}
          onClick={() => replace({ ...filter, negated: !filter.negated })}
          className="h-full px-1.5 text-subtle transition-colors hover:bg-hover hover:text-ink pointer-coarse:px-3"
        >
          {operator}
        </button>
      ) : (
        <span className="px-1.5 text-subtle">{operator}</span>
      )}
      <Picker
        label={`${field?.label ?? filter.field}: choose values`}
        className="h-full rounded-none px-1.5 text-xs font-medium"
        options={() =>
          choices.map(
            (choice): CommandOption => ({
              id: choice.value,
              title: choice.label,
              ...optional("icon", iconFor(type, filter.field, choice.value)),
              selected: filter.values.some((value) => same(labelOf(value), choice.label)),
              keepOpen: !flag && field?.kind !== "date",
              run: () => {
                const chosen = filter.values.some((value) => same(labelOf(value), choice.label));
                if (flag || field?.kind === "date") return replace({ ...filter, values: [choice.value] });
                const values = chosen
                  ? filter.values.filter((value) => !same(labelOf(value), choice.label))
                  : [...filter.values, choice.value];
                replace(values.length > 0 ? { ...filter, values } : null);
              },
            }),
          )
        }
      >
        {FirstIcon && <FirstIcon className="size-3.5" />}
        <span className="max-w-52 truncate">
          {names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" or ")}
        </span>
      </Picker>
      <button
        type="button"
        aria-label={`Remove the filter ${field?.label ?? filter.field}`}
        onClick={() => replace(null)}
        className="grid h-full w-6 place-items-center text-subtle pointer-coarse:w-10 transition-colors hover:bg-hover hover:text-ink"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}
const sameFilter = (a: QueryFilter, b: QueryFilter) =>
  a.field === b.field && a.op === b.op && a.negated === b.negated && a.values.join("\n") === b.values.join("\n");
const optional = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };

export { removeFilter, setFilter, toggleFilterValue };
