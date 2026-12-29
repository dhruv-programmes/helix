import { Check } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CommandOption } from "@/commands/registry.ts";
import {
  DashboardPopover,
  DashboardPopoverContent,
  DashboardPopoverTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { cn } from "@/lib/utils.ts";

/** Ranks options for a query: name starts with it, a word starts with it, contains it, then letters in order. */
export function filterOptions(options: readonly CommandOption[], query: string): CommandOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...options];
  const rank = (option: CommandOption) => {
    const title = option.title.toLowerCase();
    if (title.startsWith(needle)) return 0;
    if (title.split(/[\s/@._-]+/).some((word) => word.startsWith(needle))) return 1;
    if (title.includes(needle)) return 2;
    if (option.keywords?.toLowerCase().includes(needle)) return 3;
    let at = -1;
    for (const char of needle) {
      at = title.indexOf(char, at + 1);
      if (at < 0) return null;
    }
    return 4;
  };
  return options
    .map((option) => ({ option, rank: rank(option) }))
    .filter((item): item is { option: CommandOption; rank: number } => item.rank !== null)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.option);
}

/** The list itself: type to filter, arrows to move, Enter to choose, digits when there are few options. */
export function OptionList({
  options,
  onDone,
  onToggle,
  placeholder = "Filter",
  emptyText = "Nothing matches",
  create,
}: {
  options: readonly CommandOption[];
  onDone: () => void;
  /** After an option that keeps the list open. Pass fresh options in response. */
  onToggle?: () => void;
  placeholder?: string;
  emptyText?: string;
  create?: { label: (text: string) => string; run: (text: string) => void };
}) {
  const [query, setQuery] = useState("");
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => filterOptions(options, query), [options, query]);
  const canCreate = Boolean(
    create && query.trim() && !options.some((option) => option.title.toLowerCase() === query.trim().toLowerCase()),
  );
  const count = shown.length + (canCreate ? 1 : 0);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => option.selected),
    ),
  );
  const index = Math.min(active, Math.max(0, count - 1));

  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active option in view as it moves
  useLayoutEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  const choose = (at: number) => {
    const option = shown[at];
    if (option) {
      option.run();
      if (option.keepOpen) onToggle?.();
      else onDone();
    } else if (canCreate && create) {
      create.run(query.trim());
      onDone();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")
        ? 1
        : event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")
          ? -1
          : 0;
    if (step) {
      event.preventDefault();
      if (count > 0) setActive((index + step + count) % count);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      choose(index);
    } else if (!query && count <= 9 && /^[1-9]$/.test(event.key) && Number(event.key) <= count) {
      event.preventDefault();
      choose(Number(event.key) - 1);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the search field inside has the focus; its keys move through the list
    <div onKeyDown={onKeyDown}>
      <input
        // biome-ignore lint/a11y/noAutofocus: the list was just opened on request
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={count > 0 ? `${id}-${index}` : undefined}
        aria-label={placeholder}
        placeholder={placeholder}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        className="h-8 w-full border-b border-line bg-transparent px-2.5 text-sm outline-none pointer-coarse:h-10"
      />
      <div ref={list} id={id} role="listbox" className="hx-scroll max-h-72 overflow-y-auto overscroll-contain p-1">
        {shown.map((option, i) => {
          const { icon: Icon } = option;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the input above handles the keyboard
            // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input, as the combobox pattern asks
            <div
              key={option.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={option.selected ?? false}
              data-active={i === index}
              onPointerMove={() => i !== index && setActive(i)}
              onClick={() => choose(i)}
              className="flex h-[30px] cursor-pointer items-center gap-2 rounded-md px-2 text-sm data-[active=true]:bg-active pointer-coarse:h-10"
            >
              {Icon && <Icon className="size-3.5 shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{option.title}</span>
              {option.selected && <Check className="size-3.5 shrink-0 text-muted" />}
              {option.hint && <span className="shrink-0 text-2xs text-subtle">{option.hint}</span>}
              {!query && count <= 9 && (
                <span className="w-3 shrink-0 text-right text-2xs tabular-nums text-subtle">{i + 1}</span>
              )}
            </div>
          );
        })}
        {canCreate && create && (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the input above handles the keyboard
          // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input, as the combobox pattern asks
          <div
            id={`${id}-${shown.length}`}
            role="option"
            aria-selected={false}
            data-active={index === shown.length}
            onPointerMove={() => setActive(shown.length)}
            onClick={() => choose(shown.length)}
            className="flex h-[30px] cursor-pointer items-center rounded-md px-2 text-sm data-[active=true]:bg-active pointer-coarse:h-10"
          >
            {create.label(query.trim())}
          </div>
        )}
        {count === 0 && <p className="px-2 py-3 text-center text-xs text-subtle">{emptyText}</p>}
      </div>
    </div>
  );
}

/** A value you can change in place. The trigger shows the value; the popover is an OptionList. */
export function Picker({
  options,
  children,
  label,
  shortcut,
  className,
  align = "start",
  width = 220,
  ...rest
}: {
  /** Called when the list opens, so rows do not build option lists nobody looks at. */
  options: () => CommandOption[];
  children: ReactNode;
  label: string;
  shortcut?: string | undefined;
  className?: string;
  align?: "start" | "center" | "end";
  width?: number;
  placeholder?: string;
  create?: { label: (text: string) => string; run: (text: string) => void };
}) {
  "use no memo"; // The options describe what the store holds right now; see data/hooks.ts.
  const [open, setOpen] = useState(false);
  const [, redraw] = useState(0);
  return (
    <DashboardPopover open={open} onOpenChange={setOpen}>
      <DashboardPopoverTrigger asChild>
        <button
          type="button"
          data-tip={open ? undefined : label}
          data-shortcut={shortcut}
          aria-label={label}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            "inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-sm transition-colors pointer-coarse:min-h-10 hover:bg-hover data-[state=open]:bg-active",
            className,
          )}
        >
          {children}
        </button>
      </DashboardPopoverTrigger>
      <DashboardPopoverContent
        align={align}
        sideOffset={4}
        style={{ width }}
        className="p-0"
        onClick={(event) => event.stopPropagation()}
      >
        {open && (
          <OptionList
            options={options()}
            onDone={() => setOpen(false)}
            onToggle={() => redraw((n) => n + 1)}
            {...rest}
          />
        )}
      </DashboardPopoverContent>
    </DashboardPopover>
  );
}
