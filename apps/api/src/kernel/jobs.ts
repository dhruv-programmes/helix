import { createId } from "@helix/contracts";
import { type Database, type DatabaseHandle, schema } from "@helix/db";
import { SpanKind } from "@opentelemetry/api";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { traced } from "../telemetry.ts";

export interface Job {
  id: string;
  kind: string;
  workspaceId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}
export type JobHandler = (job: Job) => Promise<void>;

interface NewJob {
  kind: string;
  payload: Record<string, unknown>;
  workspaceId: string | null;
  runAt?: Date;
  dedupeKey?: string;
  maxAttempts?: number;
}

const LOCK_MS = 5 * 60_000;
const backoffMs = (attempt: number) => Math.min(60 * 60_000, 2 ** attempt * 1000 + Math.random() * 1000);

/** Longer than any request limit of GitHub, and short enough that a wrong answer does not hold up a job for days. */
const LONGEST_WAIT_MS = 2 * 60 * 60_000;

/** When a failed job runs again. An error can know when trying makes sense, in `retryAt`. */
export function nextAttemptAt(error: unknown, attempt: number): Date {
  const { retryAt } = (error ?? {}) as { retryAt?: unknown };
  const now = Date.now();
  const soonest = now + backoffMs(attempt);
  if (!(retryAt instanceof Date) || Number.isNaN(retryAt.getTime())) return new Date(soonest);
  return new Date(Math.min(Math.max(retryAt.getTime() + 1000, soonest), now + LONGEST_WAIT_MS));
}

/** Throw from a handler when retrying cannot help. */
export class PermanentJobError extends Error {}

/**
 * Durable jobs in Postgres: at-least-once, retried with backoff, safe across several API instances because each
 * job is claimed with SKIP LOCKED. Rows are inserted inside the transaction that causes them, so a job exists
 * exactly when its cause was committed.
 */
