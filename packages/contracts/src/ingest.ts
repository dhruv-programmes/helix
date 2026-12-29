import { z } from "zod";
import { environmentInfoSchema, widgetConfigSchema } from "./entities.ts";
import { diagnosticKindSchema, feedbackKindSchema } from "./enums.ts";

/**
 * Widget ingest, under /ingest/v1. Authentication: `X-Helix-Key: <application ingest key>`.
 * The key is public, so these routes only accept data: they never return workspace content, they check
 * the origin allowlist, they are rate limited per key and address, and they cap every size.
 *
 *   GET  /ingest/v1/config                 -> widgetPublicConfigSchema
 *   POST /ingest/v1/feedback  (multipart)  -> { id }   parts: `payload` JSON (feedbackSubmissionSchema),
 *                                             `screenshot` (png/webp/jpeg), `file` x0-5,
 *                                             `recording` gzip JSON array of rrweb events
 *   POST /ingest/v1/errors                 -> { accepted } exceptionBatchSchema
 */
export const INGEST_PREFIX = "/ingest/v1";
export const INGEST_KEY_HEADER = "x-helix-key";
export const INGEST_LIMITS = {
  screenshotBytes: 8 * 1024 * 1024,
  fileBytes: 10 * 1024 * 1024,
  files: 5,
  recordingBytes: 12 * 1024 * 1024,
  payloadBytes: 1024 * 1024,
  diagnostics: 500,
} as const;

export const widgetPublicConfigSchema = z.object({
  application: z.string(),
  config: widgetConfigSchema.omit({ allowedOrigins: true }),
});

export const capturedDiagnosticSchema = z.object({
  kind: diagnosticKindSchema,
  level: z.enum(["debug", "info", "warn", "error"]),
  message: z.string().max(4000),
  data: z.record(z.string(), z.unknown()),
  /** Unix milliseconds. */
  at: z.number(),
});
export type CapturedDiagnostic = z.infer<typeof capturedDiagnosticSchema>;

export const feedbackSubmissionSchema = z.object({
  /** Client-generated, so a retried submission is stored once. */
  submissionId: z.string().min(8).max(64),
  kind: feedbackKindSchema,
  message: z.string().trim().min(1).max(20_000),
  user: z
    .object({
      externalId: z.string().max(200).nullable(),
      name: z.string().max(200).nullable(),
      email: z.string().max(320).nullable(),
      company: z.string().max(200).nullable(),
      plan: z.string().max(80).nullable(),
    })
    .nullable(),
  environment: environmentInfoSchema,
  customFields: z.record(z.string(), z.union([z.string().max(2000), z.boolean()])),
  diagnostics: z.array(capturedDiagnosticSchema).max(INGEST_LIMITS.diagnostics),
  recording: z.object({ startedAt: z.number(), durationMs: z.number().int().nonnegative() }).nullable(),
  /** The person ticked the box to include a recording, or recording is set to "always" and the notice was shown. */
  recordingConsent: z.boolean(),
});
export type FeedbackSubmission = z.infer<typeof feedbackSubmissionSchema>;

export const capturedExceptionSchema = z.object({
  type: z.string().max(200),
  message: z.string().max(4000),
  stack: z.string().max(20_000).nullable(),
  at: z.number(),
  handled: z.boolean(),
  environment: environmentInfoSchema,
  extra: z.record(z.string(), z.unknown()),
});
export const exceptionBatchSchema = z.object({ exceptions: z.array(capturedExceptionSchema).min(1).max(50) });
export type CapturedException = z.infer<typeof capturedExceptionSchema>;
