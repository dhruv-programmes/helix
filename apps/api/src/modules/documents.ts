import { createId, excerpt, plainText } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { alreadyCreated, badRequest, found, stale } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { iso, toDocument, toDocumentDetail } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { claimFiles } from "../services/images.ts";
import { hasReferences, mentionedUsers, syncDiscussionReferences } from "../services/references.ts";
import { changedFields, requireLiveProject, takeTurns } from "../services/workspace-rules.ts";

type DocumentRow = typeof schema.documents.$inferSelect;

/** The editor saves while people type. One person's edits within this many minutes are one version in the history. */
const VERSION_MINUTES = 5;
const MAX_VERSIONS = 50;
/** Replacing this much at once is not typing: an earlier version was restored, or everything was selected and lost. */
const LARGE_LOSS = 200;
/** How many characters disappear, not counting what stays the same at both ends. */
function lost(before: string, after: string): number {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return before.length - start - end;
}

/** Knowledge documents and their versions. */
export function registerDocuments(app: FastifyInstance, ctx: AppContext): void {
  const { documents, documentVersions, activity } = schema;
  const inWorkspace = (workspaceId: string, id: string) =>
    and(eq(documents.workspaceId, workspaceId), eq(documents.id, id));

  /** An archived document leaves search as well as the sidebar. */
  const index = (w: Write, doc: DocumentRow) =>
    w.index({
      type: "document",
      id: doc.id,
      title: doc.archivedAt ? "" : doc.title,
      body: doc.archivedAt ? "" : plainText(doc.body),
    });

  const contentChanged = async (w: Write, doc: DocumentRow, previousBody: string) => {
    const target = { type: "document" as const, id: doc.id };
    await claimFiles(w, target, doc.body);
    if (hasReferences(previousBody) || hasReferences(doc.body)) await syncDiscussionReferences(w, target);
    const known = new Set(mentionedUsers(previousBody));
    await w.notify(
      mentionedUsers(doc.body).filter((id) => !known.has(id)),
      {
        kind: "mention",
        title: `${w.caller.actor.name} mentioned you in ${doc.title || "Untitled"}`,
        body: doc.excerpt,
        subject: target,
      },
    );
  };

  /** A document and everything nested under it. */
  const subtree = async (w: Write, id: string): Promise<string[]> => {
    const rows = await ctx.handle.rows<{ id: string }>(
      sql`with recursive tree as (
        select id from documents where workspace_id = ${w.workspaceId} and id = ${id}
        union
        select d.id from documents d join tree on d.parent_id = tree.id where d.workspace_id = ${w.workspaceId}
      ) select id from tree`,
      w.tx,
    );
    return rows.map((row) => row.id);
  };

  const requireParent = async (w: Write, id: string): Promise<DocumentRow> => {
    const [row] = await w.tx.select().from(documents).where(inWorkspace(w.workspaceId, id));
    const parent = found(row, "Parent document");
    if (parent.archivedAt)
      throw badRequest(`${parent.title || "The parent document"} is archived. Restore it first, or choose another.`, {
        parentId: "Archived",
      });
    return parent;
  };

  /** Hides or restores a document with what is nested in it. Restoring leaves alone what was archived before it. */
  const setArchived = async (w: Write, doc: DocumentRow, archived: boolean) => {
    const rows = await w.tx
      .update(documents)
      .set({ archivedAt: archived ? new Date() : null })
      .where(
        and(
          eq(documents.workspaceId, w.workspaceId),
          inArray(documents.id, await subtree(w, doc.id)),
          doc.archivedAt ? eq(documents.archivedAt, doc.archivedAt) : isNull(documents.archivedAt),
        ),
      )
      .returning();
    for (const row of rows) {
      w.upsert("documents", toDocument(row));
      await index(w, row);
    }
    await w.activity({
      subject: { type: "document", id: doc.id },
      projectId: doc.projectId,
      verb: archived ? "document.archived" : "document.restored",
      data: { title: doc.title },
    });
    return found(
      rows.find((row) => row.id === doc.id),
      "Document",
    );
  };

  endpoint(app, ctx, "documents.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      if (body.parentId) await takeTurns(w, "document-tree");
      const parent = body.parentId ? await requireParent(w, body.parentId) : null;
      const projectId = body.projectId === undefined ? (parent?.projectId ?? null) : body.projectId;
      if (projectId) await requireLiveProject(w, projectId);
      const [doc] = await w.tx
        .insert(documents)
        .values({
          id: body.id ?? createId("document"),
          workspaceId: w.workspaceId,
          projectId,
          parentId: parent?.id ?? null,
          title: body.title ?? "",
          icon: body.icon ?? null,
          body: body.body ?? "",
          excerpt: excerpt(body.body ?? ""),
          // New documents go below their siblings.
          sortOrder: body.sortOrder ?? Date.now(),
          updatedBy: caller.actor,
        })
        .onConflictDoNothing({ target: documents.id })
        .returning();
      if (!doc) throw alreadyCreated("This document was already created");
      w.upsert("documents", toDocument(doc));
      await contentChanged(w, doc, "");
      await index(w, doc);
      await w.activity({
        subject: { type: "document", id: doc.id },
        projectId: doc.projectId,
        verb: "document.created",
        data: { title: doc.title },
      });
      return toDocumentDetail(doc);
    }),
  );

  endpoint(app, ctx, "documents.get", async ({ caller, params }) => {
    const [row] = await ctx.db.select().from(documents).where(inWorkspace(caller.workspaceId, params.id));
    return toDocumentDetail(found(row, "Document"));
  });

  /**
   * Whether this edit continues the version being written. One activity entry is recorded per version, so a recent
   * one means the current version began recently. Measured from its start: an hour of typing still leaves a trail.
   */
  const continuesVersion = async (w: Write, doc: DocumentRow): Promise<boolean> => {
    const { actor } = w.caller;
    if (doc.updatedBy.type !== actor.type || doc.updatedBy.id !== actor.id) return false;
    const [began] = await w.tx
      .select({ id: activity.id })
      .from(activity)
      .where(
        and(
          eq(activity.workspaceId, w.workspaceId),
          eq(activity.subjectType, "document"),
          eq(activity.subjectId, doc.id),
          inArray(activity.verb, ["document.created", "document.updated"]),
          gt(activity.createdAt, sql`now() - ${VERSION_MINUTES}::int * interval '1 minute'`),
        ),
      )
      .limit(1);
    return began !== undefined;
  };

  endpoint(app, ctx, "documents.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const { version, archived, ...fields } = body;
      if (fields.parentId !== undefined || archived !== undefined) await takeTurns(w, "document-tree");
      const [row] = await w.tx.select().from(documents).where(inWorkspace(w.workspaceId, params.id)).for("update");
      const before = found(row, "Document");
      if (version !== undefined && version !== before.version)
        throw stale(
          `${before.updatedBy.id === caller.actor.id ? "You" : before.updatedBy.name} changed this document after you opened it. Copy your text, reload, and apply it to the latest version.`,
        );

      const willBeArchived = archived ?? before.archivedAt !== null;
      const restores = !willBeArchived && before.archivedAt !== null;
      if (fields.projectId && fields.projectId !== before.projectId) await requireLiveProject(w, fields.projectId);
      const parentId = fields.parentId === undefined ? before.parentId : fields.parentId;
      if (parentId && (parentId !== before.parentId || restores)) {
        if ((await subtree(w, before.id)).includes(parentId))
          throw badRequest("A document cannot be placed inside itself", { parentId: "This would create a loop" });
        await requireParent(w, parentId);
      }

      const changes = changedFields(before, fields);
      const edited = "title" in changes || "body" in changes;
      let doc = before;
      if (Object.keys(changes).length > 0) {
        const continues =
          edited && lost(before.body, fields.body ?? before.body) < LARGE_LOSS && (await continuesVersion(w, before));
        if (edited && !continues)
          await w.tx.insert(documentVersions).values({
            documentId: before.id,
            version: before.version,
            workspaceId: w.workspaceId,
            title: before.title,
            body: before.body,
            actor: before.updatedBy,
            createdAt: before.updatedAt,
          });
        const [updated] = await w.tx
          .update(documents)
          .set({
            ...fields,
            // Moving a document or changing its icon does not make someone its latest author.
            ...(edited
              ? {
                  version: before.version + 1,
                  excerpt: excerpt(fields.body ?? before.body),
                  updatedBy: caller.actor,
                  updatedAt: new Date(),
                }
              : {}),
          })
          .where(inWorkspace(w.workspaceId, before.id))
          .returning();
        doc = found(updated, "Document");
        if (edited && !continues)
          await w.activity({
            subject: { type: "document", id: doc.id },
            projectId: doc.projectId,
            verb: "document.updated",
            data: { title: doc.title },
          });
        if ("projectId" in changes) {
          // What is nested in a document belongs to the same project.
          const nested = await w.tx
            .update(documents)
            .set({ projectId: doc.projectId })
            .where(
              and(
                eq(documents.workspaceId, w.workspaceId),
                inArray(documents.id, await subtree(w, doc.id)),
                ne(documents.id, doc.id),
              ),
            )
            .returning();
          for (const child of nested) w.upsert("documents", toDocument(child));
        }
        if ("body" in changes) await contentChanged(w, doc, before.body);
        if (edited) await index(w, doc);
      }
      if (archived !== undefined && archived !== (before.archivedAt !== null))
        doc = await setArchived(w, doc, archived);
      w.upsert("documents", toDocument(doc));
      return toDocumentDetail(doc);
    }),
  );

  endpoint(app, ctx, "documents.versions", async ({ caller, params }) => {
    const [exists] = await ctx.db
      .select({ id: documents.id })
      .from(documents)
      .where(inWorkspace(caller.workspaceId, params.id));
    found(exists, "Document");
    const rows = await ctx.db
      .select()
      .from(documentVersions)
      .where(and(eq(documentVersions.workspaceId, caller.workspaceId), eq(documentVersions.documentId, params.id)))
      .orderBy(desc(documentVersions.version))
      .limit(MAX_VERSIONS);
    return rows.map((row) => ({
      version: row.version,
      title: row.title,
      body: row.body,
      actor: row.actor,
      createdAt: iso(row.createdAt),
    }));
  });
}
