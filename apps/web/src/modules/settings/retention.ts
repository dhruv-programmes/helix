import type { Workspace } from "@helix/contracts";

type Retention = Workspace["settings"]["retention"];
export type RetentionKey = keyof Retention;
/** As typed: text, so that a field can be empty for a moment. */
export type RetentionDraft = Partial<Record<RetentionKey, string>>;

export const RETENTION: readonly {
  key: RetentionKey;
  id: string;
  label: string;
  help: string;
  /** Completes "… older than 30 days". */
  what: string;
  min: number;
}[] = [
  {
    key: "recordingsDays",
    id: "recordings",
    label: "Session recordings",
    help: "Replays of what a customer did before a report.",
    what: "Session recordings",
    min: 1,
  },
  {
    key: "diagnosticsDays",
    id: "diagnostics",
    label: "Diagnostics",
    help: "Console messages, network requests and errors from your applications.",
    what: "Console messages, network requests and errors",
    min: 1,
  },
  {
    key: "executionLogsDays",
    id: "logs",
    label: "Run logs",
    help: "What an agent did, step by step. The result, the diff and the review stay.",
    what: "The step-by-step logs of runs",
    min: 1,
  },
  {
    key: "auditDays",
    id: "audit-days",
    label: "Audit log",
    help: "Who changed what in this workspace.",
    what: "Audit log entries",
    min: 30,
  },
];
export const MAX_DAYS = 3650;
const DAY = 24 * 3600_000;

/** The number that was typed, or what is wrong with it. */
export function parseDays(text: string, min: number): number | string {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return "Enter a whole number of days";
  const days = Number(value);
  if (days < min) return min === 1 ? "Keep at least 1 day" : `Keep at least ${min} days`;
  return days > MAX_DAYS ? `Keep at most ${MAX_DAYS} days, which is 10 years` : days;
}

export interface RetentionReview {
  /** Only what differs from what is saved. */
  changes: Partial<Retention>;
  errors: Partial<Record<RetentionKey, string>>;
  /** What will be deleted, and from which day backwards. */
  deletes: { key: RetentionKey; what: string; days: number; before: Date }[];
  isDirty: boolean;
}
export function reviewRetention(saved: Retention, draft: RetentionDraft, now: number): RetentionReview {
  const review: RetentionReview = { changes: {}, errors: {}, deletes: [], isDirty: false };
  for (const { key, what, min } of RETENTION) {
    const text = draft[key];
    if (text === undefined || text.trim() === String(saved[key])) continue;
    review.isDirty = true;
    const days = parseDays(text, min);
    if (typeof days === "string") review.errors[key] = days;
    else if (days !== saved[key]) {
      review.changes[key] = days;
      if (days < saved[key]) review.deletes.push({ key, what, days, before: new Date(now - days * DAY) });
    }
  }
  return review;
}
