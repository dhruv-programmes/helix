import {
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type EvidenceStatus,
  type Execution,
  openChecks,
  type Verification,
} from "@helix/contracts";

/** One level of evidence, with the record that counts and the ones before it. Levels never fill in for each other. */
export interface LevelProof {
  level: EvidenceLevel;
  status: EvidenceStatus | null;
  latest: Verification | null;
  /** The newest word of somebody else who checks the same level, such as GitHub. It neither counts for less nor is old. */
  beside: Verification[];
  /** Newest first. */
  earlier: Verification[];
}

type Proposal = Pick<Execution, "evidence" | "headSha" | "filesChanged">;

/** It says something about code, but not about the commit now proposed. */
const isOutdated = (record: Verification, headSha: string | null) =>
  record.level !== "agent_report" &&
  (record.status === "stale" ||
    (record.status === "passed" && record.headSha !== null && headSha !== null && record.headSha !== headSha));

export function proofOf(run: Proposal, records: readonly Verification[]): LevelProof[] {
  return EVIDENCE_LEVELS.map((level) => {
    const newestFirst = records.filter((record) => record.level === level).reverse();
    // HELIX and GitHub both report here. As on the server, neither overrules the other and the worse answer counts.
    const current =
      level === "independent"
        ? newestFirst.filter((r, i) => newestFirst.findIndex((other) => other.source === r.source) === i)
        : newestFirst.slice(0, 1);
    const latest = current.find((record) => record.status === run.evidence[level]) ?? current[0] ?? null;
    const status = latest ? (isOutdated(latest, run.headSha) ? "stale" : latest.status) : (run.evidence[level] ?? null);
    const beside = current.filter((record) => record !== latest);
    return { level, status, latest, beside, earlier: newestFirst.filter((record) => !current.includes(record)) };
  });
}

function question(level: "automated_tests" | "independent", status: EvidenceStatus | null | undefined): string {
  const name = level === "automated_tests" ? "Automated tests" : "Checks in a clean checkout";
  switch (status) {
    case "failed":
      return `${name} failed`;
    case "stale":
      return `${name} ran on an older commit`;
    case "skipped":
      return `${name} were skipped`;
    case "pending":
    case "running":
      return `${name} have not finished`;
    default:
      return `${name} did not run`;
  }
}
/**
 * What HELIX's own checks leave open about a proposal, in words a reviewer has to accept before approving anyway.
 * Empty when they leave nothing open, by the same rule as the server's, or when nothing changed. `records` come oldest
 * first, as the server sends them. Before they are loaded, an interrupted check counts as open.
 */
export function openQuestions(run: Proposal, records: readonly Verification[] = []): string[] {
  if (run.filesChanged === 0) return [];
  return openChecks(run, [...records].reverse()).map((level) => question(level, run.evidence[level]));
}

/** The tab someone lands on: watching while it runs, judging once there is something to judge. */
export type RunTab = "evidence" | "changes" | "log" | "brief";
export const RUN_TABS: readonly RunTab[] = ["evidence", "changes", "log", "brief"];
export const firstTab = (run: Pick<Execution, "state">): RunTab =>
  run.state === "ready" || run.state === "completed" ? "evidence" : run.state === "queued" ? "brief" : "log";

/** Working time so far, or in total. Null before it started. */
export function runTime(run: Pick<Execution, "startedAt" | "finishedAt">, now: number): number | null {
  if (!run.startedAt) return null;
  return Math.max(0, (run.finishedAt ? Date.parse(run.finishedAt) : now) - Date.parse(run.startedAt));
}
