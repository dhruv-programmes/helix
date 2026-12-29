import {
  type Actor,
  createId,
  type Notification,
  type ObjectType,
  type SyncChange,
  type SyncCollection,
  type SyncEntity,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq, sql } from "drizzle-orm";
import { traced } from "../telemetry.ts";
import type { AppContext, Caller } from "./context.ts";
import { toNotification } from "./serialize.ts";

/** Things that happened, for automations and webhooks. Stored in the same transaction as the change itself. */
export interface DomainEvent {
  /** "issue.created", "execution.ready", … A superset of WEBHOOK_EVENTS and AUTOMATION_TRIGGERS. */
  name: string;
  subject: { type: ObjectType; id: string };
  projectId: string | null;
  payload: Record<string, unknown>;
}

export const DOMAIN_EVENT_JOB = "domain_event";
export const SYNC_CHANNEL = "helix_sync";
export const EXECUTION_CHANNEL = "helix_execution";

/**
 * The only way to change workspace data. Everything recorded on it commits or rolls back together:
 * the rows, the sync delta clients receive, activity, notifications, audit entries, background jobs
 * and search text.
 */
export class Write {
  private readonly changes: SyncChange[] = [];
  private readonly personal = new Map<string, SyncChange[]>();
  private readonly after: (() => void | Promise<void>)[] = [];

  constructor(
    readonly ctx: AppContext,
    readonly caller: Caller,
    /** Use this handle for every query inside the write, never `ctx.db`. */
    readonly tx: Database,
  ) {}

  get workspaceId() {
    return this.caller.workspaceId;
  }

  /** Tells every connected client about a changed row. The last upsert of a row wins. */
  upsert<C extends Exclude<SyncCollection, "notifications">>(collection: C, data: SyncEntity<C>): void {
    this.replace(this.changes, { collection, op: "upsert", id: data.id, data } as SyncChange);
  }

  remove(collection: Exclude<SyncCollection, "notifications">, id: string): void {
    this.replace(this.changes, { collection, op: "delete", id } as SyncChange);
  }

  private replace(list: SyncChange[], change: SyncChange) {
    const index = list.findIndex((existing) => existing.collection === change.collection && existing.id === change.id);
    if (index >= 0) list.splice(index, 1);
    list.push(change);
  }

  async activity(entry: {
    subject: { type: ObjectType; id: string };
    projectId?: string | null;
    verb: string;
    data?: Record<string, unknown>;
    actor?: Actor;
  }): Promise<void> {
    await this.tx.insert(schema.activity).values({
      id: createId("activity"),
      workspaceId: this.workspaceId,
      subjectType: entry.subject.type,
      subjectId: entry.subject.id,
      projectId: entry.projectId ?? null,
      actor: entry.actor ?? this.caller.actor,
      verb: entry.verb,
      data: entry.data ?? {},
    });
  }

