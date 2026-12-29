import { isIPv6 } from "node:net";
import {
  type CapturedDiagnostic,
  createId,
  type EnvironmentInfo,
  exceptionBatchSchema,
  type FeedbackSubmission,
  feedbackSubmissionSchema,
  INGEST_KEY_HEADER,
  INGEST_LIMITS,
  INGEST_PREFIX,
  type WidgetConfig,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, gt, isNull, lt, or, sum } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { badRequest, forbidden, found, HelixError, unauthorized } from "../kernel/errors.ts";
import { toApplication } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { isEmail, matchCustomer } from "../services/customers.ts";
import { createFeedback } from "../services/feedback.ts";
import { groupExceptions, type RecordedException, recordExceptions } from "../services/fingerprint.ts";
import {
  type Blob,
  chunkKey,
  newAttachment,
  removeBlobs,
  type SplitRecording,
  splitRecording,
  tooLarge,
  withBlobs,
} from "../services/images.ts";
import { abandonBody, readPart } from "./files.ts";

type ApplicationRow = typeof schema.applications.$inferSelect;
declare module "fastify" {
  interface FastifyRequest {
    /** Set on widget ingest routes: the application whose public key was sent. */
    application?: ApplicationRow;
  }
}

/* ───────────── Privacy ─────────────
 * The widget cleans what it captures, but it runs on someone else's machine and can be changed. Everything below runs
 * again here, before anything is stored. Patterns have bounded lengths, because they run on hostile input.
 */

const REDACTED = "[redacted]";
const LOOSE_KEYS = "password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|credential|session[_-]?id";
const VALUE = `(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'&,;)}\\]]+)`;
const SECRETS: [RegExp, string][] = [
  [/\b((?:proxy-)?authorization|(?:set-)?cookie)(["']?\s*[:=]\s*)[^\r\n]+/gi, `$1$2${REDACTED}`],
  [/\b(bearer\s+)(?:(?=\S*\d)[\w.~+/=-]{8,}|[\w.~+/=-]{16,})/gi, `$1${REDACTED}`],
  [/(?<![\w-])eyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g, REDACTED],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|ghr|github_pat|glpat|xox[abeprs]|hlx_[a-z]+)[-_][\w-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA|AIza)[\w-]{12,}/g, REDACTED],
  [
    new RegExp(`(?<![\\w-])([\\w-]{0,40}(?:${LOOSE_KEYS})[\\w-]{0,40}(?:["']?\\s*=|["']\\s*:)\\s*)${VALUE}`, "gi"),
    `$1${REDACTED}`,
  ],
  // Without quotes, "token: x" is too often plain prose ("Unexpected token: x").
  [
    new RegExp(`(?<![\\w-])((?:password|passwd|passphrase|secret|api[_-]?key)\\s*:\\s*)${VALUE}`, "gi"),
    `$1${REDACTED}`,
  ],
  [/\b[0-9a-f]{32,}\b/gi, REDACTED],
  [/(?<![\w+=-])(?=[\w+=-]*[a-z])(?=[\w+=-]*[A-Z])(?=[\w+=-]*\d)[\w+=-]{32,}/g, REDACTED],
  [/\bdata:[\w.+-]{1,60}\/[\w.+-]{1,100}[;,][^\s"'<>()]*/gi, `data:${REDACTED}`],
];

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]);
    const doubled = i % 2 === 1 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}
/** An expiry date often follows a card number, so the usual length is tried as well: 15 digits for a 3, else 16. */
const looksLikeCard = (digits: string) =>
  passesLuhn(digits) || passesLuhn(digits.slice(0, digits.startsWith("3") ? 15 : 16));

/** Removes what looks like a credential or a card number. */
export function redact(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRETS) result = result.replace(pattern, replacement);
  return result.replace(/(?<!\d|\d\.)[2-6]\d{3}(?:[ -]?\d){9,15}(?!\d|\.\d)/g, (match) =>
    looksLikeCard(match.replace(/\D/g, "")) ? REDACTED : match,
  );
}

