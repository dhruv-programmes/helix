import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { type Attachment, createId, fileLinks, UNUSED_FILE_DAYS } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { badRequest, HelixError } from "../kernel/errors.ts";
import { toFeedback } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";

/* Captured media: images, uploaded files and session recordings. What they really are, and storing and removing them. */

export const tooLarge = (message: string) => new HelixError("too_large", message);

/* ── Images ── */

const MAX_SIDE = 20_000;
const MAX_PIXELS = 100_000_000;

export interface ImageInfo {
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  width: number;
  height: number;
}

function jpegSize(data: Buffer): [number, number] | null {
  let at = 2;
  while (at + 9 <= data.length) {
    const marker = data[at + 1] ?? 0;
    if (data[at] !== 0xff) return null;
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) at += 2;
    else if (marker === 0xd9 || marker === 0xda) return null;
    // SOF0-SOF15 hold the size. C4, C8 and CC share the range but are other segments.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)];
    else at += 2 + Math.max(2, data.readUInt16BE(at + 2));
  }
  return null;
}

function webpSize(data: Buffer): [number, number] | null {
  if (data.length < 30) return null;
  const format = data.toString("latin1", 12, 16);
  if (format === "VP8X") return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
  if (format === "VP8L" && data[20] === 0x2f) {
    const bits = data.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (format === "VP8 " && data.readUIntBE(23, 3) === 0x9d012a)
    return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
  return null;
}

/** Type and size read from the bytes, never from what the sender claims. Null when it is not an image worth showing. */
export function readImage(data: Buffer): ImageInfo | null {
  const magic = data.toString("latin1", 0, 16);
  let mime: ImageInfo["mime"];
  let size: [number, number] | null;
  if (magic.startsWith("\x89PNG\r\n\x1a\n") && magic.endsWith("IHDR") && data.length >= 24) {
    mime = "image/png";
    size = [data.readUInt32BE(16), data.readUInt32BE(20)];
  } else if (magic.startsWith("\xff\xd8\xff")) {
    mime = "image/jpeg";
    size = jpegSize(data);
  } else if (magic.startsWith("RIFF") && magic.slice(8, 12) === "WEBP") {
    mime = "image/webp";
    size = webpSize(data);
  } else if (/^GIF8[79]a/.test(magic) && data.length >= 10) {
    mime = "image/gif";
    size = [data.readUInt16LE(6), data.readUInt16LE(8)];
  } else return null;
  if (!size) return null;
  const [width, height] = size;
  // A tiny file can declare an enormous picture and exhaust the memory of whoever opens it.
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) return null;
  return { mime, width, height };
}

function readScreenshot(data: Buffer): ImageInfo {
  const image = readImage(data);
  if (!image || image.mime === "image/gif")
    throw badRequest("The screenshot is not a PNG, JPEG or WebP image of a normal size");
  return image;
}

/* ── Files ── */

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** The only types a browser may render from HELIX's own address. Everything else is a download. */
export const isInlineType = (mime: string) => IMAGE_TYPES.has(mime) || mime === "text/plain";

/** A claimed type is kept for reference. Only the bytes can make something an image, see readImage. */
function claimedType(claimed: string): string {
  const mime = claimed.split(";")[0]?.trim().toLowerCase() ?? "";
  return /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(mime) && !IMAGE_TYPES.has(mime) ? mime : "application/octet-stream";
}

/** Keeps a name readable, and drops paths, control characters and the marks that make "gpj.exe" read as "exe.jpg". */
function safeFilename(name: string | undefined): string {
  const base = (name ?? "").split(/[\\/]/).at(-1) ?? "";
  const clean = base
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (clean.length <= 150) return clean || "file";
  const extension = /\.\w{1,10}$/.exec(clean)?.[0] ?? "";
  return Array.from(clean)
    .slice(0, 150 - extension.length)
    .join("")
    .concat(extension);
}

