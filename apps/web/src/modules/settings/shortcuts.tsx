import { RotateCcw, TriangleAlert } from "lucide-react";
import { type KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { chordOf, keyCaps, shortcutConflicts } from "@/commands/keys.ts";
import {
  type Command,
  type CommandContext,
  type CommandGroup,
  commandTitle,
  shortcutOf,
  useAllCommands,
} from "@/commands/registry.ts";
import { Button, IconButton, Input, Kbd } from "@/components/ui/basics.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { getPreferences, setPreferences, usePreference } from "@/data/preferences.ts";
import { cn } from "@/lib/utils.ts";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { Group } from "./parts.tsx";
import { assignKeys, canContinue, refuseKeys } from "./shortcut-rules.ts";

const NOWHERE: CommandContext = { targets: [], path: "/" };
const GROUPS: { group: CommandGroup; title: string }[] = [
  { group: "Help", title: "Everywhere" },
  { group: "Create", title: "Create" },
  { group: "Go to", title: "Go to" },
  { group: "Issue", title: "Issues" },
  { group: "Execution", title: "Runs" },
  { group: "Pull request", title: "Pull requests" },
  { group: "Feedback", title: "Feedback" },
  { group: "Document", title: "Documents" },
  { group: "Project", title: "Projects" },
  { group: "View", title: "View" },
  { group: "Workspace", title: "Workspace" },
];

const store = (shortcuts: Record<string, string>): void => setPreferences({ shortcuts });
const nameOf = (command: Command) => commandTitle(command, NOWHERE);

/** Commands on the same keys right now, by command. Reads the registry, which changes when a page registers its own. */
function useConflicts(commands: readonly Command[], chosen: Readonly<Record<string, string>>): Map<string, string> {
  "use no memo"; // shortcutConflicts looks up the registry and the preferences itself.
  const conflicts = new Map<string, string>();
  if (Object.keys(chosen).length === 0) return conflicts;
  for (const command of commands) {
    const keys = shortcutOf(command, chosen);
    if (!keys || command.hidden) continue;
    const others = shortcutConflicts(keys, command.id).filter((other) => !other.hidden);
    if (others.length > 0) conflicts.set(command.id, others.map(nameOf).join(", "));
  }
  return conflicts;
}

export function Shortcuts() {
  const query = useQueryParam("q") ?? "";
  const wanted = useDeferredValue(query.trim().toLowerCase());
  const commands = useAllCommands();
  const chosen = usePreference("shortcuts");
  const conflicts = useConflicts(commands, chosen);
  const [editing, setEditing] = useState<string | null>(null);
  const changed = commands.filter((command) => !command.hidden && chosen[command.id] !== undefined).length;
  const sections = useMemo(() => {
    const words = wanted.split(/\s+/).filter(Boolean);
    const rows = commands
      .filter((command) => !command.hidden)
      .map((command) => {
        const keys = shortcutOf(command, chosen);
        const title = nameOf(command);
        const caps = keys ? keyCaps(keys).flat().join(" ") : "";
        return { command, keys, title, text: `${title} ${command.keywords ?? ""} ${caps}`.toLowerCase() };
      })
      .filter(({ text }) => words.every((word) => text.includes(word)));
    return GROUPS.map(({ group, title }) => ({
      title,
      rows: rows
        .filter(({ command }) => command.group === group)
        // Those with keys first: they are what people come to look up.
        .sort((a, b) => Number(!a.keys) - Number(!b.keys)),
    })).filter((section) => section.rows.length > 0);
  }, [commands, chosen, wanted]);

  const resetAll = () => {
    const before = getPreferences().shortcuts;
    store({});
    toast({ message: "All shortcuts are back to their defaults", action: { label: "Undo", run: () => store(before) } });
  };
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Input
          aria-label="Find a command or keys"
          placeholder="Find a command or keys"
          value={query}
          onChange={(event) => setQuery({ q: event.target.value || null })}
          className="max-w-72 flex-1 basis-52"
        />
        {changed > 0 && (
          <>
            <span className="text-xs tabular-nums text-subtle">{changed} changed</span>
            <Button onClick={resetAll}>
              <RotateCcw />
              Reset all
            </Button>
          </>
        )}
      </div>
      <Group
        id="keys"
        title="Commands"
        note="Choose the keys of a command to record new ones. Commands that exist on a single page only, such as moving to the next issue, are not listed and keep their keys."
      >
        {sections.map((section) => (
          <section key={section.title} aria-label={section.title}>
            <h4 className="border-t border-line bg-canvas px-2 py-1.5 text-xs font-medium text-muted">
              {section.title}
            </h4>
            <ul>
              {section.rows.map(({ command, keys, title }) => (
                <Row
                  key={command.id}
                  command={command}
                  title={title}
                  keys={keys}
                  isChanged={chosen[command.id] !== undefined}
                  conflict={conflicts.get(command.id)}
                  isEditing={editing === command.id}
                  onEdit={setEditing}
                />
              ))}
            </ul>
          </section>
        ))}
        {sections.length === 0 && (
          <p className="border-t border-line py-6 text-center text-muted">No command or shortcut matches “{query}”.</p>
        )}
      </Group>
    </>
  );
}

