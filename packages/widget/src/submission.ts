import type { CapturedDiagnostic, EnvironmentInfo, FeedbackKind, FeedbackSubmission } from "@helix/contracts";
import { INGEST_LIMITS } from "./constants.ts";
import { clip, toPlain } from "./redact.ts";
import type { HelixUser } from "./types.ts";

export interface SubmissionInput {
  submissionId: string;
  kind: FeedbackKind;
  message: string;
  user: HelixUser | null;
  /** Typed into the form. Wins over the address the site knows. */
  email: string;
  environment: EnvironmentInfo;
  customFields: Record<string, string | boolean>;
  diagnostics: readonly CapturedDiagnostic[];
  recording: { startedAt: number; durationMs: number } | null;
}

const text = (value: unknown, max: number): string | null => {
  const trimmed = value === undefined || value === null ? "" : String(value).trim();
  return trimmed ? clip(trimmed, max) : null;
};

export function toContractUser(user: HelixUser | null, email: string): FeedbackSubmission["user"] {
  const out = {
    externalId: text(user?.id, 200),
    name: text(user?.name, 200),
    email: text(email, 320) ?? text(user?.email, 320),
    company: text(user?.company, 200),
    plan: text(user?.plan, 80),
  };
  return Object.values(out).some(Boolean) ? out : null;
}

/** Facts from addContext travel as one diagnostic entry, so they are listed and removable like the rest. */
export function contextDiagnostic(context: Record<string, unknown>): CapturedDiagnostic | null {
  if (Object.keys(context).length === 0) return null;
  const data = toPlain(context) as Record<string, unknown>;
  return { kind: "console", level: "info", message: "Details added by the site", data, at: Date.now() };
}

const byteLength = (value: string) => new TextEncoder().encode(value).length;

/** Builds the JSON part of a report. Drops the oldest diagnostics first when it would be too large. */
export function buildSubmission(input: SubmissionInput): FeedbackSubmission {
  const payload: FeedbackSubmission = {
    submissionId: input.submissionId,
    kind: input.kind,
    message: clip(input.message.trim(), 20_000),
    user: toContractUser(input.user, input.email),
    environment: input.environment,
    customFields: input.customFields,
    diagnostics: input.diagnostics.slice(-INGEST_LIMITS.diagnostics),
    recording: input.recording,
    recordingConsent: input.recording !== null,
  };
  const room = INGEST_LIMITS.payloadBytes * 0.9;
  while (payload.diagnostics.length > 0 && byteLength(JSON.stringify(payload)) > room) {
    payload.diagnostics = payload.diagnostics.slice(Math.ceil(payload.diagnostics.length / 4));
  }
  return payload;
}

export function createSubmissionId(): string {
  // crypto.randomUUID only exists on https pages; getRandomValues works everywhere.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
