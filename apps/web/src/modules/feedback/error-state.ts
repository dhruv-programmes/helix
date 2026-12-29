import type { Activity, Diagnostic, EnvironmentInfo, ErrorGroup, Feedback, Issue } from "@helix/contracts";
import { isOpenStatus } from "@helix/contracts";
import { readTrace } from "./error-stack.ts";

/* What to say about an error, worked out from the records HELIX has. */

export type Standing =
  | "ignored"
  | "new" // On no issue.
  | "open" // On an issue that is still open.
  | "again" // The issue is resolved, and the error happened after that.
  | "quiet" // The issue is resolved, and the error has not been seen since.
  | "declined"; // The issue was closed without a fix.

type IssueFacts = Pick<Issue, "status" | "resolvedAt">;

export function standingOf(
  error: Pick<ErrorGroup, "ignoredAt" | "issueId" | "lastSeenAt">,
  issue: IssueFacts | undefined,
): Standing {
  if (error.ignoredAt) return "ignored";
  if (!error.issueId) return "new";
  // The issue is on its way, or gone. Nothing is claimed about it.
  if (!issue || isOpenStatus(issue.status)) return "open";
  if (issue.status !== "resolved") return "declined";
  return issue.resolvedAt !== null && error.lastSeenAt > issue.resolvedAt ? "again" : "quiet";
}

/** When an issue was resolved the last time before it was opened again. Null when it never was. */
export function resolvedBefore(history: readonly Pick<Activity, "verb" | "data" | "createdAt">[]): string | null {
  const times = history
    .filter((each) => each.verb === "issue.status_changed" && each.data.to === "resolved")
    .map((each) => each.createdAt)
    .sort();
  return times.at(-1) ?? null;
}

export interface Day {
  day: string;
  count: number;
}
/**
 * The first day after a fix on which the error was seen. Null when the days on record do not reach back to the fix,
 * because then an earlier day could be missing. The day of the fix itself counts for neither side.
 */
export function backSince(daily: readonly Day[], resolvedAt: string): string | null {
  const day = resolvedAt.slice(0, 10);
  if (!daily[0] || daily[0].day > day) return null;
  return daily.find((each) => each.day > day && each.count > 0)?.day ?? null;
}

/* ── Which reports show this error ── */

const HOUR = 60 * 60_000;

/** Reports that may hold an error, likeliest first. Only their recorded events tell for certain. */
export function candidateReports(
  error: Pick<ErrorGroup, "applicationId" | "issueId" | "firstSeenAt" | "lastSeenAt">,
  reports: readonly Feedback[],
  limit: number,
): Feedback[] {
  // A report is sent a little after the error it is about.
  const from = Date.parse(error.firstSeenAt);
  const to = Date.parse(error.lastSeenAt) + HOUR;
  const score = (report: Feedback) =>
    (report.issueId !== null && report.issueId === error.issueId ? 2 : 0) + (report.recordingId ? 1 : 0);
  return reports
    .filter((report) => {
      const at = Date.parse(report.createdAt);
      return report.applicationId === error.applicationId && report.errorCount > 0 && at >= from && at <= to;
    })
    .sort((a, b) => score(b) - score(a) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** A path that is the same in every release: the API leaves the hash out of file names when it names a place. */
const withoutHash = (path: string) => path.replace(/[.-](?:[0-9a-f]{8,}|(?=[\w-]*[0-9A-Z])[\w-]{8})(?=\.\w)/g, "");

/** Whether an event in a report is this error: the same first line, thrown at the same place. */
export function isSameError(item: Diagnostic, error: Pick<ErrorGroup, "title" | "culprit">): boolean {
  if (item.kind !== "exception") return false;
  const line = item.message.split("\n", 1)[0] ?? "";
  const title = error.title.endsWith("…") ? error.title.slice(0, -1) : error.title;
  if (error.title.endsWith("…") ? !line.startsWith(title) : line !== title) return false;
  if (!error.culprit) return true;
  const stack = (item.data as { stack?: unknown } | null)?.stack;
  if (typeof stack !== "string") return false;
  return readTrace(stack).frames.some(
    ({ name, path }) => path !== null && error.culprit?.startsWith(`${name ?? "?"} (${withoutHash(path)}`),
  );
}

/* ── Where it happens ── */

export interface Tally {
  value: string;
  count: number;
}
/** How often each value occurs, most frequent first. What an application did not send is left out, not guessed. */
export function tally(infos: readonly EnvironmentInfo[], field: keyof EnvironmentInfo): Tally[] {
  const counts = new Map<string, number>();
  for (const info of infos) {
    const value = info[field];
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}