/** RFC 6266: an ASCII name for old clients, and the real one in UTF-8. */
export function contentDisposition(kind: "inline" | "attachment", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/* ── Recordings ── */

const MAX_RECORDING_BYTES = 60 * 1024 * 1024;
const MAX_RECORDING_EVENTS = 200_000;
/** About how large a stored chunk is, compressed. Playback starts once the first one has arrived. */
const CHUNK_BYTES = 1024 * 1024;
const MAX_CHUNK_JSON = 10 * 1024 * 1024;
const MAX_TIME = 8.64e15;
const MAX_INT = 2 ** 31 - 1;
const RRWEB_META = 4;

const invalidRecording = () => badRequest("The recording is not a gzip-compressed list of events");

/**
 * The objects of a JSON array, one at a time. Parsing 60 MB at once would need several times that in memory, and one
 * event at a time does not.
 */
function* objectsIn(json: Buffer): Generator<Buffer> {
  const [OPEN, CLOSE, COMMA, QUOTE, BACKSLASH] = [0x5b, 0x5d, 0x2c, 0x22, 0x5c];
  const skipSpace = (from: number) => {
    let at = from;
    while (json[at] === 0x20 || json[at] === 0x0a || json[at] === 0x0d || json[at] === 0x09) at++;
    return at;
  };
  let at = skipSpace(0);
  if (json[at] !== OPEN) throw invalidRecording();
  at = skipSpace(at + 1);
  if (json[at] === CLOSE && skipSpace(at + 1) === json.length) return;
  while (json[at] === 0x7b) {
    const start = at;
    let depth = 0;
    let quoted = false;
    for (; at < json.length; at++) {
      const byte = json[at];
      if (quoted) {
        if (byte === BACKSLASH) at++;
        else if (byte === QUOTE) quoted = false;
      } else if (byte === QUOTE) quoted = true;
      else if (byte === 0x7b || byte === OPEN) depth++;
      else if ((byte === 0x7d || byte === CLOSE) && --depth === 0) break;
    }
    yield json.subarray(start, ++at);
    at = skipSpace(at);
    if (json[at] === CLOSE && skipSpace(at + 1) === json.length) return;
    if (json[at] !== COMMA) break;
    at = skipSpace(at + 1);
  }
  throw invalidRecording();
}

export interface SplitRecording {
  /** Unix milliseconds of the first event, by the sender's clock. */
  startedAt: number;
  durationMs: number;
  chunks: { data: Buffer; startMs: number; endMs: number }[];
}

/** Checks an uploaded recording and cuts it into chunks that play one after another. Null when it has no events. */
export async function splitRecording(
  compressed: Buffer,
  cleanUrl: (url: string) => string,
): Promise<SplitRecording | null> {
  const json = await promisify(gunzip)(compressed, { maxOutputLength: MAX_RECORDING_BYTES }).catch((error) => {
    // zlib stops at the limit, so a small file that expands without end never fills the memory.
    if (error?.code === "ERR_BUFFER_TOO_LARGE") throw tooLarge("The recording is too long to store");
    throw invalidRecording();
  });
  const jsonPerChunk = Math.min(MAX_CHUNK_JSON, Math.max(1, json.length / compressed.length) * CHUNK_BYTES);

  const [opening, separator] = [Buffer.from("["), Buffer.from(",")];
  const chunks: SplitRecording["chunks"] = [];
  let started: number | null = null;
  let latest = 0;
  let count = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let pendingStart = 0;
  const flush = async () => {
    if (pending.length === 0) return;
    const body = Buffer.concat([...pending, Buffer.from("]")]);
    chunks.push({ data: await promisify(gzip)(body), startMs: pendingStart, endMs: latest });
    pending = [];
    pendingBytes = 0;
  };

  for (const slice of objectsIn(json)) {
    if (++count > MAX_RECORDING_EVENTS) throw tooLarge("The recording has too many events to store");
    let event: { type?: unknown; timestamp?: unknown; data?: { href?: unknown } };
    try {
      event = JSON.parse(slice.toString("utf8"));
    } catch {
      throw invalidRecording();
    }
    const time = event.timestamp;
    if (typeof time !== "number" || !(time > 0 && time < MAX_TIME)) throw invalidRecording();
    started ??= time;
    const offset = Math.min(MAX_INT, Math.max(0, Math.round(time - started)));
    if (pending.length === 0) pendingStart = offset;
    latest = Math.max(latest, offset);
    // Page addresses in a recording follow the same rule as everywhere else.
    const href = event.type === RRWEB_META ? event.data?.href : undefined;
    const kept =
      typeof href === "string"
        ? Buffer.from(JSON.stringify({ ...event, data: { ...event.data, href: cleanUrl(href) } }))
        : slice;
    pending.push(pending.length === 0 ? opening : separator, kept);
    pendingBytes += kept.length + 1;
    if (pendingBytes >= jsonPerChunk) await flush();
  }
  await flush();
  return started === null ? null : { startedAt: started, durationMs: latest, chunks };
}

/* ── Storage ── */

export interface Blob {
  key: string;
  data: Buffer;
  type: string;
}

// One folder per object: the file driver removes a folder once it is empty, which must not race with another upload.
export const chunkKey = (workspaceId: string, recordingId: string, seq: number) =>
  `${workspaceId}/recordings/${recordingId}/${seq}.json.gz`;

/** The row and the stored object for an uploaded file. A screenshot has to be a real image. */
export function newAttachment(input: {
  workspaceId: string;
  subjectType: Attachment["subjectType"];
  subjectId: string;
  kind: Attachment["kind"];
  name: string | undefined;
  /** What the sender says it is. */
  type: string;
  data: Buffer;
}): { row: typeof schema.attachments.$inferInsert; blob: Blob } {
  const { workspaceId, subjectType, subjectId, kind, data } = input;
  const image = kind === "screenshot" ? readScreenshot(data) : readImage(data);
  const id = createId("attachment");
  const key = `${workspaceId}/files/${id}/data`;
  const mime = image?.mime ?? claimedType(input.type);
  const name = safeFilename(input.name);
  return {
    row: {
      id,
      workspaceId,
      subjectType,
      subjectId,
      kind,
      filename: kind === "screenshot" && !name.includes(".") ? `${name}.${mime.slice("image/".length)}` : name,
      mime,
      size: data.length,
      width: image?.width ?? null,
      height: image?.height ?? null,
      blobKey: key,
    },
    blob: { key, data, type: mime },
  };
}

export async function removeBlobs(ctx: AppContext, blobs: Pick<Blob, "key">[]): Promise<void> {
  const results = await Promise.allSettled(blobs.map((blob) => ctx.storage.delete(blob.key)));
  for (const result of results)
    if (result.status === "rejected") ctx.log.error({ err: result.reason }, "could not remove a stored file");
}

/** Stores the objects, then runs the write that records them. If either fails, nothing is left behind. */
export async function withBlobs<T>(ctx: AppContext, blobs: Blob[], record: () => Promise<T>): Promise<T> {
  try {
    const stored = await Promise.allSettled(blobs.map((blob) => ctx.storage.put(blob.key, blob.data, blob.type)));
    for (const result of stored) if (result.status === "rejected") throw result.reason;
    return await record();
  } catch (error) {
    await removeBlobs(ctx, blobs);
    throw error;
  }
}

/** Payload: { keys: string[] }. A job rather than an after-commit effect, so a crash cannot leave erased data behind. */
export const DELETE_BLOBS_JOB = "blobs.delete";

/** Deletes stored files once this write commits. Many attempts, so a storage outage delays it instead of leaking files. */
export async function deleteBlobs(w: Write, keys: string[], runAt?: Date): Promise<void> {
  for (let i = 0; i < keys.length; i += 200)
    await w.enqueue(
      DELETE_BLOBS_JOB,
      { keys: keys.slice(i, i + 200) },
      { maxAttempts: 25, ...(runAt ? { runAt } : {}) },
    );
}

/** Removes every file attached to the given objects. Correct their attachmentCount yourself. */
export async function deleteAttachments(w: Write, subjectType: string, subjectIds: string[]): Promise<void> {
  if (subjectIds.length === 0) return;
  const removed = await w.tx
    .delete(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, w.workspaceId),
        eq(schema.attachments.subjectType, subjectType),
        inArray(schema.attachments.subjectId, subjectIds),
      ),
    )
    .returning({ key: schema.attachments.blobKey });
  await deleteBlobs(
    w,
    removed.map((row) => row.key),
  );
}