  /** Never notifies the person who caused the change, and skips anyone without active membership. */
  async notify(
    userIds: Iterable<string | null | undefined>,
    entry: {
      kind: Notification["kind"];
      title: string;
      body?: string;
      subject: { type: ObjectType; id: string };
      /** The comment that `body` quotes, so that the quote can go with it. */
      commentId?: string | undefined;
    },
  ): Promise<void> {
    const targets = new Set([...userIds].filter((id): id is string => Boolean(id) && id !== this.caller.userId));
    for (const userId of targets) {
      const [member] = await this.tx
        .select({ userId: schema.memberships.userId })
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.workspaceId, this.workspaceId),
            eq(schema.memberships.userId, userId),
            eq(schema.memberships.active, true),
          ),
        );
      if (!member) continue;
      const [row] = await this.tx
        .insert(schema.notifications)
        .values({
          id: createId("notification"),
          workspaceId: this.workspaceId,
          userId,
          kind: entry.kind,
          title: entry.title,
          body: entry.body ?? "",
          subjectType: entry.subject.type,
          subjectId: entry.subject.id,
          commentId: entry.commentId ?? null,
          actor: this.caller.actor,
        })
        .returning();
      if (row)
        this.personalChange(userId, {
          collection: "notifications",
          op: "upsert",
          id: row.id,
          data: toNotification(row),
        });
    }
  }

  /** A change only one person may see. */
  personalChange(userId: string, change: Extract<SyncChange, { collection: "notifications" | "views" }>): void {
    const list = this.personal.get(userId) ?? [];
    this.replace(list, change);
    this.personal.set(userId, list);
  }

  /**
   * Takes what was sent about these objects before out of the log. For a write that publishes them again without
   * something, so that a client catching up does not read it there. `since` saves looking through older entries.
   */
  async forgetSent(ids: string[], since?: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.tx.execute(sql`
      update sync_log set changes = coalesce(
        (select jsonb_agg(change) from jsonb_array_elements(changes) change where change->>'id' not in ${ids}), '[]')
      where workspace_id = ${this.workspaceId}
        ${since ? sql`and created_at >= ${since.toISOString()}::timestamptz` : sql``}
        and exists (select 1 from jsonb_array_elements(changes) change where change->>'id' in ${ids})`);
  }

  async audit(
    action: string,
    target?: { type: string; id: string },
    data: Record<string, unknown> = {},
  ): Promise<void> {
    await this.tx.insert(schema.auditLog).values({
      id: createId("audit"),
      workspaceId: this.workspaceId,
      actor: this.caller.actor,
      action,
      targetType: target?.type ?? null,
      targetId: target?.id ?? null,
      ip: this.caller.ip,
      data,
    });
  }

  /** Runs a background job once this write commits. At most one unfinished job exists per `dedupeKey`. */
  async enqueue(
    kind: string,
    payload: Record<string, unknown>,
    options: { runAt?: Date; dedupeKey?: string; maxAttempts?: number } = {},
  ): Promise<void> {
    await this.ctx.jobs.insert(this.tx, { kind, payload, workspaceId: this.workspaceId, ...options });
    this.afterCommit(() => this.ctx.jobs.wake());
  }

  /** Feeds automations and webhooks. */
  async event(event: DomainEvent): Promise<void> {
    await this.enqueue(DOMAIN_EVENT_JOB, {
      ...event,
      actor: this.caller.actor,
      automationDepth: this.caller.automationDepth,
    });
  }

  /** Makes text findable through server search. An empty title and body removes it. */
  async index(entry: {
    type: ObjectType;
    id: string;
    title: string;
    body: string;
    parent?: { type: ObjectType; id: string } | null;
  }): Promise<void> {
    const key = and(
      eq(schema.searchDocuments.workspaceId, this.workspaceId),
      eq(schema.searchDocuments.type, entry.type),
      eq(schema.searchDocuments.id, entry.id),
    );
    if (!entry.title && !entry.body) {
      await this.tx.delete(schema.searchDocuments).where(key);
      return;
    }
    // Postgres text cannot hold NUL, and captured logs sometimes do.
    const values = {
      title: entry.title.replaceAll("\0", ""),
      body: entry.body.replaceAll("\0", ""),
      parentType: entry.parent?.type ?? null,
      parentId: entry.parent?.id ?? null,
      updatedAt: new Date(),
    };
    await this.tx
      .insert(schema.searchDocuments)
      .values({ workspaceId: this.workspaceId, type: entry.type, id: entry.id, ...values })
      .onConflictDoUpdate({
        target: [schema.searchDocuments.workspaceId, schema.searchDocuments.type, schema.searchDocuments.id],
        set: values,
      });
  }

  /** For effects outside the database. Runs only if the transaction commits. */
  afterCommit(effect: () => void | Promise<void>): void {
    this.after.push(effect);
  }

  /** Writes the sync log. Called once, last, so the workspace row lock is held as briefly as possible. */
  async flush(): Promise<void> {
    const batches: { changes: SyncChange[]; audience: string | null }[] = [];
    if (this.changes.length > 0) batches.push({ changes: this.changes, audience: null });
    for (const [audience, changes] of this.personal) batches.push({ changes, audience });
    if (batches.length === 0) return;
    const [workspace] = await this.tx
      .update(schema.workspaces)
      .set({ seq: sql`${schema.workspaces.seq} + ${batches.length}` })
      .where(eq(schema.workspaces.id, this.workspaceId))
      .returning({ seq: schema.workspaces.seq });
    if (!workspace) throw new Error("Workspace disappeared during a write");
    const first = workspace.seq - batches.length + 1;
    await this.tx.insert(schema.syncLog).values(
      batches.map((batch, i) => ({
        workspaceId: this.workspaceId,
        seq: first + i,
        changes: batch.changes,
        audienceUserId: batch.audience,
        mutationId: this.caller.mutationId,
      })),
    );
    await this.tx.execute(sql`select pg_notify(${SYNC_CHANNEL}, ${this.workspaceId})`);
  }

  async runAfterCommit(): Promise<void> {
    for (const effect of this.after) {
      try {
        await effect();
      } catch (error) {
        this.ctx.log.error({ err: error }, "after-commit effect failed");
      }
    }
  }
}

/** Opens a transaction, runs `work`, and publishes what it recorded. */
export async function write<T>(ctx: AppContext, caller: Caller, work: (w: Write) => Promise<T>): Promise<T> {
  let handle: Write | undefined;
  const result = await traced("write", () =>
    ctx.db.transaction(async (tx) => {
      handle = new Write(ctx, caller, tx as unknown as Database);
      const value = await work(handle);
      await handle.flush();
      return value;
    }),
  );
  await handle?.runAfterCommit();
  return result;
}
