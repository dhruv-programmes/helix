import type { Execution, PullRequest, Runner, Verification } from "@helix/contracts";

/**
 * Whether a pull request can be merged now, and what stands in the way. The server decides in the end; these are the
 * same rules, so nobody presses a button that can only fail.
 */
export type MergeStep =
  | { kind: "done" }
  /** A runner was asked to merge. Nothing has changed in the repository until it reports back. */
  | { kind: "waiting"; since: string; runner: string | null; online: boolean }
  | { kind: "blocked"; reason: string; next: "review" | "run" | "send_back" | "ready" | "github" | "none" }
  | { kind: "ready"; warnings: string[] };

const NAMES = new Intl.ListFormat("en", { type: "conjunction" });

/** Why the commit is not approved, and where somebody can decide about it. */
function unapproved(
  pr: PullRequest,
  run: Pick<Execution, "number" | "state" | "headSha"> | undefined,
): Pick<Extract<MergeStep, { kind: "blocked" }>, "reason" | "next"> {
  const onGitHub = pr.provider === "github";
  // A finished run has nothing left to decide, and one about another commit says nothing about this one.
  const canReviewHere = run?.state === "ready" && run.headSha === pr.headSha;
  if (pr.review === "changes_requested") {
    // Pull requests that were loaded by an older version do not say who.
    const names = pr.changesRequestedBy ?? [];
    return {
      reason:
        names.length > 0 ? `${NAMES.format(names)} asked for changes on GitHub.` : "A reviewer asked for changes.",
      next: canReviewHere ? "review" : onGitHub ? (run ? "send_back" : "github") : run ? "run" : "none",
    };
  }
  const reason = pr.review === "rejected" ? "A reviewer rejected this change." : "Nobody has approved this commit yet.";
  if (canReviewHere) return { reason, next: "review" };
  if (!onGitHub) return { reason, next: run ? "run" : "none" };
  const why =
    run && run.headSha !== pr.headSha
      ? `It is not from run ${run.number}, so review it on GitHub.`
      : "Review it on GitHub.";
  return { reason: `${reason} ${why}`, next: "github" };
}

/**
 * Whether a check of HELIX itself failed. GitHub's results are kept under the same level as the clean checkout, so only
 * the records tell whose failure it is. Until they are loaded, one that GitHub reports too is taken for GitHub's.
 */
function failedInHelix(
  pr: PullRequest,
  { evidence }: Pick<Execution, "evidence">,
  records: readonly Pick<Verification, "level" | "source" | "status">[] | undefined,
): boolean {
  if (evidence.automated_tests === "failed") return true;
  if (evidence.independent !== "failed") return false;
  if (records) return records.findLast((r) => r.level === "independent" && r.source === "runner")?.status === "failed";
  return pr.provider !== "github" || pr.checks !== "failed";
}