export class JobQueue {
  private readonly handlers = new Map<string, JobHandler>();
  private readonly recurring: { name: string; everyMs: number; run: () => Promise<void>; next: number }[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly running = new Set<Promise<void>>();
  private stopped = true;

  constructor(
    private readonly handle: DatabaseHandle,
    private readonly log: Logger,
    private readonly concurrency = 4,
  ) {}

  register(kind: string, handler: JobHandler): void {
    if (this.handlers.has(kind)) throw new Error(`Job handler registered twice: ${kind}`);
    this.handlers.set(kind, handler);
  }

  /** Housekeeping on this instance. Must be safe to run on several instances at once. */
  every(name: string, everyMs: number, run: () => Promise<void>): void {
    this.recurring.push({ name, everyMs, run, next: Date.now() + Math.min(everyMs, 5_000) });
  }

  async insert(tx: Database, job: NewJob): Promise<void> {
    await tx
      .insert(schema.jobs)
      .values({
        id: createId("job"),
        kind: job.kind,
        workspaceId: job.workspaceId,
        payload: job.payload,
        dedupeKey: job.dedupeKey ?? null,
        maxAttempts: job.maxAttempts ?? 8,
        ...(job.runAt ? { runAt: job.runAt } : {}),
      })
      .onConflictDoNothing();
  }

  start(): void {
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.allSettled(this.running);
  }

  wake(): void {
    if (!this.stopped) this.schedule(0);
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    let claimed = 0;
    try {
      const now = Date.now();
      for (const task of this.recurring) {
        if (task.next > now) continue;
        task.next = now + task.everyMs;
        this.track(
          task.run().catch((error) => this.log.error({ err: error, task: task.name }, "recurring task failed")),
        );
      }
      const free = this.concurrency - this.running.size;
      if (free > 0) {
        const jobs = await this.claim(free);
        claimed = jobs.length;
        for (const job of jobs) this.track(this.run(job).finally(() => this.wake()));
      }
    } catch (error) {
      this.log.error({ err: error }, "job queue poll failed");
    }
    if (!this.stopped) this.schedule(claimed > 0 ? 0 : 1000);
  }

  private track(work: Promise<void>) {
    this.running.add(work);
    // Without the database a job cannot even note that it failed. Its lock runs out, and then it is run again.
    void work
      .catch((error) => this.log.error({ err: error }, "the result of a job could not be saved"))
      .finally(() => this.running.delete(work));
  }

  private async claim(limit: number): Promise<Job[]> {
    const kinds = [...this.handlers.keys()];
    if (kinds.length === 0) return [];
    return this.handle.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(
            inArray(schema.jobs.kind, kinds),
            sql`((${schema.jobs.state} = 'queued' and ${schema.jobs.runAt} <= now()) or (${schema.jobs.state} = 'running' and ${schema.jobs.lockedUntil} < now()))`,
          ),
        )
        .orderBy(schema.jobs.runAt)
        .limit(limit)
        .for("update", { skipLocked: true });
      if (due.length === 0) return [];
      return tx
        .update(schema.jobs)
        .set({
          state: "running",
          attempts: sql`${schema.jobs.attempts} + 1`,
          lockedUntil: new Date(Date.now() + LOCK_MS),
        })
        .where(
          inArray(
            schema.jobs.id,
            due.map((d) => d.id),
          ),
        )
        .returning();
    });
  }

  private async run(job: Job): Promise<void> {
    const handler = this.handlers.get(job.kind);
    if (!handler) return;
    // Counted when it was claimed, so this one never came back from its last attempt: it may be what stops HELIX.
    if (job.attempts > job.maxAttempts) {
      this.log.error({ job: job.id, kind: job.kind, attempt: job.attempts }, "job given up: it never finished");
      await this.handle.db
        .update(schema.jobs)
        .set({ state: "failed", finishedAt: new Date(), lockedUntil: null, lastError: "It never finished" })
        .where(eq(schema.jobs.id, job.id));
      return;
    }
    // A long job keeps its lock, or another instance would start it a second time.
    const renewal = setInterval(() => {
      this.handle.db
        .update(schema.jobs)
        .set({ lockedUntil: new Date(Date.now() + LOCK_MS) })
        .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.state, "running")))
        .catch((error) => this.log.warn({ err: error, job: job.id }, "the lock of a job could not be renewed"));
    }, LOCK_MS / 3);
    renewal.unref();
    try {
      await traced(`job ${job.kind}`, async () => handler(job), SpanKind.CONSUMER);
      await this.handle.db
        .update(schema.jobs)
        .set({ state: "done", finishedAt: new Date(), lockedUntil: null, lastError: null })
        .where(eq(schema.jobs.id, job.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const final = error instanceof PermanentJobError || job.attempts >= job.maxAttempts;
      this.log[final ? "error" : "warn"](
        { err: error, job: job.id, kind: job.kind, attempt: job.attempts },
        final ? "job failed" : "job will be retried",
      );
      await this.handle.db
        .update(schema.jobs)
        .set(
          final
            ? { state: "failed", finishedAt: new Date(), lockedUntil: null, lastError: message }
            : {
                state: "queued",
                runAt: nextAttemptAt(error, job.attempts),
                lockedUntil: null,
                lastError: message,
              },
        )
        .where(eq(schema.jobs.id, job.id));
    } finally {
      clearInterval(renewal);
    }
  }

  async pending(): Promise<number> {
    const [row] = await this.handle.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.jobs)
      .where(inArray(schema.jobs.state, ["queued", "running"]));
    return row?.n ?? 0;
  }

  /** Runs everything due now, including jobs those jobs enqueue. For tests and one-off commands. */
  async drain(): Promise<void> {
    for (let round = 0; round < 100; round++) {
      const jobs = await this.claim(20);
      if (jobs.length === 0) return;
      for (const job of jobs) await this.run(job);
    }
    throw new Error("Jobs kept creating more jobs");
  }

  async prune(): Promise<void> {
    await this.handle.db
      .delete(schema.jobs)
      .where(and(eq(schema.jobs.state, "done"), lt(schema.jobs.finishedAt, new Date(Date.now() - 24 * 3600_000))));
    await this.handle.db
      .delete(schema.jobs)
      .where(
        and(eq(schema.jobs.state, "failed"), lt(schema.jobs.finishedAt, new Date(Date.now() - 30 * 24 * 3600_000))),
      );
  }
}
