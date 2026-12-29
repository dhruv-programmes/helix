import {
  API_PREFIX,
  type Bootstrap,
  DEFAULT_PREFERENCES,
  LONG_JOB_KINDS,
  OPEN_ISSUE_STATUSES,
  patchPreferences,
  type SyncCollection,
  type SyncTables,
} from "@helix/contracts";
import { schema } from "@helix/db";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { assertSameWorkspace, authenticate } from "../kernel/auth.ts";
import type { AppContext, Caller } from "../kernel/context.ts";
import { requireCapability } from "../kernel/context.ts";
import { found, HelixError, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { visibleDelta } from "../kernel/hub.ts";
import * as to from "../kernel/serialize.ts";

/** Far more than the tabs one person has open: the tabs of a browser share one stream for each workspace. */
const MAX_STREAMS = 50;
/** Rows per collection in one snapshot. Open work first, then the newest; the rest stay reachable through server search. */
const LIMITS: Partial<Record<SyncCollection, number>> = {
  issues: 20_000,
  feedback: 10_000,
  customers: 10_000,
  links: 40_000,
  executions: 5_000,
  pullRequests: 5_000,
  documents: 10_000,
  errorGroups: 5_000,
  notifications: 500,
};
const MAX_GAP = 1000;

function omit<T extends Record<string, unknown>, K extends keyof T>(columns: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...columns };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Agents and checks at work on each runner. Pushing and merging have a slot of their own and do not count. */
export async function activeCounts(db: AppContext["db"], workspaceId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ id: schema.runnerJobs.claimedBy, n: sql<number>`count(*)::int` })
    .from(schema.runnerJobs)
    .where(
      and(
        eq(schema.runnerJobs.workspaceId, workspaceId),
        eq(schema.runnerJobs.state, "claimed"),
        inArray(schema.runnerJobs.kind, LONG_JOB_KINDS),
      ),
    )
    .groupBy(schema.runnerJobs.claimedBy);
  return new Map(rows.filter((r) => r.id).map((r) => [r.id as string, r.n]));
}

