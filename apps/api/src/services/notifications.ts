import { excerpt, type Notification } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { toNotification } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";

const n = schema.notifications;

/** Empties what notifications quote from a comment that was deleted. That there was one stays known. */
export async function forgetQuotes(
  w: Write,
  comment: { id: string; subjectType: string; subjectId: string; body: string },
): Promise<void> {
  // Notifications from before HELIX kept the comment with them are known by the text they quote.
  const isOldQuote = and(
    isNull(n.commentId),
    eq(n.subjectType, comment.subjectType),
    eq(n.subjectId, comment.subjectId),
    inArray(n.kind, ["comment", "mention"]),
    eq(n.body, excerpt(comment.body)),
  );
  const rows = await w.tx
    .update(n)
    .set({ body: "" })
    .where(and(eq(n.workspaceId, w.workspaceId), ne(n.body, ""), or(eq(n.commentId, comment.id), isOldQuote)))
    .returning();
  for (const row of rows)
    w.personalChange(row.userId, { collection: "notifications", op: "upsert", id: row.id, data: toNotification(row) });
  const first = Math.min(...rows.map((row) => row.createdAt.getTime()));
  // A minute earlier, because the clocks of HELIX and of the database can differ.
  if (rows.length > 0)
    await w.forgetSent(
      rows.map((row) => row.id),
      new Date(first - 60_000),
    );
}

/** What someone has dealt with needs no notice any more. Others who were told about it still see theirs as unread. */
export async function readOwnNotifications(
  w: Write,
  subject: { type: Notification["subjectType"]; id: string },
  kinds: Notification["kind"][],
): Promise<void> {
  const { userId } = w.caller;
  if (!userId) return;
  const unread = await w.tx
    .select({ id: n.id })
    .from(n)
    .where(
      and(
        eq(n.workspaceId, w.workspaceId),
        eq(n.userId, userId),
        eq(n.subjectType, subject.type),
        eq(n.subjectId, subject.id),
        inArray(n.kind, kinds),
        isNull(n.readAt),
      ),
    )
    .orderBy(asc(n.id))
    .for("update");
  if (unread.length === 0) return;
  const rows = await w.tx
    .update(n)
    .set({ readAt: new Date() })
    .where(
      inArray(
        n.id,
        unread.map(({ id }) => id),
      ),
    )
    .returning();
  for (const row of rows)
    w.personalChange(userId, { collection: "notifications", op: "upsert", id: row.id, data: toNotification(row) });
}
