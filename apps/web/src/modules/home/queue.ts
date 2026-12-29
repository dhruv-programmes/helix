import {
  type Execution,
  type ExecutionState,
  type Feedback,
  type Issue,
  isActiveExecution,
  isOpenStatus,
  type Notification,
  type ObjectRef,
  PRIORITIES,
  type PullRequest,
} from "@helix/contracts";

/* What needs a person, worked out from the records in memory. Plain functions, so the rules can be tested. */

export interface QueueItem {
  ref: ObjectRef;
  /** review: someone has to look at the change. merge: approved, and still not merged. */
  kind: "review" | "merge";
  run: Execution | undefined;
  pr: PullRequest | undefined;
  issue: Issue | undefined;
  /** Waiting since. */
  since: string;
}

const urgency = (issue: Issue | undefined) =>
  issue ? PRIORITIES.indexOf(issue.priority) - (issue.severity === "critical" ? 1 : 0) : PRIORITIES.length;

/**
 * Runs that handed in work and open pull requests, once each: a pull request made by a run that is waiting is part of
 * that run. Drafts and changes sent back wait for their author, so they are not here. The most urgent issue comes
 * first, then whatever has waited longest.
 */
export function reviewQueue(
  runs: readonly Execution[],
  pulls: readonly PullRequest[],
  issueOf: (id: string | null) => Issue | undefined,
): QueueItem[] {
  const byId = new Map(pulls.map((pr) => [pr.id, pr]));
  const covered = new Set<string>();
  const items: QueueItem[] = [];
  for (const run of runs) {
    if (run.state !== "ready") continue;
    const pr = run.pullRequestId ? byId.get(run.pullRequestId) : undefined;
    if (pr) covered.add(pr.id);
    items.push({
      ref: { type: "execution", id: run.id },
      kind: "review",
      run,
      pr,
      issue: issueOf(run.issueId),
      since: run.finishedAt ?? run.updatedAt,
    });
  }
  const runOf = new Map(runs.flatMap((run) => (run.pullRequestId ? [[run.pullRequestId, run] as const] : [])));
  for (const pr of pulls) {
    if (pr.state !== "open" || covered.has(pr.id)) continue;
    if (pr.review !== null && pr.review !== "approved") continue;
    items.push({
      ref: { type: "pull_request", id: pr.id },
      kind: pr.review === "approved" ? "merge" : "review",
      run: runOf.get(pr.id),
      pr,
      issue: issueOf(pr.issueId),
      since: pr.updatedAt,
    });
  }
  return items.sort((a, b) => urgency(a.issue) - urgency(b.issue) || a.since.localeCompare(b.since));
}

/** Open issues that are urgent or critical. Those that are both come first. */
export function pressingIssues(issues: readonly Issue[]): Issue[] {
  const weight = (issue: Issue) => (issue.priority === "urgent" ? 1 : 0) + (issue.severity === "critical" ? 1 : 0);
  return issues
    .filter((issue) => isOpenStatus(issue.status) && weight(issue) > 0)
    .sort((a, b) => weight(b) - weight(a) || urgency(a) - urgency(b) || b.updatedAt.localeCompare(a.updatedAt));
}

const LIVE_ORDER: ExecutionState[] = ["running", "verifying", "preparing", "paused", "queued"];
export function activeRuns(runs: readonly Execution[]): Execution[] {
  return runs
    .filter((run) => isActiveExecution(run.state))
    .sort((a, b) => LIVE_ORDER.indexOf(a.state) - LIVE_ORDER.indexOf(b.state) || b.number - a.number);
}

/** Failures nobody has dealt with: the last run of an issue that is still open. A newer run or a fix settles it. */
export function unsettledFailures(
  runs: readonly Execution[],
  issueOf: (id: string | null) => Issue | undefined,
): Execution[] {
  const latest = new Map<string, Execution>();
  for (const run of runs) if (run.number > (latest.get(run.issueId)?.number ?? -1)) latest.set(run.issueId, run);
  return [...latest.values()]
    .filter((run) => {
      const issue = issueOf(run.issueId);
      return run.state === "failed" && issue !== undefined && isOpenStatus(issue.status);
    })
    .sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt));
}

export const newFeedback = (feedback: readonly Feedback[]): Feedback[] =>
  feedback.filter((item) => item.status === "new").sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const recentResolutions = (issues: readonly Issue[]): Issue[] =>
  issues
    .filter((issue) => issue.status === "resolved" && issue.resolvedAt !== null)
    .sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));

/** What someone wrote to you or gave you. Finished and failed runs have their own places on this page. */
const PERSONAL: Notification["kind"][] = ["mention", "assigned", "review_requested", "comment"];
export function personalNotifications(notifications: readonly Notification[], now: number): Notification[] {
  return notifications
    .filter(
      (item) =>
        item.readAt === null &&
        item.archivedAt === null &&
        PERSONAL.includes(item.kind) &&
        (item.snoozedUntil === null || Date.parse(item.snoozedUntil) <= now),
    )
    .sort((a, b) => PERSONAL.indexOf(a.kind) - PERSONAL.indexOf(b.kind) || b.createdAt.localeCompare(a.createdAt));
}

/** Runs dispatched on each of the last days, oldest first, today last. */
export function runsPerDay(runs: readonly Pick<Execution, "createdAt">[], days: number, now: number): number[] {
  const counts = new Array<number>(days).fill(0);
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  for (const run of runs) {
    const index = days - 1 - Math.floor((midnight - 1 - Date.parse(run.createdAt)) / 86_400_000);
    if (index >= 0 && index < days) counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts;
}