/* ── Files inside texts ── */

const { attachments } = schema;
/** Was in a text and is in none any more. Whoever may write can put it back by naming it: they could all see it before. */
const RELEASED = "released";
const draftsOf = (w: Write, userId: string) =>
  and(
    eq(attachments.workspaceId, w.workspaceId),
    eq(attachments.subjectType, "draft"),
    eq(attachments.subjectId, userId),
  );
const waiting = (workspaceId: string) =>
  and(eq(attachments.workspaceId, workspaceId), inArray(attachments.subjectType, ["draft", RELEASED]));

/** A file that is in no text is only for whoever is writing, or took it out. */
export const mayRead = (file: Pick<Attachment, "subjectId"> & { subjectType: string }, userId: string | null) =>
  !["draft", RELEASED].includes(file.subjectType) || (userId !== null && file.subjectId === userId);

/**
 * Gives files to the object whose text names them: those somebody uploaded while writing it, and those that were taken
 * out of another text. Pass its text, or ids. Files that belong to something already stay there, whoever names them.
 * Returns how many moved.
 */
export async function claimFiles(
  w: Write,
  subject: { type: Exclude<Attachment["subjectType"], "draft">; id: string },
  from: string | readonly string[],
): Promise<number> {
  const { userId } = w.caller;
  const ids = typeof from === "string" ? fileLinks(from).map((file) => file.id) : [...from];
  if (ids.length === 0) return 0;
  const released = and(eq(attachments.workspaceId, w.workspaceId), eq(attachments.subjectType, RELEASED));
  const moved = await w.tx
    .update(attachments)
    .set({ subjectType: subject.type, subjectId: subject.id })
    .where(and(inArray(attachments.id, ids), userId ? or(draftsOf(w, userId), released) : released))
    .returning({ id: attachments.id });
  return moved.length;
}

