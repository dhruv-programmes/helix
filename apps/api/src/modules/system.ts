import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authenticate } from "../kernel/auth.ts";
import type { AppContext } from "../kernel/context.ts";
import { endpoint } from "../kernel/http.ts";

export function registerSystem(app: FastifyInstance, ctx: AppContext): void {
  const works = (check: Promise<unknown>) =>
    check.then(
      () => true,
      () => false,
    );

  endpoint(app, ctx, "system.health", async ({ request, reply }) => {
    const [caller, database, storage, jobsPending] = await Promise.all([
      authenticate(ctx, request).catch(() => null),
      works(ctx.db.execute(sql`select 1`)),
      works(ctx.storage.check()),
      ctx.jobs.pending().catch(() => 0),
    ]);
    // Docker and Kubernetes look at the status alone, and without its database HELIX cannot answer anybody.
    if (!database) reply.status(503);
    return {
      status: database && storage ? ("ok" as const) : ("degraded" as const),
      database,
      storage,
      details: caller && {
        version: ctx.version,
        jobsPending,
        uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000),
      },
    };
  });
}
