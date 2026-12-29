import { schema } from "@helix/db";
import { and, eq, lt, or, type SQL, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { write } from "../kernel/write.ts";
import { deleteRecordings, expireUnusedFiles } from "./images.ts";
import { forgetRunLogs } from "./run-log.ts";

const DAY = 24 * 3600_000;
const BATCH = 2000;
const RECORDING_BATCH = 50;
/** Counts say nothing about anybody. They are kept as long as the longest range of the analytics, and compared to. */
const ERROR_COUNT_DAYS = 2 * 366;

/** Deletes in small statements, so a first run over a large table neither holds locks for long nor fills memory. */
async function deleteBatched(ctx: AppContext, table: PgTable, match: SQL | undefined): Promise<void> {
  for (;;) {
    const deleted = await ctx.db
      .delete(table)
      .where(sql`ctid = any(array(select ctid from ${table} where ${match} limit ${BATCH}))`)
      .returning({ one: sql`1` });
    if (deleted.length === 0) return;
  }
}

async function expireRecordings(ctx: AppContext, workspaceId: string, cutoff: Date, now: Date): Promise<void> {
  const { recordings } = schema;
  for (;;) {
    const count = await write(ctx, systemCaller(workspaceId), async (w) => {
      const rows = await w.tx
        .select({ id: recordings.id })
        .from(recordings)
        .where(
          and(
            eq(recordings.workspaceId, workspaceId),
            // `expiresAt` is the date people are shown. The setting wins when it is stricter.
            or(lt(recordings.expiresAt, now), lt(recordings.createdAt, cutoff)),
          ),
        )
        .orderBy(recordings.id)
        .limit(RECORDING_BATCH)
        .for("update");
      await deleteRecordings(
        w,
        rows.map((row) => row.id),
      );
      return rows.length;
    });
    if (count < RECORDING_BATCH) return;
  }
}

/** Deletes what each workspace no longer wants kept. Safe to run twice, or on several instances at once. */
export async function applyRetention(ctx: AppContext, now = new Date()): Promise<void> {
  const { workspaces, diagnostics, errorCounts, executionEvents, auditLog } = schema;
  for (const { id, settings } of await ctx.db
    .select({ id: workspaces.id, settings: workspaces.settings })
    .from(workspaces)) {
    const { recordingsDays, diagnosticsDays, executionLogsDays, auditDays } = settings.retention;
    const before = (days: number) => new Date(now.getTime() - days * DAY);
    try {
      await expireRecordings(ctx, id, before(recordingsDays), now);
      await expireUnusedFiles(ctx, id, now);
      await deleteBatched(
        ctx,
        diagnostics,
        and(eq(diagnostics.workspaceId, id), lt(diagnostics.at, before(diagnosticsDays))),
      );
      const oldLogs = and(eq(executionEvents.workspaceId, id), lt(executionEvents.at, before(executionLogsDays)));
      await forgetRunLogs(ctx, id, oldLogs);
      await deleteBatched(ctx, executionEvents, oldLogs);
      await deleteBatched(
        ctx,
        errorCounts,
        and(eq(errorCounts.workspaceId, id), lt(errorCounts.hour, before(ERROR_COUNT_DAYS))),
      );
      await deleteBatched(ctx, auditLog, and(eq(auditLog.workspaceId, id), lt(auditLog.createdAt, before(auditDays))));
    } catch (error) {
      // One workspace's problem must not keep the others' data past its date. The next run tries again.
      ctx.log.error({ err: error, workspaceId: id }, "retention failed for a workspace");
    }
  }
}