export function mergeStep(
  pr: PullRequest,
  run: Pick<Execution, "number" | "state" | "headSha" | "runnerId" | "evidence"> | undefined,
  runner: Pick<Runner, "name" | "online"> | undefined,
  /** From `mergedSince`. */
  newer: readonly number[] = [],
  /** What was recorded about the run, oldest first. */
  records?: readonly Pick<Verification, "level" | "source" | "status">[],
): MergeStep {
  const onGitHub = pr.provider === "github";
  if (pr.state === "merged") return { kind: "done" };
  if (pr.state === "closed")
    return {
      kind: "blocked",
      reason: onGitHub ? "Closed without merging. Reopen it on GitHub to merge it." : "Closed without merging.",
      next: onGitHub ? "github" : "none",
    };
  if (!onGitHub && pr.mergeRequestedAt)
    return {
      kind: "waiting",
      since: pr.mergeRequestedAt,
      runner: runner?.name ?? null,
      online: runner?.online ?? false,
    };
  if (pr.state === "draft")
    return {
      kind: "blocked",
      reason: onGitHub
        ? "This is a draft. Mark it as ready for review on GitHub first."
        : "This is a draft. Mark it as ready when it can be merged.",
      next: onGitHub ? "github" : "ready",
    };
  if (pr.review !== "approved") return { kind: "blocked", ...unapproved(pr, run) };
  if (!pr.headSha) return { kind: "blocked", reason: "HELIX does not know which commit to merge.", next: "none" };
  if (!onGitHub && !run)
    return {
      kind: "blocked",
      reason: "The run that made these commits is gone, so no runner can merge them.",
      next: "none",
    };
  if (!onGitHub && !runner)
    return {
      kind: "blocked",
      reason: `The runner that holds these commits was removed. Merge ${pr.headBranch} yourself, in the repository.`,
      next: "none",
    };
  const warnings: string[] = [];
  if (run) {
    const { automated_tests: tests, independent: clean } = run.evidence;
    if (failedInHelix(pr, run, records)) warnings.push("HELIX's own checks failed on this change");
    else if ([tests, clean].some((status) => status === "running" || status === "pending"))
      warnings.push("HELIX's own checks have not finished");
    else if (tests !== "passed" && clean !== "passed") warnings.push("HELIX's own checks did not run on this change");
  }
  if (!onGitHub && newer.length > 0)
    warnings.push(
      `${pr.baseBranch} has changed since this was checked (${NAMES.format(newer.map((number) => `#${number}`))} ${newer.length === 1 ? "was" : "were"} merged), and HELIX has not tested the two together`,
    );
  // Somebody approved the current commit in HELIX after that, which counts, but whoever merges should know.
  const asked = onGitHub ? (pr.changesRequestedBy ?? []) : [];
  if (asked.length > 0)
    warnings.push(
      `${NAMES.format(asked)} asked for changes on GitHub and ${asked.length === 1 ? "has" : "have"} not approved since`,
    );
  if (onGitHub && pr.checks === "failed") warnings.push("checks on GitHub failed");
  if (onGitHub && (pr.checks === "running" || pr.checks === "pending"))
    warnings.push("checks on GitHub have not finished");
  if (runner && !onGitHub && !runner.online)
    warnings.push(`${runner.name} is offline, so the merge waits until it connects`);
  return { kind: "ready", warnings };
}

/**
 * When the commit this run is based on was taken from its branch. A follow-up goes on from the commits of the run before
 * it, on the same base, so what was merged since that first run is news to it as well.
 */
export function basedSince(
  run: Pick<Execution, "id" | "startedAt" | "baseSha" | "previousExecutionId"> | undefined,
  find: (id: string) => Pick<Execution, "id" | "startedAt" | "baseSha" | "previousExecutionId"> | undefined,
): string | null {
  let first = run;
  const seen = new Set<string>();
  while (first?.previousExecutionId && first.baseSha && !seen.has(first.id)) {
    seen.add(first.id);
    const before = find(first.previousExecutionId);
    if (!before?.startedAt || before.baseSha !== first.baseSha) break;
    first = before;
  }
  return first?.startedAt ?? null;
}

/**
 * Pull requests that reached the same branch after this run took its copy of it, newest first. The checks have not seen
 * them. Commits that somebody made without HELIX are not among them: only the runner's machine knows of those.
 */
export function mergedSince(
  pr: PullRequest,
  /** From `basedSince`. */
  since: string | null,
  all: readonly PullRequest[],
): number[] {
  if (!since) return [];
  return all
    .filter(
      (other) =>
        other.id !== pr.id &&
        other.repositoryId === pr.repositoryId &&
        other.baseBranch === pr.baseBranch &&
        other.mergedAt !== null &&
        Date.parse(other.mergedAt) > Date.parse(since),
    )
    .map(({ number }) => number)
    .sort((a, b) => b - a)
    .slice(0, 3);
}

export const METHODS = {
  squash: { label: "Squash and merge", about: "All commits become one", how: "with all its changes as one commit" },
  merge: {
    label: "Merge with a merge commit",
    about: "Every commit stays in the history",
    how: "and keeps every commit",
  },
} as const;
export type Method = keyof typeof METHODS;

const STORAGE = "helix:merge-method";
export function readMethod(): Method {
  try {
    return localStorage.getItem(STORAGE) === "merge" ? "merge" : "squash";
  } catch {
    return "squash";
  }
}
export function rememberMethod(method: Method): void {
  try {
    localStorage.setItem(STORAGE, method);
  } catch {
    // Without storage the choice lasts until the page is closed.
  }
}