export async function loadBootstrap(ctx: AppContext, caller: Caller): Promise<Bootstrap> {
  const ws = caller.workspaceId;
  // One repeatable-read snapshot: `seq` and every table describe the same instant, so no change is missed or doubled.
  return ctx.db.transaction(
    async (rawTx) => {
      const tx = rawTx as unknown as AppContext["db"];
      const [workspace] = await tx.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws));
      const current = found(workspace, "Workspace");
      const members = await tx
        .select({ user: schema.users, membership: schema.memberships })
        .from(schema.memberships)
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(eq(schema.memberships.workspaceId, ws));
      const me = members.find((m) => m.user.id === caller.userId);
      const truncated: string[] = [];
      const cap = <T>(name: SyncCollection, rows: T[]): T[] => {
        const limit = LIMITS[name];
        if (limit === undefined || rows.length <= limit) return rows;
        truncated.push(name);
        return rows.slice(0, limit);
      };
      const take = (name: SyncCollection) => (LIMITS[name] ?? 0) + 1;
      const s = schema;
      const counts = await activeCounts(tx, ws);

      const tables: SyncTables = {
        workspaces: [to.toWorkspace(current)],
        users: members.map((m) => to.toUser(m.user, m.membership)),
        projects: (
          await tx.select().from(s.projects).where(eq(s.projects.workspaceId, ws)).orderBy(asc(s.projects.name))
        ).map(to.toProject),
        repositories: (await tx.select().from(s.repositories).where(eq(s.repositories.workspaceId, ws))).map(
          to.toRepository,
        ),
        applications: (await tx.select().from(s.applications).where(eq(s.applications.workspaceId, ws))).map(
          to.toApplication,
        ),
        labels: (await tx.select().from(s.labels).where(eq(s.labels.workspaceId, ws)).orderBy(asc(s.labels.name))).map(
          to.toLabel,
        ),
        issues: cap(
          "issues",
          await tx
            .select(omit(getTableColumns(s.issues), "description", "environmentInfo"))
            .from(s.issues)
            .where(eq(s.issues.workspaceId, ws))
            // What is left out of a very large workspace is work that is done, never work that is open.
            .orderBy(notInArray(s.issues.status, [...OPEN_ISSUE_STATUSES]), desc(s.issues.updatedAt))
            .limit(take("issues")),
        ).map(to.toIssue),
        links: cap(
          "links",
          await tx
            .select()
            .from(s.links)
            .where(eq(s.links.workspaceId, ws))
            .orderBy(desc(s.links.createdAt))
            .limit(take("links")),
        ).map(to.toLink),
        customers: cap(
          "customers",
          await tx
            .select()
            .from(s.customers)
            .where(eq(s.customers.workspaceId, ws))
            .orderBy(desc(s.customers.updatedAt))
            .limit(take("customers")),
        ).map(to.toCustomer),
        feedback: cap(
          "feedback",
          await tx
            .select(omit(getTableColumns(s.feedback), "body", "environmentInfo", "customFields"))
            .from(s.feedback)
            .where(eq(s.feedback.workspaceId, ws))
            .orderBy(ne(s.feedback.status, "new"), desc(s.feedback.createdAt))
            .limit(take("feedback")),
        ).map(to.toFeedback),
        errorGroups: cap(
          "errorGroups",
          await tx
            .select()
            .from(s.errorGroups)
            .where(eq(s.errorGroups.workspaceId, ws))
            .orderBy(isNotNull(s.errorGroups.ignoredAt), desc(s.errorGroups.lastSeenAt))
            .limit(take("errorGroups")),
        ).map(to.toErrorGroup),
        agents: (await tx.select().from(s.agents).where(eq(s.agents.workspaceId, ws)).orderBy(asc(s.agents.name))).map(
          to.toAgent,
        ),
        runners: (
          await tx.select().from(s.runners).where(eq(s.runners.workspaceId, ws)).orderBy(asc(s.runners.name))
        ).map((r) => to.toRunner(r, counts.get(r.id) ?? 0)),
        executions: cap(
          "executions",
          await tx
            .select(
              omit(
                getTableColumns(s.executions),
                "instructions",
                "prompt",
                "permissions",
                "limits",
                "commits",
                "sessionRef",
                "agentSummary",
                "requestedRunnerId",
              ),
            )
            .from(s.executions)
            .where(eq(s.executions.workspaceId, ws))
            .orderBy(desc(s.executions.createdAt))
            .limit(take("executions")),
        ).map(to.toExecution),
        pullRequests: cap(
          "pullRequests",
          await tx
            .select(omit(getTableColumns(s.pullRequests), "body", "commits"))
            .from(s.pullRequests)
            .where(eq(s.pullRequests.workspaceId, ws))
            .orderBy(desc(s.pullRequests.updatedAt))
            .limit(take("pullRequests")),
        ).map(to.toPullRequest),
        documents: cap(
          "documents",
          await tx
            .select(omit(getTableColumns(s.documents), "body"))
            .from(s.documents)
            .where(eq(s.documents.workspaceId, ws))
            .orderBy(desc(s.documents.updatedAt))
            .limit(take("documents")),
        ).map(to.toDocument),
        views: (
          await tx
            .select()
            .from(s.savedViews)
            .where(
              and(
                eq(s.savedViews.workspaceId, ws),
                or(eq(s.savedViews.shared, true), eq(s.savedViews.ownerId, caller.userId ?? "")),
              ),
            )
        ).map(to.toView),
        automations: (
          await tx
            .select()
            .from(s.automations)
            .where(eq(s.automations.workspaceId, ws))
            .orderBy(asc(s.automations.name))
        ).map(to.toAutomation),
        integrations: (await tx.select().from(s.integrations).where(eq(s.integrations.workspaceId, ws))).map(
          to.toIntegration,
        ),
        notifications: caller.userId
          ? cap(
              "notifications",
              await tx
                .select()
                .from(s.notifications)
                .where(
                  and(
                    eq(s.notifications.workspaceId, ws),
                    eq(s.notifications.userId, caller.userId),
                    isNull(s.notifications.archivedAt),
                  ),
                )
                .orderBy(desc(s.notifications.createdAt))
                .limit(take("notifications")),
            ).map(to.toNotification)
          : [],
      };
      return {
        seq: current.seq,
        workspace: to.toWorkspace(current),
        me: { userId: caller.userId ?? "", preferences: { ...DEFAULT_PREFERENCES, ...me?.membership.preferences } },
        tables,
        truncated,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** Changes after `since`, or null when they are too many or already pruned and the client must start over. */
async function changesSince(
  ctx: AppContext,
  workspaceId: string,
  since: number,
): Promise<{ seq: number; rows: (typeof schema.syncLog.$inferSelect)[] | null }> {
  const [workspace] = await ctx.db
    .select({ seq: schema.workspaces.seq })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId));
  const { seq } = found(workspace, "Workspace");
  if (since === seq) return { seq, rows: [] };
  if (since > seq || seq - since > MAX_GAP) return { seq, rows: null };
  const rows = await ctx.db
    .select()
    .from(schema.syncLog)
    .where(and(eq(schema.syncLog.workspaceId, workspaceId), gt(schema.syncLog.seq, since)))
    .orderBy(asc(schema.syncLog.seq));
  // The log is pruned by age. A missing first row means the client has been away longer than that.
  return rows[0]?.seq === since + 1 ? { seq: rows.at(-1)?.seq ?? seq, rows } : { seq, rows: null };
}

