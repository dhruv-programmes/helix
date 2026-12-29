import type { MultipartFile } from "@fastify/multipart";
import { attachmentSchema, type Capability, FILE_ROUTES, MAX_FILE_BYTES, UNUSED_FILE_DAYS } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, gt, isNull, sql, sum } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate } from "../kernel/auth.ts";
import { type AppContext, type Caller, requireCapability } from "../kernel/context.ts";
import { badRequest, forbidden, found, notFound, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toAttachment, toFeedback } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import {
  contentDisposition,
  DELETE_BLOBS_JOB,
  discardFile,
  isInlineType,
  mayRead,
  newAttachment,
  tooLarge,
  withBlobs,
} from "../services/images.ts";
import { findSubject } from "../services/subjects.ts";

const megabytes = (bytes: number) => `${Math.floor(bytes / 1024 / 1024)} MB`;

type SubjectType = z.output<typeof attachmentSchema>["subjectType"];
const uploadQuery = z.object({
  subjectType: attachmentSchema.shape.subjectType,
  subjectId: z.string().default(""),
  kind: attachmentSchema.shape.kind.default("file"),
});
/** Any of these. A draft becomes part of one of the others, which checks again. */
const NEEDS: Record<SubjectType, Capability[]> = {
  issue: ["issues.write"],
  comment: ["issues.write"],
  feedback: ["feedback.write"],
  document: ["documents.write"],
  draft: ["issues.write", "feedback.write", "documents.write"],
};

/** Reads one file of a multipart body, and stops as soon as it is over the limit. */
export async function readPart(part: MultipartFile, limit: number, what: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of part.file as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) break;
    chunks.push(chunk);
  }
  if (size > limit || part.file.truncated) throw tooLarge(`${what} can be up to ${megabytes(limit)}`);
  return Buffer.concat(chunks);
}

/** After refusing a half-read body: let the sender finish hearing the answer, then drop the connection. */
export function abandonBody(request: FastifyRequest, reply: FastifyReply): void {
  if (request.raw.readableEnded) return;
  reply.header("connection", "close");
  request.raw.resume();
}

/** More than anybody attaches in a week, and little enough that one account cannot fill the disk. */
const MAX_DRAFT_BYTES = 1024 * 1024 * 1024;
async function assertRoomForDraft(w: Write, size: number): Promise<void> {
  const { attachments: a } = schema;
  const [waiting] = await w.tx
    .select({ bytes: sum(a.size).mapWith(Number) })
    .from(a)
    .where(
      and(
        eq(a.workspaceId, w.workspaceId),
        eq(a.subjectType, "draft"),
        eq(a.subjectId, w.caller.userId as string),
        gt(a.createdAt, new Date(Date.now() - UNUSED_FILE_DAYS * 24 * 3600_000)),
      ),
    );
  if ((waiting?.bytes ?? 0) + size > MAX_DRAFT_BYTES)
    throw tooLarge("You have uploaded 1 GB of files that are in no text yet. Send or remove some of them first");
}

/** The object can have been deleted while the file was arriving, and then nothing would ever remove the file. */
async function holdTarget(w: Write, type: Exclude<SubjectType, "draft">, id: string): Promise<void> {
  const { issues, comments, feedback, documents } = schema;
  const table = { issue: issues, comment: comments, feedback, document: documents }[type];
  const [row] = await w.tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.workspaceId, w.workspaceId), eq(table.id, id)))
    .for("update");
  found(row, "What the file was for");
}

/** Checks the subject exists in the caller's workspace. Comments also check the author, as editing one does. */
async function requireTarget(ctx: AppContext, caller: Caller, type: Exclude<SubjectType, "draft">, id: string) {
  if (type !== "comment") {
    const subject = await findSubject(ctx.db, caller.workspaceId, type, id);
    return found(subject, type === "issue" ? "Issue" : type === "feedback" ? "Feedback" : "Document").projectId;
  }
  const [comment] = await ctx.db
    .select({ author: schema.comments.author })
    .from(schema.comments)
    .where(
      and(
        eq(schema.comments.workspaceId, caller.workspaceId),
        eq(schema.comments.id, id),
        isNull(schema.comments.deletedAt),
      ),
    );
  const { author } = found(comment, "Comment");
  if (author.type !== caller.actor.type || author.id !== caller.actor.id)
    throw forbidden("Only the author of a comment can attach files to it");
  return null;
}