/**
 * After a text was changed: files it names now belong to its object, and files it no longer names are let go. They can
 * be put into another text, and otherwise go like every unused file.
 */
export async function followFiles(
  w: Write,
  subject: { type: "issue" | "comment"; id: string },
  before: string,
  after: string,
): Promise<void> {
  const named = new Set(fileLinks(after).map((file) => file.id));
  const removed = fileLinks(before).flatMap(({ id }) => (named.has(id) ? [] : id));
  await releaseFiles(w, subject, removed);
  await claimFiles(w, subject, after);
}

/** Lets go of files of an object. One that another text shows goes to the object of that text instead. */
export async function releaseFiles(w: Write, subject: { type: string; id: string }, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const theirs = await w.tx
    .select({ id: attachments.id })
    .from(attachments)
    .where(
      and(
        eq(attachments.workspaceId, w.workspaceId),
        eq(attachments.subjectType, subject.type),
        eq(attachments.subjectId, subject.id),
        inArray(attachments.id, ids),
      ),
    )
    .for("update");
  const rest = await handOver(
    w,
    theirs.map((file) => file.id),
    subject,
  );
  if (rest.length > 0)
    await w.tx
      .update(attachments)
      .set({ subjectType: RELEASED, subjectId: w.caller.userId ?? "", createdAt: new Date() })
      .where(inArray(attachments.id, rest));
}

