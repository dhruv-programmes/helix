import {
  ISSUE_STATUS_LABEL,
  ISSUE_STATUSES,
  type Issue,
  PRIORITIES,
  PRIORITY_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
  type ViewDisplay,
} from "@helix/contracts";
import { store } from "@/data/store.ts";

export type GroupBy = ViewDisplay["groupBy"];
export interface IssueGroup {
  /** The value the issues share: a status, a person's id, "none". */
  key: string;
  label: string;
  items: Issue[];
}

const rank = <T extends string>(order: readonly T[]) => new Map(order.map((value, i) => [value, i]));
const STATUS = rank(ISSUE_STATUSES);
const PRIORITY = rank(PRIORITIES.filter((priority) => priority !== "none"));
const SEVERITY = rank(SEVERITIES);
const LAST = 99;

/** In ascending order of importance to look at: the first is what "descending" puts on top. */
const COMPARE: Record<ViewDisplay["sortBy"], (a: Issue, b: Issue) => number> = {
  priority: (a, b) => (PRIORITY.get(a.priority as never) ?? LAST) - (PRIORITY.get(b.priority as never) ?? LAST),
  severity: (a, b) => (SEVERITY.get(a.severity as never) ?? LAST) - (SEVERITY.get(b.severity as never) ?? LAST),
  status: (a, b) => (STATUS.get(a.status) ?? LAST) - (STATUS.get(b.status) ?? LAST),
  updated: (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
  created: (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0),
  due: (a, b) => compareDue(a.dueDate, b.dueDate),
  manual: (a, b) => a.sortOrder - b.sortOrder,
};
const compareDue = (a: string | null, b: string | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;

export function sortIssues(
  issues: readonly Issue[],
  { sortBy, sortDir }: Pick<ViewDisplay, "sortBy" | "sortDir">,
): Issue[] {
  const compare = COMPARE[sortBy];
  // An order someone made by hand has no other direction.
  const sign = sortDir === "asc" && sortBy !== "manual" ? -1 : 1;
  return [...issues].sort((a, b) => sign * compare(a, b) || COMPARE.updated(a, b) || (a.id < b.id ? 1 : -1));
}

/** Every group an issue belongs to. More than one only for labels. */
export function groupKeys(issue: Issue, by: GroupBy): string[] {
  switch (by) {
    case "none":
      return ["all"];
    case "status":
      return [issue.status];
    case "priority":
      return [issue.priority];
    case "severity":
      return [issue.severity ?? "none"];
    case "assignee":
      return [issue.assigneeId ?? "none"];
    case "project":
      return [issue.projectId];
    case "label":
      return issue.labelIds.length > 0 ? issue.labelIds : ["none"];
  }
}

/** All groups there are, in the order they are shown. */
function groupsOf(by: GroupBy): { key: string; label: string }[] {
  const named = (rows: readonly { id: string; name: string }[]) =>
    [...rows].sort((a, b) => a.name.localeCompare(b.name)).map((row) => ({ key: row.id, label: row.name }));
  switch (by) {
    case "none":
      return [{ key: "all", label: "All issues" }];
    case "status":
      return ISSUE_STATUSES.map((key) => ({ key, label: ISSUE_STATUS_LABEL[key] }));
    case "priority":
      return PRIORITIES.map((key) => ({ key, label: PRIORITY_LABEL[key] }));
    case "severity":
      return [...SEVERITIES.map((key) => ({ key, label: SEVERITY_LABEL[key] })), { key: "none", label: "No severity" }];
    case "assignee":
      return [
        ...named(
          store.all("users").filter((user) => user.active || store.by("issues", "assigneeId", user.id).length > 0),
        ),
        { key: "none", label: "Unassigned" },
      ];
    case "project":
      return named(store.all("projects"));
    case "label":
      return [...named(store.all("labels")), { key: "none", label: "No label" }];
  }
}

export function arrange(issues: readonly Issue[], display: ViewDisplay): IssueGroup[] {
  const sorted = sortIssues(issues, display);
  const byKey = new Map<string, Issue[]>();
  for (const issue of sorted)
    for (const key of groupKeys(issue, display.groupBy)) {
      const items = byKey.get(key);
      if (items) items.push(issue);
      else byKey.set(key, [issue]);
    }
  const groups = groupsOf(display.groupBy).map((group) => ({ ...group, items: byKey.get(group.key) ?? [] }));
  return display.showEmptyGroups ? groups : groups.filter((group) => group.items.length > 0);
}

/** A position between two neighbours, so moving one card writes one row. */
export function between(before: Issue | undefined, after: Issue | undefined): number {
  if (before && after) return (before.sortOrder + after.sortOrder) / 2;
  if (before) return before.sortOrder + 1;
  if (after) return after.sortOrder - 1;
  return 0;
}

/** The field an issue takes on when it is moved into a group. Null when a group cannot be moved into. */
export function patchFor(
  by: GroupBy,
  key: string,
): Partial<Pick<Issue, "status" | "priority" | "severity" | "assigneeId" | "projectId" | "closedReason">> | null {
  const value = key === "none" ? null : key;
  switch (by) {
    case "status":
      return key === "closed" ? { status: "closed", closedReason: "wont_fix" } : { status: key as Issue["status"] };
    case "priority":
      return { priority: key as Issue["priority"] };
    case "severity":
      return { severity: value as Issue["severity"] };
    case "assignee":
      return { assigneeId: value };
    case "project":
      return { projectId: key };
    default:
      return null;
  }
}
