import { DEFAULT_VIEW_DISPLAY, type Issue, isOpenStatus, type ViewDisplay } from "@helix/contracts";
import { parseQuery } from "@helix/search";
import { Columns3, LayoutList, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo } from "react";
import { create } from "zustand";
import { openResolve } from "@/app/dialogs.ts";
import { type Command, runCommand, useCommands, useTargets } from "@/commands/registry.ts";
import { ObjectList, SelectionBar } from "@/components/list.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import {
  DashboardPopover,
  DashboardPopoverContent,
  DashboardPopoverTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { IssueRow } from "@/components/rows.tsx";
import { Avatar, Button, Checkbox, ProjectMark } from "@/components/ui/basics.tsx";
import { PriorityIcon, SeverityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { compileFilter } from "@/search/filters.ts";
import { arrange, type GroupBy, type IssueGroup } from "./arrange.ts";
import { Board } from "./board.tsx";
import { setTrail } from "./trail.ts";

/* ── How a list looks, remembered per place ── */

const STORAGE = "helix:issue-display";
const useDisplays = create<Record<string, ViewDisplay>>()(() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) ?? "{}") as Record<string, ViewDisplay>;
  } catch {
    return {};
  }
});
const equal = (a: ViewDisplay, b: ViewDisplay) => JSON.stringify(a) === JSON.stringify(b);

export function useDisplay(place: string, initial: ViewDisplay = DEFAULT_VIEW_DISPLAY) {
  const own = useDisplays((state) => state[place]);
  const display = own ? { ...DEFAULT_VIEW_DISPLAY, ...own } : initial;
  const set = (next: ViewDisplay | null) => {
    const all = { ...useDisplays.getState() };
    if (next && !equal(next, initial)) all[place] = next;
    else delete all[place];
    useDisplays.setState(all, true);
    try {
      localStorage.setItem(STORAGE, JSON.stringify(all));
    } catch {
      // Without storage the choice lasts until the page is reloaded.
    }
  };
  return { display, setDisplay: set, isChanged: own !== undefined && !equal(display, initial) };
}

/* ── Choosing it ── */

const GROUPS: Record<GroupBy, string> = {
  none: "No groups",
  status: "Status",
  priority: "Priority",
  severity: "Severity",
  assignee: "Assignee",
  project: "Project",
  label: "Label",
};
const SORTS: Record<ViewDisplay["sortBy"], string> = {
  priority: "Priority",
  severity: "Severity",
  status: "Status",
  updated: "Last change",
  created: "Created",
  due: "Due date",
  manual: "By hand",
};
const COLUMNS: Record<ViewDisplay["columns"][number], string> = {
  priority: "Priority",
  identifier: "Number",
  status: "Status",
  labels: "Labels",
  project: "Project",
  execution: "Agent run",
  feedback: "Reports",
  severity: "Severity",
  assignee: "Assignee",
  updated: "Last change",
  created: "Created",
};