/** Gives each file to an object whose text shows it, other than `except`. Returns those that no text shows. */
export async function handOver(
  w: Write,
  ids: string[],
  except: { type: string; id: string | string[] } | null = null,
): Promise<string[]> {
  const { comments, issues, documents } = schema;
  const texts = [
    ["issue", issues, issues.description],
    ["comment", comments, comments.body],
    ["document", documents, documents.body],
  ] as const;
  let left = ids;
  for (const [type, table, text] of texts) {
    if (left.length === 0) return left;
    const named = sql`strpos(${text}, ${attachments.id}) > 0`;
    const others = except?.type === type ? notInArray(table.id, [except.id].flat()) : undefined;
    const rows = await w.tx
      .selectDistinctOn([attachments.id], { file: attachments.id, id: table.id })
      .from(attachments)
      .innerJoin(table, and(eq(table.workspaceId, w.workspaceId), named, others))
      .where(and(eq(attachments.workspaceId, w.workspaceId), inArray(attachments.id, left)))
      .orderBy(attachments.id, table.id);
    for (const { file, id } of rows)
      await w.tx.update(attachments).set({ subjectType: type, subjectId: id }).where(eq(attachments.id, file));
    const found = new Set(rows.map((row) => row.file));
    left = left.filter((id) => !found.has(id));
  }
  return left;
}

/** Deletes a file its uploader took back before using it. Says whether there was one. */
export async function discardFile(w: Write, id: string): Promise<boolean> {
  const { userId } = w.caller;
  if (!userId) return false;
  const [gone] = await w.tx
    .delete(attachments)
    .where(and(draftsOf(w, userId), eq(attachments.id, id)))
    .returning({ key: attachments.blobKey });
  if (gone) await deleteBlobs(w, [gone.key]);
  return gone !== undefined;
}

const UNUSED_BATCH = 200;
/** Deletes files that are in no text. One that is, because two people wrote at the same moment, goes where it is shown. */
export async function expireUnusedFiles(ctx: AppContext, workspaceId: string, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - UNUSED_FILE_DAYS * 24 * 3600_000);
  for (;;) {
    const count = await write(ctx, systemCaller(workspaceId), async (w) => {
      const rows = await w.tx
        .select({ id: attachments.id, key: attachments.blobKey })
        .from(attachments)
        .where(and(waiting(workspaceId), lt(attachments.createdAt, cutoff)))
        .limit(UNUSED_BATCH)
        .for("update");
      if (rows.length === 0) return 0;
      const unused = new Set(
        await handOver(
          w,
          rows.map((row) => row.id),
        ),
      );
      if (unused.size > 0) await w.tx.delete(attachments).where(inArray(attachments.id, [...unused]));
      await deleteBlobs(
        w,
        rows.flatMap((row) => (unused.has(row.id) ? row.key : [])),
      );
      return rows.length;
    });
    if (count < UNUSED_BATCH) return;
  }
}

/** Removes recordings with everything captured alongside them. Feedback keeps its own diagnostics. */
export async function deleteRecordings(w: Write, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { recordings, recordingChunks, feedback, diagnostics } = schema;
  const chunks = await w.tx
    .select({ key: recordingChunks.blobKey })
    .from(recordingChunks)
    .innerJoin(recordings, eq(recordings.id, recordingChunks.recordingId))
    .where(and(eq(recordings.workspaceId, w.workspaceId), inArray(recordings.id, ids)));
  const reports = await w.tx
    .update(feedback)
    .set({ recordingId: null })
    .where(and(eq(feedback.workspaceId, w.workspaceId), inArray(feedback.recordingId, ids)))
    .returning();
  for (const row of reports) w.upsert("feedback", toFeedback(row));
  const captured = and(eq(diagnostics.workspaceId, w.workspaceId), inArray(diagnostics.recordingId, ids));
  await w.tx.delete(diagnostics).where(and(captured, isNull(diagnostics.feedbackId)));
  await w.tx.update(diagnostics).set({ recordingId: null, offsetMs: null }).where(captured);
  await w.tx.delete(recordings).where(and(eq(recordings.workspaceId, w.workspaceId), inArray(recordings.id, ids)));
  await deleteBlobs(
    w,
    chunks.map((row) => row.key),
  );
}
