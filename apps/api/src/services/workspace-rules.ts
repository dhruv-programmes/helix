import { schema } from "@helix/db";
import { and, eq, sql } from "drizzle-orm";
import { badRequest, found } from "../kernel/errors.ts";
import type { Write } from "../kernel/write.ts";

/**
 * Makes writes that check a rule across several rows (no loops in a tree, one pending invitation per address) take
 * turns within a workspace. Take it before locking rows, so two writes never wait for each other. Held until commit.
 */
export async function takeTurns(w: Write, scope: string): Promise<void> {
  await w.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${w.workspaceId}:${scope}`}, 0))`);
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Fields whose value differs, for audit entries and activity. A field left out of `after` is not a change. */
export function changedFields<T extends object>(
  before: T,
  after: Partial<T>,
  fields = Object.keys(after) as (keyof T)[],
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of fields)
    if (after[field] !== undefined && !same(before[field], after[field]))
      changes[String(field)] = { from: before[field], to: after[field] };
  return changes;
}

export async function assertActiveMember(w: Write, userId: string | null | undefined, field: string): Promise<void> {
  if (!userId) return;
  const [member] = await w.tx
    .select({ id: schema.memberships.userId })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.workspaceId, w.workspaceId),
        eq(schema.memberships.userId, userId),
        eq(schema.memberships.active, true),
      ),
    );
  if (!member)
    throw badRequest("That person is not an active member of this workspace", { [field]: "Not an active member" });
}

/** A project of this workspace that still accepts new things. */
export async function requireLiveProject(w: Write, projectId: string): Promise<typeof schema.projects.$inferSelect> {
  const [row] = await w.tx
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, w.workspaceId), eq(schema.projects.id, projectId)));
  const project = found(row, "Project");
  if (project.archivedAt)
    throw badRequest("This project is archived. Restore it before adding to it.", { projectId: "Archived" });
  return project;
}