const Setting = ({ label, children }: { label: string; children: ReactNode }) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the select is the child
  <label className="flex h-8 items-center justify-between gap-4 text-sm text-muted pointer-coarse:h-12">
    {label}
    {children}
  </label>
);
function Select<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className="h-7 w-36 cursor-pointer rounded-md bg-raised px-2 text-sm text-ink shadow-control pointer-coarse:h-10 hover:bg-hover"
    >
      {(Object.entries(options) as [T, string][]).map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function DisplayMenu({ display, onChange }: { display: ViewDisplay; onChange: (display: ViewDisplay) => void }) {
  const set = (patch: Partial<ViewDisplay>) => onChange({ ...display, ...patch });
  const commands = useMemo(
    (): Command[] => [
      {
        id: "issues.layout",
        title: display.layout === "list" ? "Show as board" : "Show as list",
        group: "View",
        icon: display.layout === "list" ? Columns3 : LayoutList,
        shortcut: "v",
        keywords: "kanban columns",
        run: () => onChange({ ...display, layout: display.layout === "list" ? "board" : "list" }),
      },
      {
        id: "issues.group",
        title: "Group issues by",
        group: "View",
        icon: SlidersHorizontal,
        options: () =>
          (Object.entries(GROUPS) as [GroupBy, string][]).map(([id, title]) => ({
            id,
            title,
            selected: display.groupBy === id,
            run: () => onChange({ ...display, groupBy: id }),
          })),
      },
      {
        id: "issues.sort",
        title: "Sort issues by",
        group: "View",
        icon: SlidersHorizontal,
        keywords: "order",
        options: () =>
          (Object.entries(SORTS) as [ViewDisplay["sortBy"], string][]).map(([id, title]) => ({
            id,
            title,
            selected: display.sortBy === id,
            run: () => onChange({ ...display, sortBy: id }),
          })),
      },
    ],
    [display, onChange],
  );
  useCommands(commands);
  return (
    <DashboardPopover>
      <DashboardPopoverTrigger asChild>
        <Button>
          <SlidersHorizontal /> Display
        </Button>
      </DashboardPopoverTrigger>
      <DashboardPopoverContent align="end" className="w-72 p-3">
        <Parts>
          <Segmented
            label="Layout"
            value={display.layout}
            className="w-full"
            options={[
              { id: "list", label: "List" },
              { id: "board", label: "Board" },
            ]}
            onChange={(layout) => set({ layout })}
          />
        </Parts>
        <div className="mt-2.5">
          <Setting label={display.layout === "board" ? "Columns" : "Group by"}>
            <Select value={display.groupBy} options={GROUPS} onChange={(groupBy) => set({ groupBy })} />
          </Setting>
          <Setting label="Sort by">
            <Select value={display.sortBy} options={SORTS} onChange={(sortBy) => set({ sortBy })} />
          </Setting>
          <Toggle
            label="Reverse order"
            checked={display.sortDir === "asc"}
            onChange={(on) => set({ sortDir: on ? "asc" : "desc" })}
          />
          <Toggle
            label="Show empty groups"
            checked={display.showEmptyGroups}
            onChange={(showEmptyGroups) => set({ showEmptyGroups })}
          />
        </div>
        {display.layout === "list" && (
          <fieldset className="mt-2 border-t border-line pt-2.5">
            <legend className="sr-only">What each row shows</legend>
            <div className="flex flex-wrap gap-1">
              {(Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).map((column) => {
                const on = display.columns.includes(column);
                return (
                  <button
                    key={column}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set({
                        columns: on ? display.columns.filter((each) => each !== column) : [...display.columns, column],
                      })
                    }
                    className={cn(
                      "h-6 rounded-md px-2 text-xs transition-colors pointer-coarse:h-10",
                      on ? "bg-active text-ink" : "text-subtle hover:bg-hover hover:text-ink",
                    )}
                  >
                    {COLUMNS[column]}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
      </DashboardPopoverContent>
    </DashboardPopover>
  );
}
function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex h-8 items-center justify-between text-sm text-muted pointer-coarse:h-10">
      <span>{label}</span>
      <Checkbox
        checked={checked}
        label={label}
        onChange={() => onChange(!checked)}
        className="pointer-coarse:after:-inset-[13px]"
      />
    </div>
  );
}

/* ── The issues ── */

function GroupMark({ by, id }: { by: GroupBy; id: string }) {
  const user = useRow("users", by === "assignee" ? id : null);
  const project = useRow("projects", by === "project" ? id : null);
  const label = useRow("labels", by === "label" ? id : null);
  if (by === "status") return <StatusIcon status={id as Issue["status"]} />;
  if (by === "priority") return <PriorityIcon priority={id as Issue["priority"]} />;
  if (by === "severity" && id !== "none") return <SeverityIcon severity={id as NonNullable<Issue["severity"]>} />;
  if (by === "assignee") return <Avatar user={user} size={16} />;
  if (by === "project") return <ProjectMark project={project} />;
  if (label) return <span className="size-2.5 rounded-full" style={{ background: `oklch(0.65 0.15 ${label.hue})` }} />;
  return null;
}
export const GroupHeading = ({ by, group }: { by: GroupBy; group: IssueGroup }) => (
  <span className="flex min-w-0 items-center gap-2">
    <GroupMark by={by} id={group.key} />
    <span className="truncate">{group.label}</span>
  </span>
);

/** The issues a query finds, arranged. Everything comes from memory, so this is immediate. */
export function useIssues(query: string, display: ViewDisplay): IssueGroup[] {
  const text = useDeferredValue(query);
  const needsRuns = parseQuery(text).filters.some((filter) => filter.field === "execution");
  return useDerived(
    ["issues", "users", "projects", "labels", ...(needsRuns ? (["executions"] as const) : [])],
    () => arrange(store.all("issues").filter(compileFilter("issue", text)), display),
    [text, JSON.stringify(display)],
  );
}

/** Used by the Issues page, saved views and the pages of projects and people. */
export function IssueCollection({
  id,
  query,
  display,
  empty,
}: {
  /** Names this place, for its scroll and cursor position. */
  id: string;
  query: string;
  display: ViewDisplay;
  empty: ReactNode;
}) {
  const groups = useIssues(query, display);
  const { columns, groupBy } = display;
  const columnKey = columns.join();
  const renderRow = useCallback(
    (issue: Issue) => <IssueRow issue={issue} columns={columnKey.split(",") as ViewDisplay["columns"]} />,
    [columnKey],
  );
  // The issue page steps through the list it was opened from.
  useEffect(() => setTrail(groups.flatMap((group) => group.items.map((issue) => issue.id))), [groups]);
  const listGroups = useMemo(
    () =>
      groups.map((group) => ({
        key: group.key,
        items: group.items,
        ...(groupBy === "none" ? {} : { header: <GroupHeading by={groupBy} group={group} /> }),
      })),
    [groups, groupBy],
  );
  if (groups.every((group) => group.items.length === 0) && !(display.showEmptyGroups && display.layout === "board"))
    return empty;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {display.layout === "board" ? (
        <Board id={id} groups={groups} display={display} />
      ) : (
        <ObjectList id={id} type="issue" label="Issues" groups={listGroups} renderRow={renderRow} />
      )}
      <IssueSelectionBar />
    </div>
  );
}

function IssueSelectionBar() {
  const canEdit = useCan("issues.write");
  const canDispatch = useCan("executions.dispatch");
  const only = useTargets((state) => (state.selection.length === 1 ? state.selection[0]?.id : undefined));
  const open = useDerived(["issues"], () => isOpenStatus(store.get("issues", only)?.status ?? "closed"), [only]);
  return (
    <SelectionBar noun="issue">
      {canEdit &&
        (
          [
            ["issue.status", "Status"],
            ["issue.priority", "Priority"],
            ["issue.assign", "Assign"],
            ["issue.labels", "Labels"],
          ] as const
        ).map(([command, label]) => (
          <Button key={command} variant="ghost" onClick={() => runCommand(command)}>
            {label}
          </Button>
        ))}
      {canDispatch && only && open && (
        <Button variant="agent" onClick={() => openResolve(only)}>
          Resolve now
        </Button>
      )}
    </SelectionBar>
  );
}