/** Uploads, downloads and recording chunks. */
export function registerFiles(app: FastifyInstance, ctx: AppContext): void {
  const signedIn = async (request: FastifyRequest) => {
    const caller = await authenticate(ctx, request);
    if (!caller) throw unauthorized();
    requireCapability(caller, "workspace.read");
    request.caller = caller;
  };
  const callerOf = (request: FastifyRequest) => request.caller as Caller;

  app.post(
    FILE_ROUTES.upload,
    {
      onRequest: signedIn,
      schema: { hide: true, querystring: uploadQuery },
      config: { rateLimit: { max: ctx.config.env === "test" ? 10_000 : 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const caller = callerOf(request);
      const { subjectType, kind, ...query } = request.query as z.output<typeof uploadQuery>;
      if (!NEEDS[subjectType].some((capability) => caller.capabilities.has(capability))) throw forbidden();
      const isDraft = subjectType === "draft";
      if (isDraft && !caller.userId) throw badRequest("Say what the file belongs to", { subjectType: "Not a draft" });
      const subjectId = isDraft ? (caller.userId as string) : query.subjectId;
      const projectId = isDraft ? null : await requireTarget(ctx, caller, subjectType, subjectId);
      if (!request.isMultipart()) throw badRequest("Send the file as multipart/form-data");

      let data: Buffer;
      let part: MultipartFile | undefined;
      try {
        part = await request.file({ limits: { files: 1, fileSize: MAX_FILE_BYTES } });
        if (!part) throw badRequest("Choose a file to upload");
        data = await readPart(part, MAX_FILE_BYTES, "A file");
      } catch (error) {
        abandonBody(request, reply);
        throw error;
      }
      const { row: values, blob } = newAttachment({
        workspaceId: caller.workspaceId,
        subjectType,
        subjectId,
        kind,
        name: part.filename,
        type: part.mimetype,
        data,
      });
      const row = await withBlobs(ctx, [blob], () =>
        write(ctx, caller, async (w) => {
          if (subjectType === "draft") await assertRoomForDraft(w, values.size);
          else await holdTarget(w, subjectType, subjectId);
          const [attachment] = await w.tx.insert(schema.attachments).values(values).returning();
          if (subjectType === "feedback") {
            const [feedback] = await w.tx
              .update(schema.feedback)
              .set({ attachmentCount: sql`${schema.feedback.attachmentCount} + 1`, updatedAt: new Date() })
              .where(and(eq(schema.feedback.workspaceId, w.workspaceId), eq(schema.feedback.id, subjectId)))
              .returning();
            w.upsert("feedback", toFeedback(found(feedback, "Feedback")));
          }
          const stored = found(attachment, "File");
          if (subjectType !== "comment" && subjectType !== "draft")
            await w.activity({
              subject: { type: subjectType, id: subjectId },
              projectId,
              verb: `${subjectType}.file_attached`,
              data: { attachmentId: stored.id, filename: stored.filename },
            });
          return stored;
        }),
      );
      return toAttachment(row);
    },
  );

  app.get(FILE_ROUTES.download, { onRequest: signedIn, schema: { hide: true } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const [row] = await ctx.db
      .select()
      .from(schema.attachments)
      .where(and(eq(schema.attachments.workspaceId, callerOf(request).workspaceId), eq(schema.attachments.id, id)));
    const { userId } = callerOf(request);
    const file = found(row && mayRead(row, userId) ? row : null, "File");
    // The bytes behind an id never change.
    const etag = `"${file.id}"`;
    const caching = { etag, "cache-control": "private, max-age=3600" };
    if (request.headers["if-none-match"]?.split(/\s*,\s*/).some((tag) => tag.replace(/^W\//, "") === etag))
      return reply.status(304).headers(caching).send();
    const object = await ctx.storage.get(file.blobKey);
    if (!object) throw notFound("The content of this file");
    const inline = isInlineType(file.mime);
    const type = file.mime === "text/plain" ? "text/plain; charset=utf-8" : file.mime;
    return reply
      .headers({
        ...caching,
        "content-type": inline ? type : "application/octet-stream",
        "content-disposition": contentDisposition(inline ? "inline" : "attachment", file.filename),
        "content-length": object.size,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      })
      .send(object.stream);
  });

  app.get(
    FILE_ROUTES.recordingChunk,
    // The body is stored compressed and leaves as it is.
    { onRequest: signedIn, compress: false, schema: { hide: true } },
    async (request, reply) => {
      const { id, seq } = request.params as { id: string; seq: string };
      const number = /^\d{1,6}$/.test(seq) ? Number(seq) : -1;
      const [chunk] = await ctx.db
        .select({ key: schema.recordingChunks.blobKey })
        .from(schema.recordingChunks)
        .innerJoin(schema.recordings, eq(schema.recordings.id, schema.recordingChunks.recordingId))
        .where(
          and(
            eq(schema.recordings.workspaceId, callerOf(request).workspaceId),
            eq(schema.recordings.id, id),
            eq(schema.recordingChunks.seq, number),
            gt(schema.recordings.expiresAt, new Date()),
          ),
        );
      const object = await ctx.storage.get(found(chunk, "This part of the recording").key);
      if (!object) throw notFound("This part of the recording");
      return reply
        .headers({
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": object.size,
          // Short, because a recording is deleted when its time is up, and that has to count for browsers too.
          "cache-control": "private, max-age=3600",
        })
        .send(object.stream);
    },
  );

  endpoint(app, ctx, "files.discard", async ({ caller, params }) => {
    if (!(await write(ctx, caller, (w) => discardFile(w, params.id)))) throw notFound("File");
    return { ok: true as const };
  });

  ctx.jobs.register(DELETE_BLOBS_JOB, async (job) => {
    for (const key of job.payload.keys as string[]) await ctx.storage.delete(key);
  });
}
