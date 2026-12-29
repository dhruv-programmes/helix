import { createId, type ObjectRef, type ObjectType, parseReferences } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { toLink } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { takeTurns } from "./workspace-rules.ts";

/** Tables behind the object types that text can refer to. Used to drop references to things outside the workspace. */
const TARGETS = {
  issue: schema.issues,
  project: schema.projects,
  document: schema.documents,
  feedback: schema.feedback,
  customer: schema.customers,
  execution: schema.executions,
  pull_request: schema.pullRequests,
  agent: schema.agents,
} as const;

async function existing(w: Write, refs: ObjectRef[]): Promise<ObjectRef[]> {
  const kept: ObjectRef[] = [];
  for (const [type, table] of Object.entries(TARGETS)) {
    const ids = refs.filter((ref) => ref.type === type).map((ref) => ref.id);
    if (ids.length === 0) continue;
    const rows = await w.tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.workspaceId, w.workspaceId), inArray(table.id, ids)));
    kept.push(...rows.map((row) => ({ type: type as ObjectType, id: row.id })));
  }
  return kept;
}

/** Issue ids by identifier. An issue that moved to another project is still found under its earlier identifiers. */
export async function issueIdsByIdentifier(
  on: Database,
  workspaceId: string,
  identifiers: string[],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  if (identifiers.length === 0) return ids;
  const current = await on
    .select({ id: schema.issues.id, identifier: schema.issues.identifier })
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, workspaceId), inArray(schema.issues.identifier, identifiers)));
  for (const row of current) ids.set(row.identifier, row.id);
  const missing = identifiers.filter((identifier) => !ids.has(identifier));
  if (missing.length === 0) return ids;

  // Text is full of things that only look like identifiers (UTF-8, SHA-256). Search history just for numbers a
  // project here has really given out.
  const projects = await on
    .select({ key: schema.projects.key, next: schema.projects.nextIssueNumber })
    .from(schema.projects)
    .where(eq(schema.projects.workspaceId, workspaceId));
  const next = new Map(projects.map((project) => [project.key, project.next]));
  const moved = missing.filter((identifier) => {
    const [key = "", number] = identifier.split("-");
    return Number(number) < (next.get(key) ?? 0);
  });
  if (moved.length === 0) return ids;
  const from = sql<string>`${schema.activity.data} -> 'changes' -> 'identifier' ->> 'from'`;
  const history = await on
    .select({ id: schema.activity.subjectId, identifier: from })
    .from(schema.activity)
    .where(
      and(
        eq(schema.activity.workspaceId, workspaceId),
        eq(schema.activity.subjectType, "issue"),
        eq(schema.activity.verb, "issue.updated"),
        inArray(from, moved),
      ),
    );
  for (const row of history) ids.set(row.identifier, row.id);
  return ids;
}

export function hasReferences(markdown: string): boolean {
  const { refs, identifiers } = parseReferences(markdown);
  return refs.length > 0 || identifiers.length > 0;
}

/** People mentioned in a text, each once. */
export const mentionedUsers = (markdown: string): string[] =>
  parseReferences(markdown)
    .refs.filter((ref) => ref.type === "user")
    .map((ref) => ref.id);

/**
 * Makes the "mentions" links of an object match its text, and returns everyone the text mentions. Pass several texts
 * when more than one can justify a link. Links of other kinds (blocks, relates…) are set by people and left alone.
 */
export async function syncReferences(
  w: Write,
  source: ObjectRef,
  markdown: string | readonly string[],
): Promise<{ mentionedUserIds: string[] }> {
  // Parsed one by one: an unclosed code block in one text must not hide references in the next.
  const parsed = (typeof markdown === "string" ? [markdown] : markdown).map(parseReferences);
  const refs = [...new Map(parsed.flatMap((p) => p.refs).map((ref) => [`${ref.type}/${ref.id}`, ref])).values()];
  const byIdentifier = await issueIdsByIdentifier(w.tx, w.workspaceId, [
    ...new Set(parsed.flatMap((p) => p.identifiers)),
  ]);
  const objects = await existing(w, refs);
  const wanted = new Map<string, ObjectRef>();
  for (const ref of [...objects, ...[...byIdentifier.values()].map((id) => ({ type: "issue" as const, id }))]) {
    if (ref.type !== source.type || ref.id !== source.id) wanted.set(`${ref.type}/${ref.id}`, ref);
  }

  const current = await w.tx
    .select()
    .from(schema.links)
    .where(
      and(
        eq(schema.links.workspaceId, w.workspaceId),
        eq(schema.links.sourceType, source.type),
        eq(schema.links.sourceId, source.id),
        eq(schema.links.kind, "mentions"),
      ),
    );
  const kept = new Set<string>();
  for (const link of current) {
    const key = `${link.targetType}/${link.targetId}`;
    if (wanted.has(key)) kept.add(key);
    else {
      await w.tx.delete(schema.links).where(eq(schema.links.id, link.id));
      w.remove("links", link.id);
    }
  }
  for (const [key, target] of wanted) {
    if (kept.has(key)) continue;
    const [link] = await w.tx
      .insert(schema.links)
      .values({
        id: createId("link"),
        workspaceId: w.workspaceId,
        sourceType: source.type,
        sourceId: source.id,
        targetType: target.type,
        targetId: target.id,
        kind: "mentions",
      })
      .onConflictDoNothing()
      .returning();
    if (link) w.upsert("links", toLink(link));
  }
  return { mentionedUserIds: refs.filter((ref) => ref.type === "user").map((ref) => ref.id) };
}

/**
 * Objects whose own text people write, next to the comments. Feedback and pull requests are left out: customers and
 * agents write those bodies, and what they happen to name links nothing.
 */
const OWN_TEXT = {
  issue: { table: schema.issues, text: schema.issues.description },
  document: { table: schema.documents, text: schema.documents.body },
} as const;

/**
 * Like syncReferences, for an object people comment on. A reference in a comment links the commented object, so the
 * links must match its own text and every comment together: neither may remove a link the other still justifies.
 */
export async function syncDiscussionReferences(w: Write, source: ObjectRef): Promise<void> {
  await takeTurns(w, `references:${source.type}/${source.id}`);
  const comments = await w.tx
    .select({ text: schema.comments.body })
    .from(schema.comments)
    .where(
      and(
        eq(schema.comments.workspaceId, w.workspaceId),
        eq(schema.comments.subjectType, source.type),
        eq(schema.comments.subjectId, source.id),
      ),
    );
  const own = OWN_TEXT[source.type as keyof typeof OWN_TEXT];
  const [body] = own
    ? await w.tx
        .select({ text: own.text })
        .from(own.table)
        .where(and(eq(own.table.workspaceId, w.workspaceId), eq(own.table.id, source.id)))
    : [];
  await syncReferences(
    w,
    source,
    [...(body ? [body] : []), ...comments].map((row) => row.text),
  );
}
