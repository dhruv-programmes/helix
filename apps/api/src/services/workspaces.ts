import { createId, DEFAULT_PREFERENCES, DEFAULT_WORKSPACE_SETTINGS, type Role } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { sql } from "drizzle-orm";

/** A stable hue from a string, so avatars keep their colour everywhere without storing an image. */
export function hueOf(text: string): number {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  return Math.abs(hash) % 360;
}

export const slugify = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "workspace";

export async function createWorkspace(
  tx: Database,
  input: { name: string; isDemo?: boolean },
): Promise<typeof schema.workspaces.$inferSelect> {
  const base = slugify(input.name);
  const [clash] = await tx
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(sql`${schema.workspaces.slug} = ${base}`);
  const id = createId("workspace");
  const [row] = await tx
    .insert(schema.workspaces)
    .values({
      id,
      slug: clash ? `${base}-${id.slice(-5)}` : base,
      name: input.name,
      isDemo: input.isDemo ?? false,
      settings: DEFAULT_WORKSPACE_SETTINGS,
    })
    .returning();
  if (!row) throw new Error("Workspace was not created");
  return row;
}

export async function createUser(
  tx: Database,
  input: { email: string; name: string; passwordHash: string },
): Promise<typeof schema.users.$inferSelect> {
  const email = input.email.trim().toLowerCase();
  const [row] = await tx
    .insert(schema.users)
    .values({ id: createId("user"), email, name: input.name, hue: hueOf(email), passwordHash: input.passwordHash })
    .returning();
  if (!row) throw new Error("User was not created");
  return row;
}

export async function addMember(
  tx: Database,
  workspaceId: string,
  userId: string,
  role: Role,
): Promise<typeof schema.memberships.$inferSelect> {
  const [row] = await tx
    .insert(schema.memberships)
    .values({ workspaceId, userId, role, preferences: DEFAULT_PREFERENCES })
    .returning();
  if (!row) throw new Error("Membership was not created");
  return row;
}