function Row({
  command,
  title,
  keys,
  isChanged,
  conflict,
  isEditing,
  onEdit,
}: {
  command: Command;
  title: string;
  keys: string | undefined;
  isChanged: boolean;
  conflict: string | undefined;
  isEditing: boolean;
  onEdit: (id: string | null) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  // The keyboard returns to where recording started.
  useEffect(() => {
    if (wasEditing.current && !isEditing) button.current?.focus({ preventScroll: true });
    wasEditing.current = isEditing;
  }, [isEditing]);
  const reset = () => store(assignKeys(getPreferences().shortcuts, command, command.shortcut ?? ""));
  if (isEditing) return <Recorder command={command} title={title} keys={keys} onClose={() => onEdit(null)} />;
  return (
    <li className="group/key flex min-h-(--hx-row) items-center gap-2 border-t border-line pl-2">
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {conflict && (
        <span
          data-tip={`Also used by ${conflict}`}
          className="flex min-w-0 shrink items-center gap-1 truncate text-xs text-warn"
        >
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">Also: {conflict}</span>
        </span>
      )}
      {isChanged && (
        <IconButton
          label={command.shortcut ? `Back to the default for ${title}` : `Remove the keys of ${title}`}
          onClick={reset}
          className="size-6 [&_svg]:size-3.5"
        >
          <RotateCcw />
        </IconButton>
      )}
      <button
        ref={button}
        type="button"
        aria-label={keys ? `Change the keys of ${title}` : `Choose keys for ${title}`}
        onClick={() => onEdit(command.id)}
        className="flex h-7 min-w-14 shrink-0 items-center justify-end rounded-md px-2 text-xs text-subtle hover:bg-hover hover:text-ink pointer-coarse:h-9"
      >
        {keys ? (
          <Kbd keys={keys} className="pointer-coarse:inline-flex" />
        ) : (
          <span
            className={cn(
              isChanged ? "" : "opacity-0 group-hover/key:opacity-100 pointer-coarse:opacity-100",
              "[button:focus-visible_&]:opacity-100",
            )}
          >
            {isChanged ? "Off" : "Add keys"}
          </span>
        )}
      </button>
    </li>
  );
}

/** How long to wait for a second key, as in "g i". A little longer than the app itself waits when it runs them. */
const SECOND_KEY_MS = 1100;

/** Takes the next key press, or two in a row, as the new shortcut. Tab leaves and Escape cancels. */
function Recorder({
  command,
  title,
  keys: current,
  onClose,
}: {
  command: Command;
  title: string;
  keys: string | undefined;
  onClose: () => void;
}) {
  const [keys, setKeys] = useState("");
  const [state, setState] = useState<{ problem?: string; conflicts?: Command[] }>({});
  const field = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    field.current?.focus();
    return () => clearTimeout(timer.current);
  }, []);

  const save = (next: string, losers: Command[] = []) => {
    store(assignKeys(getPreferences().shortcuts, command, next, losers));
    onClose();
  };
  const finish = (next: string) => {
    timer.current = undefined;
    const problem = refuseKeys(next, command);
    if (problem) return setState({ problem });
    const conflicts = shortcutConflicts(next, command.id).filter((other) => !other.hidden);
    if (conflicts.length > 0) return setState({ conflicts });
    save(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const chord = chordOf(event.nativeEvent);
    if (chord === "tab" || chord === "shift+tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (!chord || event.repeat) return;
    if (chord === "esc") return onClose();
    const isSecond = timer.current !== undefined;
    clearTimeout(timer.current);
    timer.current = undefined;
    const next = isSecond ? `${keys} ${chord}` : chord;
    setKeys(next);
    setState({});
    // A key that is refused is refused at once, not after waiting for a second one.
    if (canContinue(next) && !refuseKeys(`${next} a`, command))
      timer.current = setTimeout(() => finish(next), SECOND_KEY_MS);
    else finish(next);
  };
  const { problem, conflicts } = state;
  return (
    <li
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line bg-hover py-1.5 pl-2 pr-1.5"
      onBlur={(event) => {
        // A click elsewhere means the person moved on. Reading a conflict or a refusal takes a moment, so those stay.
        if (!event.currentTarget.contains(event.relatedTarget) && !problem && !conflicts && document.hasFocus())
          onClose();
      }}
    >
      <span className="min-w-0 flex-1 basis-40 truncate font-medium">{title}</span>
      <div className="flex max-w-full flex-wrap items-center gap-1.5">
        {/* biome-ignore lint/a11y/useSemanticElements: it takes key presses, not text, and shows them as key caps */}
        <div
          ref={field}
          role="textbox"
          aria-readonly="true"
          tabIndex={0}
          aria-label={`Press the new keys for ${title}. Escape cancels.`}
          onKeyDown={onKeyDown}
          className="flex h-7 min-w-32 items-center justify-center rounded-md bg-raised px-2 text-xs text-subtle shadow-[0_0_0_1.5px_var(--hx-line-strong)] outline-none focus:shadow-[0_0_0_1.5px_var(--hx-agent)]"
        >
          {keys ? <Kbd keys={keys} className="pointer-coarse:inline-flex" /> : "Press the keys"}
        </div>
        {current && !conflicts && <Button onClick={() => save("")}>Turn off</Button>}
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <div role="status" className="basis-full empty:hidden">
        {problem && <p className="text-xs text-bad">{problem}</p>}
        {conflicts && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="flex min-w-0 items-center gap-1 text-warn">
              <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
              {conflictText(keys, conflicts)}
            </span>
            {/* The answer to the keys just pressed, so Enter accepts and Tab leaves. */}
            <Button autoFocus onClick={() => save(keys, conflicts)}>
              Use here and turn off {conflicts.length === 1 ? "the other" : "the others"}
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
/** The same keys, or keys that begin the same way and would never get their turn. */
function conflictText(keys: string, conflicts: readonly Command[]): string {
  const names = conflicts.slice(0, 3).map(nameOf).join(", ");
  const more = conflicts.length > 3 ? ` and ${conflicts.length - 3} more` : "";
  const isSame = conflicts.every((command) => shortcutOf(command) === keys);
  return isSame ? `Already used by ${names}${more}.` : `Overlaps with ${names}${more}.`;
}