export function registerSync(app: FastifyInstance, ctx: AppContext): void {
  endpoint(app, ctx, "sync.bootstrap", async ({ caller }) => loadBootstrap(ctx, caller), { trusted: true });

  endpoint(
    app,
    ctx,
    "sync.since",
    async ({ caller, query }) => {
      const { seq, rows } = await changesSince(ctx, caller.workspaceId, query.since);
      return rows
        ? { reset: false as const, seq, deltas: rows.map((row) => visibleDelta(row, caller.userId)) }
        : { reset: true as const, seq };
    },
    { trusted: true },
  );

  endpoint(app, ctx, "preferences.update", async ({ caller, body }) => {
    const where = and(
      eq(schema.memberships.workspaceId, caller.workspaceId),
      eq(schema.memberships.userId, caller.userId as string),
    );
    return ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ preferences: schema.memberships.preferences })
        .from(schema.memberships)
        .where(where)
        .for("update");
      const before = { ...DEFAULT_PREFERENCES, ...found(row, "Membership").preferences };
      const preferences = patchPreferences(before, body);
      await tx.update(schema.memberships).set({ preferences }).where(where);
      return preferences;
    });
  });

  /** Open streams of each person or token on this instance. */
  const streams = new Map<string, number>();
  /** One long-lived response per open tab. Everything a client needs to stay current arrives here. */
  app.get(`${API_PREFIX}/sync/stream`, { schema: { hide: true } }, async (request, reply) => {
    const raw = reply.raw;
    let isOver = false;
    const stops: (() => void)[] = [];
    /** Ends the stream for good, whoever ends it. A write after this would be an error nobody handles. */
    const stop = () => {
      if (isOver) return;
      isOver = true;
      for (const release of stops) release();
      if (raw.destroyed || raw.writableEnded) return;
      // A client that stopped reading would keep a polite end waiting for ever.
      if (raw.writableLength > 0) raw.destroy();
      else if (raw.headersSent) raw.end();
    };
    // Before anything is awaited: somebody who leaves meanwhile would otherwise stay subscribed.
    raw.on("close", stop);
    raw.on("error", stop);

    const caller = await authenticate(ctx, request);
    if (!caller) throw unauthorized();
    requireCapability(caller, "workspace.read");
    const query = request.query as { since?: string; execution?: string; workspace?: string };
    // Tokens belong to one workspace for good.
    if (caller.userId) assertSameWorkspace(caller, query.workspace);
    let since = Number(request.headers["last-event-id"] ?? query.since ?? 0) || 0;

    let executionId: string | null = null;
    if (query.execution) {
      const [execution] = await ctx.db
        .select({ id: schema.executions.id })
        .from(schema.executions)
        .where(and(eq(schema.executions.workspaceId, caller.workspaceId), eq(schema.executions.id, query.execution)));
      executionId = found(execution, "Execution").id;
    }

    const missed = executionId ? null : await changesSince(ctx, caller.workspaceId, since);
    const who = `${caller.workspaceId}:${caller.actor.id}`;
    const open = streams.get(who) ?? 0;
    if (open >= MAX_STREAMS)
      throw new HelixError("rate_limited", "Too many live connections are open. Close some tabs of HELIX.");
    reply.hijack();
    if (isOver) return;
    streams.set(who, open + 1);
    stops.push(() => {
      const left = (streams.get(who) ?? 1) - 1;
      if (left > 0) streams.set(who, left);
      else streams.delete(who);
    });
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (event: string, data: unknown, id?: number) => {
      if (isOver) return;
      raw.write(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      // A client that stopped reading would otherwise make the server buffer without limit. It reconnects and catches up.
      if (raw.writableLength > 8 * 1024 * 1024) stop();
    };
    raw.write("retry: 2000\n\n");
    if (missed && !missed.rows) {
      since = missed.seq;
      send("reset", { seq: since });
    }
    send("hello", { seq: since });

    stops.push(
      executionId
        ? ctx.hub.subscribeExecution({
            workspaceId: caller.workspaceId,
            executionId,
            send: (events) => send("execution", { executionId, events }),
            end: stop,
          })
        : ctx.hub.subscribe({
            workspaceId: caller.workspaceId,
            userId: caller.userId,
            seq: since,
            send: (delta) => send("delta", delta, delta.seq),
          }),
    );
    // Doubles as a permission check: someone removed or signed out stops receiving within 20 seconds.
    const beat = setInterval(() => {
      void authenticate(ctx, request).then((still) => {
        if (!still) stop();
        else if (!isOver) raw.write(": keep-alive\n\n");
      }, stop);
    }, 20_000);
    stops.push(() => clearInterval(beat));
  });

  ctx.jobs.every("prune-sync-log", 3600_000, async () => {
    await ctx.db.delete(schema.syncLog).where(sql`${schema.syncLog.createdAt} < now() - interval '3 days'`);
    await ctx.db.delete(schema.sessions).where(sql`${schema.sessions.expiresAt} < now()`);
    await ctx.jobs.prune();
  });
}