/** Drops the query string, the fragment and any user name, except for query parameters the team chose to keep. */
export function cleanUrl(url: string, keep: readonly string[]): string {
  const [, base = "", query = ""] = /^([^?#]*)(?:\?([^#]*))?/.exec(url) ?? [];
  const kept = query.split("&").filter((pair) => keep.includes(pair.split("=", 1)[0] ?? ""));
  const address = base.replace(/^([a-z][\w+.-]{0,30}:\/\/)[^/@]*@/i, "$1");
  return redact(kept.length > 0 ? `${address}?${kept.join("&")}` : address);
}

/** Cleans every address inside a text. A stack frame keeps its line and column, and a sentence its punctuation. */
export function cleanUrlsIn(text: string, keep: readonly string[]): string {
  const clean = (match: string) => {
    const tail = /(?::\d{1,6}){0,2}[)\]}.,;:!?]{0,3}$/.exec(match)?.[0] ?? "";
    return cleanUrl(match.slice(0, match.length - tail.length), keep) + tail;
  };
  return (
    text
      .replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"'`<>]+/gi, clean)
      // The query is optional, so that a path without one is read once and not again from each of its slashes.
      .replace(
        /(^|[\s"'`(=])(\/[^\s"'`<>()?#]*)([?#][^\s"'`<>]+)?/g,
        (match, before: string, path: string, query: string | undefined) =>
          query ? before + clean(path + query) : match,
      )
  );
}

/** Text Postgres can store: no NUL and no half of a surrogate pair, which a clipped emoji leaves behind. */
const storable = (text: string, max: number) =>
  text
    .slice(0, max)
    .replaceAll("\0", "")
    .replace(/\p{Surrogate}/gu, "\ufffd");

const cleanText = (text: string, keep: readonly string[], max = 20_000) =>
  redact(cleanUrlsIn(storable(text, max), keep));

const NEVER_STORED =
  /^(?:(?:request|response|req|res)[_-]?)?(?:headers?|body|payload|cookies?|post[_-]?data|form[_-]?data)$/i;
const SECRET_KEY = new RegExp(`${LOOSE_KEYS}|authorization`, "i");
const IS_ADDRESS = /^(?:[a-z][\w+.-]{0,30}:\/\/|\/)\S*$/i;

/** Copies captured data without headers, bodies and secrets, however deep they are. */
export function cleanData(value: unknown, keep: readonly string[], depth = 0): unknown {
  if (typeof value === "string")
    return IS_ADDRESS.test(value) ? cleanUrl(storable(value, 20_000), keep) : cleanText(value, keep);
  if (typeof value === "number") return redact(String(value)) === String(value) ? value : REDACTED;
  if (typeof value !== "object" || value === null) return value;
  if (depth >= 6) return "[too deep]";
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => cleanData(item, keep, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !NEVER_STORED.test(key))
      .slice(0, 200)
      .map(([key, item]) => [
        cleanText(key, keep, 200),
        SECRET_KEY.test(key) && item !== null ? REDACTED : cleanData(item, keep, depth + 1),
      ]),
  );
}

function cleanEnvironment(info: EnvironmentInfo, application: ApplicationRow): EnvironmentInfo {
  const keep = application.widget.privacy.keepQueryParams;
  const text = (value: string | null) => (value ? cleanText(value, keep, 300) : null);
  return {
    environment: text(info.environment) ?? application.environment,
    release: text(info.release),
    url: info.url ? cleanUrl(storable(info.url, 2000), keep) : null,
    browser: text(info.browser),
    os: text(info.os),
    device: text(info.device),
    viewport: text(info.viewport),
    locale: text(info.locale),
  };
}

/* ───────────── Access ───────────── */

/** Exact origins, and "https://*.example.com" for one or more labels in front of example.com. */
export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true;
  const value = origin.toLowerCase();
  return allowed.some((entry) => {
    const rule = entry.trim().toLowerCase().replace(/\/$/, "");
    const [scheme, domain] = rule.split("*.");
    if (domain === undefined || !scheme?.endsWith("://")) return rule === value;
    if (!value.startsWith(scheme) || !value.endsWith(`.${domain}`)) return false;
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(value.slice(scheme.length, -(domain.length + 1)));
  });
}

/* ───────────── Reading a report ───────────── */

interface UploadedFile {
  name: string;
  type: string;
  data: Buffer;
}
interface Form {
  payload: unknown;
  screenshot: UploadedFile | null;
  files: UploadedFile[];
  recording: Buffer | null;
}

/** Every part is counted while it arrives. Parts the application has switched off are read past, never kept. */
async function readForm(request: FastifyRequest, widget: WidgetConfig): Promise<Form> {
  if (!request.isMultipart()) throw badRequest("Send the report as multipart/form-data");
  const form: Form = { payload: undefined, screenshot: null, files: [], recording: null };
  const parts = request.parts({
    limits: {
      fields: 5,
      fieldSize: INGEST_LIMITS.payloadBytes,
      // Files, a screenshot, a recording, and a payload sent as a Blob.
      files: INGEST_LIMITS.files + 3,
      fileSize: Math.max(INGEST_LIMITS.fileBytes, INGEST_LIMITS.recordingBytes),
      parts: INGEST_LIMITS.files + 8,
    },
  });
  for await (const part of parts) {
    if (part.type === "field") {
      if (part.fieldname !== "payload") continue;
      if (part.valueTruncated) throw tooLarge("This report is too large to send");
      const value: unknown = part.value;
      form.payload = typeof value === "string" ? parseJson(value) : value;
    } else if (part.fieldname === "payload") {
      form.payload = parseJson((await readPart(part, INGEST_LIMITS.payloadBytes, "A report")).toString("utf8"));
    } else if (part.fieldname === "screenshot" && widget.screenshots && !form.screenshot) {
      const data = await readPart(part, INGEST_LIMITS.screenshotBytes, "A screenshot");
      form.screenshot = { name: "screenshot", type: part.mimetype, data };
    } else if (part.fieldname === "recording" && widget.recording !== "off" && !form.recording) {
      form.recording = await readPart(part, INGEST_LIMITS.recordingBytes, "A recording");
    } else if (part.fieldname === "file" && widget.attachments) {
      if (form.files.length === INGEST_LIMITS.files) throw tooLarge(`Attach up to ${INGEST_LIMITS.files} files`);
      const data = await readPart(part, INGEST_LIMITS.fileBytes, "A file");
      form.files.push({ name: part.filename, type: part.mimetype, data });
    } else part.file.resume();
  }
  return form;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest("The payload part is not valid JSON");
  }
}

function parseSubmission(payload: unknown): FeedbackSubmission {
  if (payload === undefined) throw badRequest("The report has no payload part");
  const parsed = feedbackSubmissionSchema.safeParse(payload);
  if (parsed.success) return parsed.data;
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) fields[issue.path.join(".") || "payload"] ??= issue.message;
  throw badRequest(Object.values(fields)[0] ?? "The report is not valid", fields);
}

/** Keeps only answers to questions this application asks, and insists on the required ones. */
function readAnswers(widget: WidgetConfig, submission: FeedbackSubmission): Record<string, string | boolean> {
  const missing: Record<string, string> = {};
  if (widget.askEmail === "required" && !isEmail(submission.user?.email?.trim() ?? ""))
    missing["user.email"] = "Enter your email address";
  const answers: Record<string, string | boolean> = {};
  for (const field of widget.customFields) {
    const raw = submission.customFields[field.key];
    let answer: string | boolean | undefined;
    if (field.type === "checkbox") {
      if (raw === true || (raw === false && !field.required)) answer = raw;
    } else if (typeof raw === "string" && raw.trim() !== "") {
      const value = storable(raw.trim(), 2000);
      if (field.type === "text" || field.options.includes(value)) answer = value;
    }
    if (answer !== undefined) answers[field.key] = answer;
    else if (field.required) missing[`customFields.${field.key}`] = `${field.label} is required`;
  }
  const [first] = Object.values(missing);
  if (first) throw badRequest(first, missing);
  return answers;
}

const CAPTURE_SWITCH = {
  console: "captureConsole",
  network: "captureNetwork",
  exception: "captureExceptions",
} as const satisfies Partial<Record<CapturedDiagnostic["kind"], keyof WidgetConfig>>;

/** Kinds of diagnostics the application has not switched off. */
const isCaptured = (widget: WidgetConfig, kind: CapturedDiagnostic["kind"]) =>
  !(kind in CAPTURE_SWITCH) || widget[CAPTURE_SWITCH[kind as keyof typeof CAPTURE_SWITCH]];

const MONTH = 30 * 24 * 3600_000;
/** The sender's clock may be wrong. Nothing is stored as happening in the future or long before it was sent. */
function clock(times: number[]): (time: number) => Date {
  const now = Date.now();
  const ahead = Math.max(0, times.reduce((latest, time) => Math.max(latest, time), 0) - now);
  return (time) => new Date(Math.min(now, Math.max(now - MONTH, time - ahead)));
}

const MAX_INT = 2 ** 31 - 1;
const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

/**
 * The widget writes the message of an exception as "Type: message" and puts the stack in `data`. Error names can hold
 * dots and spaces, and reading them differently would split one error into two groups.
 */
function toException(diagnostic: CleanDiagnostic, environmentInfo: EnvironmentInfo): RecordedException {
  const { message, data, at } = diagnostic;
  return {
    type: /^([^:\n]{1,200}): /.exec(message)?.[1] ?? "Error",
    message,
    stack: textOrNull(data.stack),
    at,
    handled: data.handled === true,
    environmentInfo,
    extra: {},
  };
}

/* ───────────── Routes ───────────── */

/** Notes that the application is alive, at most once a minute, so a busy site does not rewrite its row constantly. */
async function touchApplication(w: Write, application: ApplicationRow): Promise<void> {
  const { applications } = schema;
  const [row] = await w.tx
    .update(applications)
    .set({ lastEventAt: new Date() })
    .where(
      and(
        eq(applications.workspaceId, application.workspaceId),
        eq(applications.id, application.id),
        or(isNull(applications.lastEventAt), lt(applications.lastEventAt, new Date(Date.now() - 60_000))),
      ),
    )
    .returning();
  if (row) w.upsert("applications", toApplication(row));
}

async function storeRecording(
  w: Write,
  application: ApplicationRow,
  recording: SplitRecording,
  about: { id: string; customerId: string | null; startedAt: Date; environmentInfo: EnvironmentInfo },
): Promise<void> {
  const { workspaceId, projectId } = application;
  const [workspace] = await w.tx
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId));
  const days = found(workspace, "Workspace").settings.retention.recordingsDays;
  await w.tx.insert(schema.recordings).values({
    ...about,
    workspaceId,
    projectId,
    applicationId: application.id,
    durationMs: recording.durationMs,
    sizeBytes: recording.chunks.reduce((sum, chunk) => sum + chunk.data.length, 0),
    chunkCount: recording.chunks.length,
    url: about.environmentInfo.url,
    expiresAt: new Date(Date.now() + days * 24 * 3600_000),
  });
  await w.tx.insert(schema.recordingChunks).values(
    recording.chunks.map((chunk, seq) => ({
      recordingId: about.id,
      seq,
      blobKey: chunkKey(workspaceId, about.id, seq),
      startMs: chunk.startMs,
      endMs: chunk.endMs,
      sizeBytes: chunk.data.length,
    })),
  );
}

type CleanDiagnostic = Pick<
  typeof schema.diagnostics.$inferSelect,
  "kind" | "level" | "message" | "data" | "at" | "offsetMs"
>;

async function storeDiagnostics(
  w: Write,
  application: ApplicationRow,
  diagnostics: CleanDiagnostic[],
  about: { feedbackId: string; recordingId: string | null; environmentInfo: EnvironmentInfo },
): Promise<void> {
  if (diagnostics.length === 0) return;
  const exceptions = diagnostics.filter((diagnostic) => diagnostic.kind === "exception");
  const groupIds = await groupExceptions(
    w,
    application,
    exceptions.map((exception) => toException(exception, about.environmentInfo)),
    { recount: false },
  );
  const groupOf = new Map(exceptions.map((exception, i) => [exception, groupIds[i]]));
  await w.tx.insert(schema.diagnostics).values(
    diagnostics.map((diagnostic) => ({
      ...diagnostic,
      id: createId("diagnostic"),
      workspaceId: w.workspaceId,
      applicationId: application.id,
      feedbackId: about.feedbackId,
      recordingId: about.recordingId,
      errorGroupId: groupOf.get(diagnostic) ?? null,
    })),
  );
}

async function receiveFeedback(ctx: AppContext, application: ApplicationRow, form: Form): Promise<string> {
  const { widget, workspaceId, projectId } = application;
  const keep = widget.privacy.keepQueryParams;
  const submission = parseSubmission(form.payload);
  const customFields = readAnswers(widget, submission);
  const submissionId = storable(submission.submissionId, 64);

  const [earlier] = await ctx.db
    .select({ id: schema.feedback.id })
    .from(schema.feedback)
    .where(and(eq(schema.feedback.applicationId, application.id), eq(schema.feedback.submissionId, submissionId)));
  if (earlier) return earlier.id;

  const id = createId("feedback");
  const recordingId = createId("recording");
  const recording =
    form.recording && submission.recordingConsent
      ? await splitRecording(form.recording, (url) => cleanUrl(url, keep))
      : null;
  const files = [form.screenshot, ...form.files].flatMap((file) =>
    file
      ? newAttachment({
          ...file,
          workspaceId,
          subjectType: "feedback",
          subjectId: id,
          kind: file === form.screenshot ? "screenshot" : "file",
        })
      : [],
  );
  const blobs: Blob[] = [
    ...files.map((file) => file.blob),
    ...(recording?.chunks ?? []).map((chunk, seq) => ({
      key: chunkKey(workspaceId, recordingId, seq),
      data: chunk.data,
      type: "application/gzip",
    })),
  ];

  const captured = submission.diagnostics.filter((diagnostic) => isCaptured(widget, diagnostic.kind));
  const toDate = clock([...captured.map((diagnostic) => diagnostic.at), recording?.startedAt ?? 0]);
  const environmentInfo = cleanEnvironment(submission.environment, application);
  const diagnostics = captured.map(
    (diagnostic): CleanDiagnostic => ({
      kind: diagnostic.kind,
      level: diagnostic.level,
      message: cleanText(diagnostic.message, keep),
      data: cleanData(diagnostic.data, keep) as Record<string, unknown>,
      at: toDate(diagnostic.at),
      offsetMs: recording
        ? Math.max(-MAX_INT, Math.min(MAX_INT, Math.round(diagnostic.at - recording.startedAt)))
        : null,
    }),
  );
  const caller = systemCaller(workspaceId, { type: "integration", id: application.id, name: application.name });

  await assertRoomToday(
    ctx,
    application,
    blobs.reduce((sum, blob) => sum + blob.data.length, 0),
  );
  const storedId = await withBlobs(ctx, blobs, () =>
    write(ctx, caller, async (w) => {
      const customer = await matchCustomer(w, submission.user);
      const feedback = await createFeedback(w, {
        id,
        projectId,
        applicationId: application.id,
        customerId: customer?.id ?? null,
        source: "widget",
        kind: submission.kind,
        // These are the person's own words, so only addresses in them are cleaned.
        body: cleanUrlsIn(storable(submission.message, 20_000), keep),
        environmentInfo,
        customFields,
        submissionId,
        recordingId: recording ? recordingId : null,
        attachmentCount: files.length,
        errorCount: diagnostics.filter((diagnostic) => diagnostic.level === "error").length,
      });
      if (feedback.id !== id) return feedback.id;

      if (files.length > 0) await w.tx.insert(schema.attachments).values(files.map((file) => file.row));
      if (recording) {
        const context = { id: recordingId, customerId: customer?.id ?? null, startedAt: toDate(recording.startedAt) };
        await storeRecording(w, application, recording, { ...context, environmentInfo });
      }
      await storeDiagnostics(w, application, diagnostics, {
        feedbackId: id,
        recordingId: recording ? recordingId : null,
        environmentInfo,
      });
      await touchApplication(w, application);
      return id;
    }),
  );
  // Another copy of this submission was stored first, with its own files.
  if (storedId !== id) await removeBlobs(ctx, blobs);
  return storedId;
}

/** One household or server usually has a whole /64 of IPv6 addresses, so those count as one. */
export function addressGroup(ip: string): string {
  if (!isIPv6(ip) || ip.includes(".")) return ip;
  const [head = "", tail] = (ip.split("%")[0] ?? "").toLowerCase().split("::");
  const [before, after] = [head, tail ?? ""].map((part) => (part ? part.split(":") : []));
  const zeros = tail === undefined ? 0 : 8 - (before?.length ?? 0) - (after?.length ?? 0);
  const groups = [...(before ?? []), ...Array<string>(Math.max(0, zeros)).fill("0"), ...(after ?? [])];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/** What one report can weigh with everything in it, and a little for the form around it. */
const LARGEST_REPORT =
  INGEST_LIMITS.payloadBytes +
  INGEST_LIMITS.screenshotBytes +
  INGEST_LIMITS.recordingBytes +
  INGEST_LIMITS.files * INGEST_LIMITS.fileBytes +
  1024 * 1024;

/**
 * Reports are read into memory, and the key that lets them in is public. So only so many bytes may be on their way at
 * once: for one application, and for all of them together. The others are asked to come back in a moment.
 */
export function uploadBudget(perApplication = 2.25 * LARGEST_REPORT, inTotal = 3.5 * LARGEST_REPORT) {
  const held = new Map<string, number>();
  let total = 0;
  /** Returns what gives the room back, or null when there is none. */
  return (applicationId: string, announced: number | null): (() => void) | null => {
    const bytes = Math.min(announced ?? LARGEST_REPORT, LARGEST_REPORT);
    const own = held.get(applicationId) ?? 0;
    if (own + bytes > perApplication || total + bytes > inTotal) return null;
    held.set(applicationId, own + bytes);
    total += bytes;
    return () => {
      total -= bytes;
      const left = (held.get(applicationId) ?? 0) - bytes;
      if (left > 0) held.set(applicationId, left);
      else held.delete(applicationId);
    };
  };
}

/** Far above what people send, and little enough that somebody with the public key needs weeks to fill a disk. */
export const DAILY_FILE_BYTES = 2 * 1024 * 1024 * 1024;
async function assertRoomToday(ctx: AppContext, application: ApplicationRow, bytes: number): Promise<void> {
  if (bytes === 0) return;
  const { attachments: a, feedback: f, recordings: r } = schema;
  const since = new Date(Date.now() - 24 * 3600_000);
  const [[files], [recorded]] = await Promise.all([
    ctx.db
      .select({ bytes: sum(a.size).mapWith(Number) })
      .from(f)
      .innerJoin(a, and(eq(a.workspaceId, f.workspaceId), eq(a.subjectType, "feedback"), eq(a.subjectId, f.id)))
      .where(
        and(eq(f.workspaceId, application.workspaceId), eq(f.applicationId, application.id), gt(f.createdAt, since)),
      ),
    ctx.db
      .select({ bytes: sum(r.sizeBytes).mapWith(Number) })
      .from(r)
      .where(
        and(eq(r.workspaceId, application.workspaceId), eq(r.applicationId, application.id), gt(r.createdAt, since)),
      ),
  ]);
  if ((files?.bytes ?? 0) + (recorded?.bytes ?? 0) + bytes > DAILY_FILE_BYTES)
    throw new HelixError(
      "rate_limited",
      "This application has received too many files today. Send your report without files, or try again tomorrow.",
    );
}

/** What the widget on a customer's site talks to. The key in it is public, so nothing here returns workspace data. */
export async function registerIngest(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const reserve = uploadBudget();
  await app.register(
    async (scope) => {
      /** Checks the key and the origin, then the rate for this key and address. */
      const guard = (max: number) => {
        const limit = scope.createRateLimit({
          max,
          timeWindow: "1 minute",
          keyGenerator: (request) => `${request.application?.id}:${addressGroup(request.ip)}`,
        });
        return async (request: FastifyRequest, reply: FastifyReply) => {
          const { origin } = request.headers;
          // Set before anything is refused, so the site's own console shows the reason and not just "failed to fetch".
          // Never access-control-allow-credentials: these routes know the application, not the person.
          if (origin)
            reply.headers({ "access-control-allow-origin": origin, "access-control-expose-headers": "retry-after" });
          const key = request.headers[INGEST_KEY_HEADER];
          const [application] =
            typeof key === "string" && key.length > 0 && key.length <= 200
              ? await ctx.db.select().from(schema.applications).where(eq(schema.applications.ingestKey, key))
              : [];
          if (!application) throw unauthorized("This key is not valid");
          if (origin && !originAllowed(origin, application.widget.allowedOrigins))
            throw forbidden("This site may not send feedback to this application");
          request.application = application;
          const rate = await limit(request);
          if (!rate.isAllowed && rate.isExceeded) {
            reply.header("retry-after", rate.ttlInSeconds);
            throw new HelixError("rate_limited", "Too many requests. Wait a moment and try again.");
          }
        };
      };
      scope.addHook("onRequest", async (_request, reply) => {
        reply.header("vary", "Origin, X-Helix-Key");
      });

      // A browser asks before it sends the key, so the application is not known yet. Any origin hears which headers it
      // may send; the request itself is then checked, and refused, against the application's own list.
      scope.options("/*", { schema: { hide: true } }, async (request, reply) => {
        if (request.headers.origin)
          reply.headers({
            "access-control-allow-origin": request.headers.origin,
            "access-control-allow-methods": "GET, POST",
            "access-control-allow-headers": `content-type, ${INGEST_KEY_HEADER}`,
            "access-control-max-age": "7200",
          });
        return reply.status(204).send();
      });

      scope.get("/config", { onRequest: guard(120), schema: { hide: true } }, async (request, reply) => {
        const { name, widget } = request.application as ApplicationRow;
        const { allowedOrigins: _private, ...config } = widget;
        reply.header("cache-control", "private, max-age=60");
        return { application: name, config };
      });

      scope.post("/feedback", { onRequest: guard(20), schema: { hide: true } }, async (request, reply) => {
        const application = request.application as ApplicationRow;
        const giveBack = reserve(application.id, Number(request.headers["content-length"]) || null);
        if (!giveBack) {
          abandonBody(request, reply);
          reply.header("retry-after", 10);
          throw new HelixError("rate_limited", "Many reports are arriving right now. Try again in a few seconds.");
        }
        try {
          const form = await readForm(request, application.widget).catch((error) => {
            abandonBody(request, reply);
            throw error;
          });
          return { id: await receiveFeedback(ctx, application, form) };
        } finally {
          giveBack();
        }
      });

      scope.post(
        "/errors",
        { onRequest: guard(60), schema: { hide: true, body: exceptionBatchSchema } },
        async (request) => {
          const application = request.application as ApplicationRow;
          const { exceptions } = request.body as z.output<typeof exceptionBatchSchema>;
          if (!application.widget.captureExceptions) return { accepted: 0 };
          const keep = application.widget.privacy.keepQueryParams;
          const toDate = clock(exceptions.map((exception) => exception.at));
          const cleaned = exceptions.map((exception) => ({
            type: cleanText(exception.type, keep, 200) || "Error",
            message: cleanText(exception.message, keep),
            stack: exception.stack && cleanText(exception.stack, keep),
            at: toDate(exception.at),
            handled: exception.handled,
            environmentInfo: cleanEnvironment(exception.environment, application),
            extra: cleanData(exception.extra, keep) as Record<string, unknown>,
          }));
          await write(ctx, systemCaller(application.workspaceId), async (w) => {
            await recordExceptions(w, application, cleaned);
            await touchApplication(w, application);
          });
          return { accepted: cleaned.length };
        },
      );
    },
    { prefix: INGEST_PREFIX },
  );
}
