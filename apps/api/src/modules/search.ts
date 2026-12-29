import { OBJECT_TYPES, type ObjectType } from "@helix/contracts";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { badRequest } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { searchActivity } from "../services/activity-search.ts";
import { searchWorkspace } from "../services/server-search.ts";

/** "issue,document" from the query string. */
function parseTypes(input: string | undefined): ObjectType[] {
  const types = (input ?? "").split(",").flatMap((type) => type.trim() || []);
  const unknown = types.find((type) => !(OBJECT_TYPES as readonly string[]).includes(type));
  if (unknown) throw badRequest(`"${unknown}" is not something HELIX can search`, { types: "Unknown type" });
  return types as ObjectType[];
}

export function registerSearch(app: FastifyInstance, ctx: AppContext): void {
  endpoint(app, ctx, "search.query", async ({ caller, query }) => {
    const types = parseTypes(query.types);
    const [hits, activity] = await Promise.all([
      searchWorkspace(ctx, caller.workspaceId, { q: query.q, types, limit: query.limit }),
      types.length > 0 ? [] : searchActivity(ctx, caller.workspaceId, query.q, caller.userId),
    ]);
    // Matching is by words and spelling. HELIX does not compute embeddings.
    return { hits, activity, semantic: false };
  });
}
