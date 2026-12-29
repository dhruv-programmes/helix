import { createId, type SavedView } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { alreadyCreated, badRequest, conflict, forbidden, found, notFound } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toActivity, toComment, toLink, toNotification, toView } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { createComment, deleteComment, updateComment } from "../services/comments.ts";
import { findSubject, requireSubject, type Subject } from "../services/subjects.ts";
import { changedFields, takeTurns } from "../services/workspace-rules.ts";

type LinkRow = typeof schema.links.$inferSelect;

/** Comments, links, activity, saved views, notifications. */
export function registerCollaboration(app: FastifyInstance, ctx: AppContext): void {
  const { comments, links, activity, savedViews, notifications } = schema;

  endpoint(app, ctx, "comments.list", async ({ caller, query }) => {
    await requireSubject(ctx.db, caller.workspaceId, query.subjectType, query.subjectId);
    const rows = await ctx.db
      .select()
      .from(comments)
      .where(
        and(
          eq(comments.workspaceId, caller.workspaceId),
          eq(comments.subjectType, query.subjectType),
          eq(comments.subjectId, query.subjectId),
          isNull(comments.deletedAt),
        ),
      )
      .orderBy(asc(comments.createdAt), asc(comments.id));
    return rows.map(toComment);
  });

  endpoint(app, ctx, "comments.create", async ({ caller, body }) =>
    toComment(await write(ctx, caller, (w) => createComment(w, body))),
  );

  endpoint(app, ctx, "comments.update", async ({ caller, params, body }) =>
    toComment(await write(ctx, caller, (w) => updateComment(w, params.id, body))),
  );

  endpoint(app, ctx, "comments.delete", async ({ caller, params }) => {
    await write(ctx, caller, (w) => deleteComment(w, params.id));
    return { ok: true as const };
  });

  /** Both objects show the change in their history, each naming the other. */
  const linkActivity = async (
    w: Write,
    verb: string,
    link: LinkRow,
    source: Subject | null,
    target: Subject | null,
  ) => {
    for (const [end, other, direction] of [
      [source, target, "outgoing"],
      [target, source, "incoming"],
    ] as const) {
      if (!end) continue;
      await w.activity({
        subject: { type: end.type, id: end.id },
        projectId: end.projectId,
        verb,
        data: {
          linkId: link.id,
          kind: link.kind,
          direction,
          other: other ? { type: other.type, id: other.id, title: other.title } : null,
        },
      });
    }
  };

  endpoint(app, ctx, "links.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      if (body.kind === "mentions")
        throw badRequest("Mentions come from text. Write a reference in a description or comment instead.", {
          kind: "Set by text",
        });
      if (body.sourceType === body.targetType && body.sourceId === body.targetId)
        throw badRequest("Something cannot be linked to itself", { targetId: "Same object" });
      let source = await requireSubject(w.tx, w.workspaceId, body.sourceType, body.sourceId);
      let target = await requireSubject(w.tx, w.workspaceId, body.targetType, body.targetId);
      // "A relates to B" and "B relates to A" are one fact, so they are stored one way round.
      if (body.kind === "relates" && `${source.type}/${source.id}` > `${target.type}/${target.id}`)
        [source, target] = [target, source];
      if (body.kind === "blocks") {
        await takeTurns(w, "blocks");
        const [reverse] = await w.tx
          .select({ id: links.id })
          .from(links)
          .where(
            and(
              eq(links.workspaceId, w.workspaceId),
              eq(links.sourceType, target.type),
              eq(links.sourceId, target.id),
              eq(links.targetType, source.type),
              eq(links.targetId, source.id),
              eq(links.kind, "blocks"),
            ),
          );
        if (reverse) throw conflict(`${target.title} already blocks ${source.title}. Remove that link first.`);
      }
      const [link] = await w.tx
        .insert(links)
        .values({
          id: body.id ?? createId("link"),
          workspaceId: w.workspaceId,
          sourceType: source.type,
          sourceId: source.id,
          targetType: target.type,
          targetId: target.id,
          kind: body.kind,
        })
        .onConflictDoNothing()
        .returning();
      if (!link) {
        const [same] = body.id ? await w.tx.select({ id: links.id }).from(links).where(eq(links.id, body.id)) : [];
        throw same ? alreadyCreated("This link was already added") : conflict("These two are already linked this way");
      }
      w.upsert("links", toLink(link));
      await linkActivity(w, "link.added", link, source, target);
      return toLink(link);
    }),
  );

  endpoint(app, ctx, "links.delete", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .delete(links)
        .where(and(eq(links.workspaceId, w.workspaceId), eq(links.id, params.id)))
        .returning();
      const link = found(row, "Link");
      if (link.kind === "mentions")
        throw badRequest("This link comes from text. Remove the reference from the description or comment instead.");
      w.remove("links", link.id);
      const { source, target } = { source: toLink(link).sourceType, target: toLink(link).targetType };
      await linkActivity(
        w,
        "link.removed",
        link,
        await findSubject(w.tx, w.workspaceId, source, link.sourceId),
        await findSubject(w.tx, w.workspaceId, target, link.targetId),
      );
      return { ok: true as const };
    }),
  );

  endpoint(app, ctx, "activity.list", async ({ caller, query }) => {
    if ((query.subjectType === undefined) !== (query.subjectId === undefined))
      throw badRequest("Send subjectType and subjectId together");
    const rows = await ctx.db
      .select()
      .from(activity)
      .where(
        and(
          eq(activity.workspaceId, caller.workspaceId),
          query.subjectType === undefined ? undefined : eq(activity.subjectType, query.subjectType),
          query.subjectId === undefined ? undefined : eq(activity.subjectId, query.subjectId),
          query.projectId === undefined ? undefined : eq(activity.projectId, query.projectId),
          query.cursor === undefined ? undefined : lt(activity.id, query.cursor),
        ),
      )
      .orderBy(desc(activity.id))
      .limit(query.limit + 1);
    const items = rows.slice(0, query.limit).map(toActivity);
    return { items, nextCursor: rows.length > query.limit ? (items.at(-1)?.id ?? null) : null };
  });

  /** A private view goes only to its owner. */
  const publishView = (w: Write, view: SavedView) => {
    if (view.shared) w.upsert("views", view);
    else w.personalChange(view.ownerId, { collection: "views", op: "upsert", id: view.id, data: view });
  };

  /** Locks a view for its owner. Others learn that a private view exists from neither the answer nor its wording. */
  const lockOwnView = async (w: Write, id: string) => {
    const [row] = await w.tx
      .select()
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, w.workspaceId), eq(savedViews.id, id)))
      .for("update");
    const view = found(row, "View");
    if (view.ownerId === w.caller.userId) return view;
    throw view.shared ? forbidden("Only the person who made this view can change it") : notFound("View");
  };

  endpoint(app, ctx, "views.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .insert(savedViews)
        .values({
          ...body,
          id: body.id ?? createId("view"),
          workspaceId: w.workspaceId,
          ownerId: caller.userId as string,
        })
        .onConflictDoNothing({ target: savedViews.id })
        .returning();
      if (!row) throw alreadyCreated("This view was already saved");
      publishView(w, toView(row));
      return toView(row);
    }),
  );

  endpoint(app, ctx, "views.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const before = await lockOwnView(w, params.id);
      const [row] = await w.tx
        .update(savedViews)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(savedViews.id, before.id))
        .returning();
      const view = toView(found(row, "View"));
      // Everyone drops a view that stops being shared. The owner's own copy follows in a separate, private change.
      if (before.shared && !view.shared) w.remove("views", view.id);
      publishView(w, view);
      return view;
    }),
  );

  endpoint(app, ctx, "views.delete", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const view = await lockOwnView(w, params.id);
      await w.tx.delete(savedViews).where(eq(savedViews.id, view.id));
      if (view.shared) w.remove("views", view.id);
      else w.personalChange(view.ownerId, { collection: "views", op: "delete", id: view.id });
      return { ok: true as const };
    }),
  );

  endpoint(app, ctx, "notifications.update", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      const userId = caller.userId as string;
      const { snoozedUntil } = body;
      if (snoozedUntil && Number.isNaN(Date.parse(snoozedUntil)))
        throw badRequest("Choose a valid time to be reminded", { snoozedUntil: "Not a date" });
      const rows = await w.tx
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.workspaceId, w.workspaceId),
            eq(notifications.userId, userId),
            inArray(notifications.id, body.ids),
          ),
        )
        .orderBy(asc(notifications.id))
        .for("update");
      const now = new Date();
      /** Marking something read twice keeps the first time. */
      const mark = (on: boolean | undefined, at: Date | null) => (on === undefined ? at : on ? (at ?? now) : null);
      for (const row of rows) {
        const next = {
          readAt: mark(body.read, row.readAt),
          archivedAt: mark(body.archived, row.archivedAt),
          snoozedUntil: snoozedUntil === undefined ? row.snoozedUntil : snoozedUntil ? new Date(snoozedUntil) : null,
        };
        if (Object.keys(changedFields(row, next)).length > 0)
          await w.tx.update(notifications).set(next).where(eq(notifications.id, row.id));
        w.personalChange(userId, {
          collection: "notifications",
          op: "upsert",
          id: row.id,
          data: toNotification({ ...row, ...next }),
        });
      }
      return { ok: true as const };
    }),
  );
}
