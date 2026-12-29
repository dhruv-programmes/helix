import type { ExecutionEvent, SyncDelta } from "@helix/contracts";
import { type DatabaseHandle, schema } from "@helix/db";
import { and, asc, eq, gt } from "drizzle-orm";
import type { Logger } from "pino";
import { toExecutionEvent } from "./serialize.ts";
import { EXECUTION_CHANNEL, SYNC_CHANNEL } from "./write.ts";

export interface SyncSubscriber {
  workspaceId: string;
  userId: string | null;
  /** Highest seq this client already has. Advanced as deltas are sent. */
  seq: number;
  send(delta: SyncDelta): void;
}

/** Execution events are streamed only to people looking at that execution. */
export interface ExecutionSubscriber {
  workspaceId: string;
  executionId: string;
  send(events: ExecutionEvent[]): void;
  /** Ends the stream. The client opens another and first reads what it has missed. */
  end(): void;
}
/** How long to wait before reading the log again when that failed, as it does while the database restarts. */
const RETRY_MS = 2000;

/** What a client may see of one log row. Someone else's personal change becomes an empty delta, so seq stays gap-free. */
export function visibleDelta(row: typeof schema.syncLog.$inferSelect, userId: string | null): SyncDelta {
  const allowed = row.audienceUserId === null || row.audienceUserId === userId;
  return { seq: row.seq, changes: allowed ? row.changes : [], mutationId: allowed ? row.mutationId : null };
}

/**
 * Fans committed changes out to connected clients. Postgres NOTIFY carries only the workspace id; the rows are
 * read from the log, so several API instances work without another message broker and nothing is lost if a
 * notification is dropped: the next one, or the client's own reconnect, catches up from the log. Notifications sent
 * while the connection to Postgres was broken are lost, so everything is caught up when it is back.
 */
export class SyncHub {
  private readonly subscribers = new Map<string, Set<SyncSubscriber>>();
  private readonly executions = new Map<string, Set<ExecutionSubscriber>>();
  private readonly draining = new Map<string, boolean>();
  /** Workspaces whose last drain failed, each with the next attempt. */
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private stops: (() => Promise<void>)[] = [];

  constructor(
    private readonly handle: DatabaseHandle,
    private readonly log: Logger,
  ) {}

  async start(): Promise<void> {
    this.stops.push(
      await this.handle.listen(
        SYNC_CHANNEL,
        (workspaceId) => void this.drain(workspaceId),
        () => {
          for (const workspaceId of this.subscribers.keys()) void this.drain(workspaceId);
        },
      ),
    );
    this.stops.push(
      await this.handle.listen(
        EXECUTION_CHANNEL,
        (payload) => void this.drainExecution(payload),
        () => {
          for (const set of this.executions.values()) for (const subscriber of set) subscriber.end();
        },
      ),
    );
  }

  async stop(): Promise<void> {
    for (const retry of this.retries.values()) clearTimeout(retry);
    this.retries.clear();
    await Promise.all(this.stops.map((stop) => stop()));
    this.stops = [];
  }

  subscribe(subscriber: SyncSubscriber): () => void {
    const set = this.subscribers.get(subscriber.workspaceId) ?? new Set();
    set.add(subscriber);
    this.subscribers.set(subscriber.workspaceId, set);
    // Closes the gap between the client's last seq and the moment it subscribed.
    void this.drain(subscriber.workspaceId);
    return () => {
      set.delete(subscriber);
      if (set.size === 0) this.subscribers.delete(subscriber.workspaceId);
    };
  }

  subscribeExecution(subscriber: ExecutionSubscriber): () => void {
    const set = this.executions.get(subscriber.executionId) ?? new Set();
    set.add(subscriber);
    this.executions.set(subscriber.executionId, set);
    return () => {
      set.delete(subscriber);
      if (set.size === 0) this.executions.delete(subscriber.executionId);
    };
  }

  get connections(): number {
    let total = 0;
    for (const set of this.subscribers.values()) total += set.size;
    return total;
  }

  /** One drain per workspace at a time; a notification that arrives meanwhile triggers exactly one more pass. */
  private async drain(workspaceId: string): Promise<void> {
    if (this.draining.has(workspaceId)) {
      this.draining.set(workspaceId, true);
      return;
    }
    this.draining.set(workspaceId, false);
    try {
      do {
        this.draining.set(workspaceId, false);
        const set = this.subscribers.get(workspaceId);
        if (!set || set.size === 0) return this.settle(workspaceId);
        const from = Math.min(...[...set].map((s) => s.seq));
        const rows = await this.handle.db
          .select()
          .from(schema.syncLog)
          .where(and(eq(schema.syncLog.workspaceId, workspaceId), gt(schema.syncLog.seq, from)))
          .orderBy(asc(schema.syncLog.seq))
          .limit(500);
        for (const row of rows) {
          for (const subscriber of set) {
            if (row.seq <= subscriber.seq) continue;
            subscriber.seq = row.seq;
            subscriber.send(visibleDelta(row, subscriber.userId));
          }
        }
        if (rows.length === 500) this.draining.set(workspaceId, true);
      } while (this.draining.get(workspaceId));
      this.settle(workspaceId);
    } catch (error) {
      // Once is enough: the database may be away for a while.
      if (!this.retries.has(workspaceId))
        this.log.error({ err: error, workspaceId }, "could not deliver sync changes, trying again");
      this.settle(workspaceId);
      const retry = setTimeout(() => void this.drain(workspaceId), RETRY_MS);
      retry.unref();
      this.retries.set(workspaceId, retry);
    } finally {
      this.draining.delete(workspaceId);
    }
  }
  private settle(workspaceId: string): void {
    clearTimeout(this.retries.get(workspaceId));
    this.retries.delete(workspaceId);
  }

  /** Payload: "<executionId>:<firstSeq>:<lastSeq>". */
  private async drainExecution(payload: string): Promise<void> {
    const [executionId, first, last] = payload.split(":");
    const set = executionId ? this.executions.get(executionId) : undefined;
    if (!executionId || !set?.size) return;
    try {
      const rows = await this.handle.db
        .select()
        .from(schema.executionEvents)
        .where(
          and(eq(schema.executionEvents.executionId, executionId), gt(schema.executionEvents.seq, Number(first) - 1)),
        )
        .orderBy(asc(schema.executionEvents.seq))
        .limit(Number(last) - Number(first) + 1);
      const events = rows.map(toExecutionEvent);
      for (const subscriber of set) subscriber.send(events);
    } catch (error) {
      this.log.error({ err: error, executionId }, "could not deliver execution events");
    }
  }
}
