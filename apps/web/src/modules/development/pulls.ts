import type { Execution, Integration, PullRequest, Repository } from "@helix/contracts";

export type PullTab = "review" | "open" | "merged" | "all";
export const TAB_TEST: Record<PullTab, (pr: PullRequest) => boolean> = {
  // The same rule as the number beside Development in the sidebar.
  review: (pr) => pr.state === "open" && pr.review === null,
  open: (pr) => pr.state === "open" || pr.state === "draft",
  merged: (pr) => pr.state === "merged",
  all: () => true,
};

const STEPS = [
  { key: "review", label: "Waiting for a review", has: TAB_TEST.review },
  { key: "ready", label: "Approved, ready to merge", has: (pr) => pr.review === "approved" && !pr.mergeRequestedAt },
  { key: "merging", label: "Waiting for a runner to merge", has: (pr) => pr.review === "approved" },
  { key: "changes", label: "Changes requested", has: (pr) => pr.review === "changes_requested" },
  { key: "rejected", label: "Rejected", has: (pr) => pr.review === "rejected" },
] as const satisfies { key: string; label: string; has: (pr: PullRequest) => boolean }[];

const newest = (at: (pr: PullRequest) => string) => (a: PullRequest, b: PullRequest) =>
  at(b).localeCompare(at(a)) || b.number - a.number;

/** Open pull requests by what has to happen next. Everything else is a history, newest first. */
export function groupPulls(
  pulls: readonly PullRequest[],
  tab: PullTab,
): { key: string; label: string; items: PullRequest[] }[] {
  if (tab === "merged")
    return [{ key: "merged", label: "Merged", items: [...pulls].sort(newest((pr) => pr.mergedAt ?? pr.updatedAt)) }];
  const sorted = [...pulls].sort(newest((pr) => pr.updatedAt));
  if (tab !== "open") return [{ key: tab, label: "Pull requests", items: sorted }];
  const drafts = sorted.filter((pr) => pr.state === "draft");
  const groups = STEPS.map(({ key, label }) => ({
    key: key as string,
    label: label as string,
    items: [] as PullRequest[],
  }));
  for (const pr of sorted) {
    if (pr.state === "draft") continue;
    groups[STEPS.findIndex((step) => step.has(pr))]?.items.push(pr);
  }
  return [...groups, { key: "drafts", label: "Drafts", items: drafts }].filter((group) => group.items.length > 0);
}

/* ── Repositories ── */

const WEEK = 7 * 86_400_000;
/** Runs started, and pull requests opened and merged, per week. The last value is the current week so far. */
export function weeklyActivity(
  runs: readonly Pick<Execution, "createdAt">[],
  pulls: readonly Pick<PullRequest, "createdAt" | "mergedAt">[],
  weeks: number,
  now: number,
): number[] {
  const result = Array.from({ length: weeks }, () => 0);
  const count = (iso: string | null) => {
    if (!iso) return;
    const age = Math.floor((now - Date.parse(iso)) / WEEK);
    const at = weeks - 1 - age;
    if (at >= 0 && at < weeks) result[at] = (result[at] ?? 0) + 1;
  };
  for (const run of runs) count(run.createdAt);
  for (const pr of pulls) {
    count(pr.createdAt);
    count(pr.mergedAt);
  }
  return result;
}

export interface Problem {
  text: string;
  /** Where it is fixed. */
  at: "repository" | "integrations";
}
/** What keeps HELIX from doing its part for a repository. Only what is known, never a guess. */
export function repositoryProblems(
  repository: Pick<Repository, "provider" | "config">,
  gitHub: Pick<Integration, "status" | "lastError"> | undefined,
): Problem[] {
  const problems: Problem[] = [];
  if (repository.provider === "github") {
    if (!gitHub || gitHub.status === "disabled")
      problems.push({
        text: "GitHub is not connected, so pull requests cannot be opened or merged",
        at: "integrations",
      });
    else if (gitHub.status === "error")
      problems.push({ text: `GitHub refuses the connection. ${gitHub.lastError ?? ""}`.trim(), at: "integrations" });
  }
  const { testCommand, lintCommand, buildCommand, browserCommand } = repository.config;
  if (!testCommand && !lintCommand && !buildCommand && !browserCommand)
    problems.push({ text: "No checks are set, so HELIX cannot verify what agents change", at: "repository" });
  else if (!testCommand) problems.push({ text: "No test command, so changes are never tested", at: "repository" });
  return problems;
}
