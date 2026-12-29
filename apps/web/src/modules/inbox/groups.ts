import type { Notification, ObjectRef } from "@helix/contracts";

/** Everything waiting about one object. Five comments on one issue are one thing to handle. */
export interface InboxGroup {
  /** "issue:iss_…", which is also what the address and the command targets use. */
  id: string;
  ref: ObjectRef;
  /** Newest first. */
  items: Notification[];
  unread: number;
  /** When it last asked for attention: the newest message, or the moment a reminder was due. */
  at: string;
  /** It was put off, and the time has come. */
  reminded: boolean;
}

export const isSnoozed = (item: Notification, now: number) =>
  item.archivedAt === null && item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > now;
export const isWaiting = (item: Notification, now: number) => item.archivedAt === null && !isSnoozed(item, now);

/** One entry per object, the one that moved last on top. */
export function groupByObject(items: readonly Notification[], now: number): InboxGroup[] {
  const groups = new Map<string, Notification[]>();
  for (const item of items) {
    const key = `${item.subjectType}:${item.subjectId}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups]
    .map(([id, own]): InboxGroup => {
      const sorted = own.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const newest = sorted[0] as Notification;
      const due = sorted
        .flatMap(({ snoozedUntil }) => (snoozedUntil && Date.parse(snoozedUntil) <= now ? [snoozedUntil] : []))
        .sort()
        .at(-1);
      const reminded = due !== undefined && due > newest.createdAt;
      return {
        id,
        ref: { type: newest.subjectType, id: newest.subjectId },
        items: sorted,
        unread: sorted.filter((item) => item.readAt === null).length,
        at: reminded ? due : newest.createdAt,
        reminded,
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const daysBetween = (from: number, to: number) => Math.round((startOfDay(to) - startOfDay(from)) / 86_400_000);

export interface InboxDay {
  key: string;
  label: string;
  groups: InboxGroup[];
}
/** Headings by calendar day in the reader's own time zone. */
export function byDay(groups: readonly InboxGroup[], now: number): InboxDay[] {
  const days = new Map<string, InboxDay>();
  for (const group of groups) {
    const age = daysBetween(Date.parse(group.at), now);
    const label = age <= 0 ? "Today" : age === 1 ? "Yesterday" : age < 7 ? "This week" : "Earlier";
    const day = days.get(label);
    if (day) day.groups.push(group);
    else days.set(label, { key: label, label, groups: [group] });
  }
  return [...days.values()];
}

/** Where to go once some entries are gone: the one below, or the one above at the end of the list. */
export function nextAfter(order: readonly string[], gone: ReadonlySet<string>, current: string | null): string | null {
  if (current === null || !gone.has(current)) return current;
  const at = order.indexOf(current);
  const stays = (id: string) => !gone.has(id);
  return order.slice(at + 1).find(stays) ?? order.slice(0, Math.max(0, at)).findLast(stays) ?? null;
}

interface Lookup {
  issue: (id: string | null) => { assigneeId: string | null; reporter: { id: string | null } } | undefined;
  execution: (id: string) => { issueId: string; createdBy: { id: string | null } } | undefined;
  pullRequest: (id: string) => { issueId: string | null; author: { id: string | null } } | undefined;
}
/** Addressed to this person, or about work they own or started. The rest reached them because they took part. */
export function isMine(item: Notification, me: string, lookup: Lookup): boolean {
  if (item.kind === "mention" || item.kind === "assigned" || item.kind === "review_requested") return true;
  const ownsIssue = (id: string | null) => {
    const issue = lookup.issue(id);
    return issue !== undefined && (issue.assigneeId === me || issue.reporter.id === me);
  };
  if (item.subjectType === "issue") return ownsIssue(item.subjectId);
  if (item.subjectType === "execution") {
    const run = lookup.execution(item.subjectId);
    return run !== undefined && (run.createdBy.id === me || ownsIssue(run.issueId));
  }
  if (item.subjectType === "pull_request") {
    const pull = lookup.pullRequest(item.subjectId);
    return pull !== undefined && (pull.author.id === me || ownsIssue(pull.issueId));
  }
  return false;
}

/**
 * What happened, without repeating the object's name, which stands above it. `quote` is somebody's own words, or what
 * a run or a rule reported.
 */
export function describe(item: Notification): { text: string; quote: string } {
  const who = item.actor.name;
  switch (item.kind) {
    case "mention":
      // Mentioned in the text of the issue itself: the body is only its title again.
      return { text: `${who} mentioned you`, quote: / mentioned you in /.test(item.title) ? "" : item.body };
    case "comment":
      return { text: `${who} commented`, quote: item.body };
    case "assigned":
      return { text: `${who} assigned this to you`, quote: "" };
    case "review_requested":
      return { text: `${who} asked for your review`, quote: item.body };
    case "execution_ready":
      return { text: "Ready for review", quote: item.body };
    case "execution_failed":
      return { text: withoutIdentifier(item.title), quote: item.body };
    case "feedback":
      return { text: "New customer feedback", quote: "" };
    case "status":
      return item.subjectType === "issue" && / moved to /.test(item.title)
        ? { text: `${who} ${withoutIdentifier(item.title, false)}`, quote: "" }
        : { text: withoutIdentifier(item.title), quote: item.subjectType === "issue" ? "" : item.body };
    case "system":
      return { text: item.title, quote: item.body };
  }
}
function withoutIdentifier(title: string, capital = true): string {
  const rest = title.replace(/^[A-Z][A-Z0-9]{1,5}-\d+(?::| is| has)?\s+/, "");
  return capital ? rest.charAt(0).toUpperCase() + rest.slice(1) : rest;
}

export interface SnoozeChoice {
  id: string;
  title: string;
  until: Date;
}
/** Times a person would name. The evening is offered while it is still some way off. */
export function snoozeChoices(now: Date): SnoozeChoice[] {
  const at = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { id: "hours", title: "In 3 hours", until: new Date(now.getTime() + 3 * 3_600_000) },
    ...(now.getHours() < 15 ? [{ id: "evening", title: "This evening", until: at(0, 18) }] : []),
    { id: "tomorrow", title: "Tomorrow morning", until: at(1, 9) },
    ...(toMonday > 1 ? [{ id: "week", title: "Monday morning", until: at(toMonday, 9) }] : []),
  ];
}
