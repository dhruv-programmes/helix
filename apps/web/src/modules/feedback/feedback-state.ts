import { excerpt, type Feedback, type Issue, isOpenStatus } from "@helix/contracts";

/** What became of a report, from the reporter's side: are they still waiting, and do they know the answer? */
export type Outcome =
  | "new" // Nobody has decided anything yet.
  | "waiting" // On an issue that is still open.
  | "fixed" // The issue is resolved and the reporter has not been told since.
  | "told" // Resolved, and told after that.
  | "declined" // The issue was closed without a fix.
  | "dismissed"; // Read, no issue.

type IssueFacts = Pick<Issue, "id" | "status" | "resolvedAt" | "duplicateOfId">;

/** The issue that decides the outcome. Work on a duplicate happens on the original, however long the chain is. */
export function decidingIssue<I extends IssueFacts>(
  issue: I | undefined,
  get: (id: string) => I | undefined,
): I | undefined {
  const seen = new Set<string>();
  let current = issue;
  while (current?.duplicateOfId && !seen.has(current.id)) {
    seen.add(current.id);
    const original = get(current.duplicateOfId);
    if (!original) break;
    current = original;
  }
  return current;
}

/** `issue` is the deciding issue. Undefined while it is being created, or when it is too old to be in memory. */
export function outcomeOf(
  item: Pick<Feedback, "status" | "issueId" | "notifiedAt">,
  issue: IssueFacts | undefined,
): Outcome {
  if (item.status === "dismissed") return "dismissed";
  if (item.status === "new") return "new";
  if (!issue || isOpenStatus(issue.status)) return "waiting";
  if (issue.status !== "resolved") return "declined";
  // Progress may have been reported before the fix. That does not count as knowing about the fix.
  const knows = item.notifiedAt !== null && (issue.resolvedAt === null || item.notifiedAt >= issue.resolvedAt);
  return knows ? "told" : "fixed";
}

export const TABS = ["new", "linked", "fixed", "closed", "all", "errors"] as const;
export type Tab = (typeof TABS)[number];
export const isTab = (value: string | null): value is Tab => (TABS as readonly string[]).includes(value ?? "");

/** Every report is in exactly one of new, linked, fixed and closed. Without a known sender there is nobody to tell. */
export function tabOf(outcome: Outcome, hasCustomer: boolean): Exclude<Tab, "all" | "errors"> {
  if (outcome === "new") return "new";
  if (outcome === "waiting") return "linked";
  return outcome === "fixed" && hasCustomer ? "fixed" : "closed";
}

export const DAY = 24 * 60 * 60_000;

/** Where to go after the open report left the list: the one that took its place, or the last one. */
export function nextAfter(before: readonly string[], after: readonly string[], gone: string): string | null {
  const at = before.indexOf(gone);
  if (at < 0 || after.includes(gone)) return null;
  const left = new Set(after);
  return (
    before.slice(at + 1).find((id) => left.has(id)) ??
    before.slice(0, at).findLast((id) => left.has(id)) ??
    after[0] ??
    null
  );
}

/* ── The same problem? ── */

export interface Similar {
  issues: readonly { issueId: string; score: number; reason: string }[];
  feedback: readonly { feedbackId: string; score: number; reason: string }[];
}
export interface Candidate {
  issueId: string;
  score: number;
  /** The words of the server, when the issue itself matched. */
  reason: string | null;
  /** Reports on this issue that read like this one. */
  reports: string[];
}
/** From here on a match is worth proposing. Below it, reports mostly just share a common word. */
export const LIKELY = 0.4;

/**
 * Turns two lists of similar texts into a list of issues to link to. Customers and engineers describe one problem in
 * different words, so similar reports that already sit on an issue speak for that issue, sometimes better than its own
 * title does. The best single match counts fully, every further one a little.
 */
export function rankMatches(
  similar: Similar,
  issueOf: (feedbackId: string) => string | null | undefined,
): { candidates: Candidate[]; loose: { feedbackId: string; score: number }[] } {
  const found = new Map<string, { scores: number[]; reason: string | null; reports: string[] }>();
  const entry = (issueId: string) => {
    const known = found.get(issueId) ?? { scores: [], reason: null, reports: [] };
    found.set(issueId, known);
    return known;
  };
  for (const { issueId, score, reason } of similar.issues) {
    const candidate = entry(issueId);
    candidate.scores.push(score);
    candidate.reason = reason;
  }
  const loose: { feedbackId: string; score: number }[] = [];
  for (const { feedbackId, score } of similar.feedback) {
    const issueId = issueOf(feedbackId);
    if (issueId === undefined) continue; // Not in memory, so there is nothing to show.
    if (issueId === null) loose.push({ feedbackId, score });
    else {
      const candidate = entry(issueId);
      candidate.scores.push(score);
      candidate.reports.push(feedbackId);
    }
  }
  const candidates = [...found].map(([issueId, { scores, reason, reports }]) => {
    const best = Math.max(...scores);
    const rest = scores.reduce((sum, score) => sum + score, 0) - best;
    return { issueId, score: Math.min(1, best + 0.35 * rest), reason, reports };
  });
  return { candidates: candidates.sort((a, b) => b.score - a.score), loose };
}

/* ── Recording by hand ── */

/** The title the server will give a text, so a new row does not change its name a moment later. */
export function titleFrom(body: string): string {
  const line = body.trim().split(/\r?\n/, 1)[0] ?? "";
  const sentence = /^(.{12,}?)[.!?](?=\s|$)/.exec(line)?.[1] ?? line;
  return excerpt(sentence, 90) || excerpt(body, 90) || "Feedback";
}

/* ── Telling people ── */

export interface Audience {
  /** Will get an email. */
  reachable: string[];
  /** Known, but without an address. */
  noAddress: string[];
  /** Nobody knows who sent these. */
  anonymous: string[];
  /** How many emails that is: one per address, however many reports it sent. */
  people: number;
}
export function audienceOf(
  items: readonly Pick<Feedback, "id" | "customerId">[],
  emailOf: (customerId: string) => string | null | undefined,
): Audience {
  const audience: Audience = { reachable: [], noAddress: [], anonymous: [], people: 0 };
  const addresses = new Set<string>();
  for (const { id, customerId } of items) {
    const email = customerId === null ? undefined : emailOf(customerId);
    if (customerId === null) audience.anonymous.push(id);
    else if (!email) audience.noAddress.push(id);
    else {
      audience.reachable.push(id);
      addresses.add(email.toLowerCase());
    }
  }
  return { ...audience, people: addresses.size };
}
