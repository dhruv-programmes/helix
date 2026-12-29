import { FILE_ROUTES } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toDiagnostic, toErrorGroup, toIssueDetail, toRecording } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import {
  convertErrorGroup,
  dailyCounts,
  ERROR_GROUP_JOB,
  reviewErrorGroup,
  updateErrorGroup,
} from "../services/fingerprint.ts";
import { deleteRecordings } from "../services/images.ts";

const { errorGroups, diagnostics, recordings, recordingChunks, feedback } = schema;

/** Error groups, recordings, and removing both when their retention time is over. */
export function registerDiagnostics(app: FastifyInstance, ctx: AppContext): void {
  endpoint(app, ctx, "errorGroups.get", async ({ caller, params }) => {
    const { workspaceId } = caller;
    const [group] = await ctx.db
      .select()
      .from(errorGroups)
      .where(and(eq(errorGroups.workspaceId, workspaceId), eq(errorGroups.id, params.id)));
    const row = found(group, "Error");
    const [occurrences, daily] = await Promise.all([
      ctx.db
        .select()
        .from(diagnostics)
        .where(and(eq(diagnostics.workspaceId, workspaceId), eq(diagnostics.errorGroupId, row.id)))
        .orderBy(desc(diagnostics.at), desc(diagnostics.id))
        .limit(100),
      dailyCounts(ctx.db, workspaceId, row.id),
    ]);
    return { group: toErrorGroup(row), occurrences: occurrences.map(toDiagnostic), daily };
  });

  endpoint(app, ctx, "errorGroups.update", async ({ caller, params, body }) =>
    toErrorGroup(await write(ctx, caller, (w) => updateErrorGroup(w, params.id, body))),
  );

  endpoint(app, ctx, "errorGroups.convert", async ({ caller, params }) =>
    toIssueDetail(await write(ctx, caller, (w) => convertErrorGroup(w, params.id))),
  );

  ctx.jobs.register(ERROR_GROUP_JOB, async (job) => {
    // From here on another occurrence queues another job. Reviewing locks the group, which waits for occurrences that
    // were being recorded while this job still held the key, so none of them is missed.
    await ctx.db.update(schema.jobs).set({ dedupeKey: null }).where(eq(schema.jobs.id, job.id));
    await write(ctx, systemCaller(job.workspaceId as string), (w) =>
      reviewErrorGroup(w, job.payload.errorGroupId as string),
    );
  });

  endpoint(app, ctx, "recordings.get", async ({ caller, params }) => {
    const { workspaceId } = caller;
    const [recording] = await ctx.db
      .select()
      .from(recordings)
      .where(
        and(
          eq(recordings.workspaceId, workspaceId),
          eq(recordings.id, params.id),
          gt(recordings.expiresAt, new Date()),
        ),
      );
    const row = found(recording, "Recording");
    const [chunks, captured, reports] = await Promise.all([
      ctx.db
        .select()
        .from(recordingChunks)
        .where(eq(recordingChunks.recordingId, row.id))
        .orderBy(asc(recordingChunks.seq)),
      ctx.db
        .select()
        .from(diagnostics)
        .where(and(eq(diagnostics.workspaceId, workspaceId), eq(diagnostics.recordingId, row.id)))
        .orderBy(asc(diagnostics.at), asc(diagnostics.id)),
      ctx.db
        .select({ id: feedback.id })
        .from(feedback)
        .where(and(eq(feedback.workspaceId, workspaceId), eq(feedback.recordingId, row.id))),
    ]);
    return {
      recording: toRecording(row),
      diagnostics: captured.map(toDiagnostic),
      chunks: chunks.map(({ seq, startMs, endMs }) => ({
        seq,
        startMs,
        endMs,
        url: FILE_ROUTES.recordingChunk.replace(":id", row.id).replace(":seq", String(seq)),
      })),
      feedbackIds: reports.map((report) => report.id),
    };
  });

  endpoint(app, ctx, "recordings.delete", async ({ caller, params }) => {
    await write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .select({ id: recordings.id })
        .from(recordings)
        .where(and(eq(recordings.workspaceId, w.workspaceId), eq(recordings.id, params.id)))
        .for("update");
      await deleteRecordings(w, [found(row, "Recording").id]);
      await w.audit("recording.deleted", { type: "recording", id: params.id });
    });
    return { ok: true };
  });
}
