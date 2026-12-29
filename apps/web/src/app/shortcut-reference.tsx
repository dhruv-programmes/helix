import { useMemo, useState } from "react";
import { type CommandGroup, commandTitle, shortcutOf, useAllCommands } from "@/commands/registry.ts";
import { Input, Kbd } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { usePreference } from "@/data/preferences.ts";
import { Link } from "@/nav/link.tsx";
import { useOverlays } from "./dialogs.ts";

const LISTS: { title: string; keys: string; label: string; also?: string }[] = [
  { title: "Lists", keys: "j", label: "Next row" },
  { title: "Lists", keys: "k", label: "Previous row" },
  { title: "Lists", keys: "enter", label: "Open" },
  { title: "Lists", keys: "space", label: "Open beside the list" },
  { title: "Lists", keys: "x", label: "Select" },
  { title: "Lists", keys: "shift+down", label: "Extend the selection" },
  { title: "Lists", keys: "mod+a", label: "Select everything" },
  { title: "Lists", keys: "esc", label: "Clear selection" },
];
const ORDER: CommandGroup[] = [
  "Help",
  "Create",
  "Go to",
  "Issue",
  "Execution",
  "Pull request",
  "Feedback",
  "Document",
  "Project",
  "View",
  "Workspace",
];
const TITLE: Partial<Record<CommandGroup, string>> = {
  Help: "Everywhere",
  "Go to": "Go to",
  Issue: "Issues",
  Execution: "Runs",
  "Pull request": "Pull requests",
};

/** Every shortcut as it is currently set. It reads the command registry, so it cannot be out of date. */
export function ShortcutReference() {
  const open = useOverlays((state) => state.shortcuts);
  return (
    <Dialog
      open={open}
      onOpenChange={(shortcuts) => useOverlays.setState({ shortcuts })}
      title="Keyboard shortcuts"
      className="max-w-3xl"
    >
      {open && <Reference />}
    </Dialog>
  );
}
function Reference() {
  const [query, setQuery] = useState("");
  const commands = useAllCommands();
  const custom = usePreference("shortcuts");
  const sections = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const context = { targets: [], path: "/" };
    const rows: { group: CommandGroup; keys: string; label: string; also?: string }[] = [
      { group: "Help", keys: "mod+v", label: "Attach a copied picture or file" },
    ];
    for (const command of commands) {
      const keys = shortcutOf(command, custom);
      if (!keys || command.hidden) continue;
      const label = commandTitle(command, context);
      // Two keys for one thing are one line. Two lines would look like two things.
      const same = rows.find((row) => row.group === command.group && row.label === label);
      if (same) same.also = keys;
      else rows.push({ group: command.group, keys, label });
    }
    return [
      ...ORDER.map((group) => ({ title: TITLE[group] ?? group, rows: rows.filter((row) => row.group === group) })),
      { title: "Lists", rows: LISTS },
    ]
      .map((section) => ({
        ...section,
        rows: section.rows.filter(
          (row) => row.label.toLowerCase().includes(wanted) || section.title.toLowerCase().includes(wanted),
        ),
      }))
      .filter((section) => section.rows.length > 0);
  }, [commands, query, custom]);
  return (
    // The dialog scrolls and cuts at its edge, so the field's focus ring needs a little room above it.
    <div className="px-4 pt-0.5 pb-4">
      <Input
        autoFocus
        aria-label="Find a shortcut"
        placeholder="Find a shortcut"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="mt-4 gap-8 sm:columns-2">
        {sections.map((section) => (
          <section key={section.title} className="mb-5 break-inside-avoid">
            <h3 className="mb-1.5 text-xs font-medium text-subtle">{section.title}</h3>
            <dl>
              {section.rows.map((row) => (
                <div
                  key={`${row.label}${row.keys}`}
                  className="flex h-7 items-center justify-between gap-4 border-b border-line"
                >
                  <dt className="truncate">{row.label}</dt>
                  <dd className="flex shrink-0 items-center gap-1.5">
                    <Kbd keys={row.keys} />
                    {row.also && <Kbd keys={row.also} />}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      {sections.length === 0 && <p className="py-6 text-center text-muted">No shortcut matches “{query}”.</p>}
      <p className="text-xs text-subtle">
        Change any of these in{" "}
        <Link
          href="/settings/shortcuts"
          className="underline underline-offset-2"
          onClick={() => useOverlays.setState({ shortcuts: false })}
        >
          Settings
        </Link>
        .
      </p>
    </div>
  );
}
