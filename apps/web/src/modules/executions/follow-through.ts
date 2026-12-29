import {
  type Activity,
  type Comment,
  type Execution,
  type MergeProblem,
  mergeProblemSchema,
  type PullRequest,
} from "@helix/contracts";
import { quoteFor, shellOf } from "./start-commands.ts";

/** A step after approval that did not work, in the runner's or GitHub's own words. */
export interface Failure {
  at: string;
  detail: string;
  problem: MergeProblem | null;
}

const PUSHED = "execution.branch_pushed";
const NOT_DELIVERED = ["execution.push_failed", "pull_request.open_failed"];

const newest = (items: readonly Activity[], verbs: readonly string[]) =>
  items.filter(({ verb }) => verbs.includes(verb)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

function toFailure({ createdAt, data }: Activity): Failure {
  const { detail, problem } = (data ?? {}) as { detail?: unknown; problem?: unknown };
  return {
    at: createdAt,
    detail: typeof detail === "string" ? detail : "",
    problem: mergeProblemSchema.safeParse(problem).data ?? null,
  };
}

/** Why the last attempt to merge did not work. Only means something while the pull request is still open. */
export function lastMergeFailure(items: readonly Activity[]): Failure | null {
  const last = newest(items, ["pull_request.merge_failed"]);
  return last ? toFailure(last) : null;
}

/** Why an approved commit is not a pull request yet. A push that worked since then settles an earlier one that did not. */
export function lastDeliveryFailure(items: readonly Activity[]): Failure | null {
  const last = newest(items, [...NOT_DELIVERED, PUSHED]);
  return last && last.verb !== PUSHED ? toFailure(last) : null;
}

/**
 * Merges by hand in the folder that has the base branch checked out. Works from any folder, in PowerShell for a Windows
 * path and in sh for any other. Neither replaces or runs anything in a folder name.
 */
export function mergeCommand(path: string, branch: string): string {
  const shell = shellOf(path);
  return `git -C ${quoteFor(shell, path)} merge ${quoteFor(shell, branch)}`;
}

/** What to tell an agent that should bring an approved change onto a base branch that has moved on. */
export const afterConflict = (
  run: Pick<Execution, "number">,
  pr: Pick<PullRequest, "headBranch" | "headSha" | "baseBranch">,
): string =>
  `Run ${run.number} made a change that was approved, but it conflicts with ${pr.baseBranch}, which has moved on since. Make the same change again on top of the current ${pr.baseBranch}, and keep what was changed there in the meantime. The approved change is on the branch ${pr.headBranch}${pr.headSha ? `, commit ${pr.headSha.slice(0, 10)}` : ""}. That branch is in your checkout, so read it with git.`;

/** Open comments on lines of the change. HELIX puts exactly these in the brief of an agent that goes back in. */
export const countLineComments = (comments: readonly Comment[] | undefined): number =>
  (comments ?? []).filter((comment) => comment.anchor !== null && comment.resolvedAt === null).length;
