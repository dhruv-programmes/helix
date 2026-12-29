import { schema } from "@helix/db";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { loadMetrics } from "../services/metrics.ts";

/** Aggregated metrics. */
export function registerAnalytics(app: FastifyInstance, ctx: AppContext): void {
  endpoint(app, ctx, "analytics.get", async ({ caller, query }) => {
    if (query.projectId) {
      const [project] = await ctx.db
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.workspaceId, caller.workspaceId), eq(schema.projects.id, query.projectId)));
      found(project, "Project");
    }
    return loadMetrics(ctx, caller.workspaceId, query);
  });
}
