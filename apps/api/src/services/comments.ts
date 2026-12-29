import { type Actor, type Comment, type CommentSubject, createId, excerpt, plainText } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { alreadyCreated, badRequest, forbidden, found } from "../kernel/errors.ts";
import { toDocument, toExecution, toFeedback, toIssue, toPullRequest } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { claimFiles, followFiles, releaseFiles } from "./images.ts";
import { issueColumns } from "./issues.ts";
import { forgetQuotes } from "./notifications.ts";
import { hasReferences, mentionedUsers, syncDiscussionReferences } from "./references.ts";
import { findSubject, requireSubject, type Subject } from "./subjects.ts";

type CommentRow = typeof schema.comments.$inferSelect;

export interface NewComment {
  id?: string;
  subjectType: CommentSubject;
  subjectId: string;
  body: string;
  anchor?: Comment["anchor"];
  /** Defaults to the caller. */
  author?: Actor;
}

const userId = (actor: Actor | undefined) => (actor?.type === "user" ? actor.id : null);
const isAuthor = (w: Write, comment: CommentRow) =>
  comment.author.id !== null && comment.author.id === w.caller.actor.id && comment.author.type === w.caller.actor.type;

/** Changes an issue's comment count and marks it as just updated. Other subjects keep no count. */
async function countOnIssue(w: Write, subject: { type: string; id: string }, by: 1 | -1): Promise<void> {
  if (subject.type !== "issue") return;
  const [row] = await w.tx
    .update(schema.issues)
    .set({ commentCount: sql`${schema.issues.commentCount} + ${by}`, updatedAt: new Date() })
    .where(and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, subject.id)))
    .returning(issueColumns);
  w.upsert("issues", toIssue(found(row, "Issue")));
}

/** Browsers do not hold comments. Sending the object they are on again tells open pages to read them anew. */
async function announce(w: Write, { type, id }: { type: CommentSubject; id: string }): Promise<void> {
  const { issues, executions, documents, feedback, pullRequests } = schema;
  const { tx, workspaceId: ws } = w;
  switch (type) {
    case "issue": {
      const [row] = await tx
        .select(issueColumns)
        .from(issues)
        .where(and(eq(issues.workspaceId, ws), eq(issues.id, id)));
      if (row) w.upsert("issues", toIssue(row));
      return;
    }
    case "execution": {
      const [row] = await tx
        .select()
        .from(executions)
        .where(and(eq(executions.workspaceId, ws), eq(executions.id, id)));
      if (row) w.upsert("executions", toExecution(row));
      return;
    }
    case "document": {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, ws), eq(documents.id, id)));
      if (row) w.upsert("documents", toDocument(row));
      return;
    }
    case "feedback": {
      const [row] = await tx
        .select()
        .from(feedback)
        .where(and(eq(feedback.workspaceId, ws), eq(feedback.id, id)));
      if (row) w.upsert("feedback", toFeedback(row));
      return;
    }
    case "pull_request": {
      const [row] = await tx
        .select()
        .from(pullRequests)
        .where(and(eq(pullRequests.workspaceId, ws), eq(pullRequests.id, id)));
      if (row) w.upsert("pullRequests", toPullRequest(row));
      return;
    }
  }
}

/** Whoever the object belongs to, and everyone who commented on it before. */
async function participants(w: Write, subject: Subject): Promise<(string | null)[]> {
  const { issues, executions, pullRequests, documents, comments } = schema;
  const people: (string | null)[] = [];
  if (subject.type === "issue") {
    const [row] = await w.tx
      .select({ assigneeId: issues.assigneeId, reporter: issues.reporter })
      .from(issues)
      .where(and(eq(issues.workspaceId, w.workspaceId), eq(issues.id, subject.id)));
    people.push(row?.assigneeId ?? null, userId(row?.reporter));
  } else if (subject.type === "execution") {
    const [row] = await w.tx
      .select({ by: executions.createdBy })
      .from(executions)
      .where(and(eq(executions.workspaceId, w.workspaceId), eq(executions.id, subject.id)));
    people.push(userId(row?.by));
  } else if (subject.type === "pull_request") {
    const [row] = await w.tx
      .select({ by: pullRequests.author })
      .from(pullRequests)
      .where(and(eq(pullRequests.workspaceId, w.workspaceId), eq(pullRequests.id, subject.id)));
    people.push(userId(row?.by));
  } else if (subject.type === "document") {
    const [row] = await w.tx
      .select({ by: documents.updatedBy })
      .from(documents)
      .where(and(eq(documents.workspaceId, w.workspaceId), eq(documents.id, subject.id)));
    people.push(userId(row?.by));
  }
  const earlier = await w.tx
    .selectDistinct({ id: sql<string | null>`${comments.author} ->> 'id'` })
    .from(comments)
    .where(
      and(
        eq(comments.workspaceId, w.workspaceId),
        eq(comments.subjectType, subject.type),
        eq(comments.subjectId, subject.id),
        sql`${comments.author} ->> 'type' = 'user'`,
      ),
    );
  return [...people, ...earlier.map((row) => row.id)];
}

/** A comment is found under the object it is on: same type, its own id, the object as parent. */
const indexComment = (w: Write, comment: CommentRow) => {
  const parent = { type: comment.subjectType as CommentSubject, id: comment.subjectId };
  return w.index({
    type: parent.type,
    id: comment.id,
    title: comment.author.name,
    body: plainText(comment.body),
    parent,
  });
};

const notifyMentioned = (w: Write, comment: CommentRow, subject: Subject, userIds: string[]) =>
  w.notify(userIds, {
    kind: "mention",
    title: `${comment.author.name} mentioned you on ${subject.title}`,
    body: excerpt(comment.body),
    subject: { type: subject.type, id: subject.id },
    commentId: comment.id,
  });

/** Adds a comment: stores it, bumps the issue's count, links references, notifies mentions and participants, indexes it. */
export async function createComment(w: Write, input: NewComment): Promise<CommentRow> {
  const subject = await requireSubject(w.tx, w.workspaceId, input.subjectType, input.subjectId);
  if (input.anchor && input.subjectType !== "execution" && input.subjectType !== "pull_request")
    throw badRequest("Only comments on a code change can point at a line", { anchor: "Not a code change" });
  const target = { type: subject.type, id: subject.id };
  await countOnIssue(w, target, 1);
  const [comment] = await w.tx
    .insert(schema.comments)
    .values({
      id: input.id ?? createId("comment"),
      workspaceId: w.workspaceId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      author: input.author ?? w.caller.actor,
      body: input.body,
      anchor: input.anchor ?? null,
    })
    .onConflictDoNothing({ target: schema.comments.id })
    .returning();
  if (!comment) throw alreadyCreated("This comment was already added");
  await claimFiles(w, { type: "comment", id: comment.id }, comment.body);

  if (hasReferences(comment.body)) await syncDiscussionReferences(w, target);
  const author = userId(comment.author);
  const mentioned = new Set(mentionedUsers(comment.body));
  await notifyMentioned(
    w,
    comment,
    subject,
    [...mentioned].filter((id) => id !== author),
  );
  await w.notify(
    (await participants(w, subject)).filter((id) => id !== null && id !== author && !mentioned.has(id)),
    {
      kind: "comment",
      title: `${comment.author.name} commented on ${subject.title}`,
      body: excerpt(comment.body),
      subject: target,
      commentId: comment.id,
    },
  );
  await indexComment(w, comment);
  await w.activity({
    subject: target,
    projectId: subject.projectId,
    verb: "comment.added",
    data: { commentId: comment.id },
    actor: comment.author,
  });
  await announce(w, { type: input.subjectType, id: input.subjectId });
  return comment;
}

export interface OutsideComment {
  /** What the other service calls it, such as "github:review:12". One comment is stored for each. */
  externalId: string;
  externalUrl: string | null;
  author: string;
  body: string;
  anchor: Comment["anchor"];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Stores what people wrote about a pull request on GitHub, and says what is new. Their text never takes hold of
 * HELIX's own files, people or issues, whatever it says. The caller holds the pull request, tells the people involved,
 * and sends the pull request to open pages.
 */
export async function addOutsideComments(
  w: Write,
  pullRequest: { id: string; projectId: string },
  written: readonly OutsideComment[],
): Promise<{ added: (OutsideComment & { id: string })[]; hasChanged: boolean }> {
  if (written.length === 0) return { added: [], hasChanged: false };
  const c = schema.comments;
  const subject = { type: "pull_request" as const, id: pullRequest.id };
  const known = await w.tx
    .select()
    .from(c)
    .where(
      and(
        eq(c.workspaceId, w.workspaceId),
        eq(c.subjectType, subject.type),
        eq(c.subjectId, subject.id),
        inArray(
          c.externalId,
          written.map((each) => each.externalId),
        ),
      ),
    );
  const added: (OutsideComment & { id: string })[] = [];
  let edited = 0;
  for (const each of written) {
    const { externalId, externalUrl, body, anchor, createdAt, updatedAt } = each;
    const before = known.find((row) => row.externalId === externalId);
    if (before) {
      if (before.deletedAt) continue;
      if (before.updatedAt >= updatedAt || before.body === body) continue;
      const [changed] = await w.tx.update(c).set({ body, updatedAt }).where(eq(c.id, before.id)).returning();
      if (changed) await indexComment(w, changed);
      edited++;
      continue;
    }
    const author: Actor = { type: "integration", id: null, name: each.author };
    const [comment] = await w.tx
      .insert(c)
      .values({
        id: createId("comment"),
        workspaceId: w.workspaceId,
        subjectType: subject.type,
        subjectId: subject.id,
        author,
        body,
        anchor,
        externalId,
        externalUrl,
        createdAt,
        updatedAt,
      })
      .onConflictDoNothing()
      .returning();
    if (!comment) continue;
    added.push({ ...each, id: comment.id });
    await indexComment(w, comment);
    await w.activity({
      subject,
      projectId: pullRequest.projectId,
      verb: "comment.added",
      data: { commentId: comment.id },
      actor: author,
    });
  }
  return { added, hasChanged: added.length + edited > 0 };
}

/** Changing the text is for the author. Resolving a review thread is for anyone who may comment. */
export async function updateComment(
  w: Write,
  id: string,
  patch: { body?: string; resolved?: boolean },
): Promise<CommentRow> {
  const [row] = await w.tx
    .select()
    .from(schema.comments)
    .where(
      and(
        eq(schema.comments.workspaceId, w.workspaceId),
        eq(schema.comments.id, id),
        isNull(schema.comments.deletedAt),
      ),
    )
    .for("update");
  const before = found(row, "Comment");
  const next: Partial<CommentRow> = {};
  if (patch.body !== undefined && patch.body !== before.body) {
    if (!isAuthor(w, before)) throw forbidden("Only the person who wrote this comment can edit it");
    next.body = patch.body;
    next.updatedAt = new Date();
  }
  if (patch.resolved !== undefined) {
    if (!before.anchor)
      throw badRequest("Only a review comment on a line of code can be resolved", { resolved: "Not a review comment" });
    if (patch.resolved !== (before.resolvedAt !== null)) next.resolvedAt = patch.resolved ? new Date() : null;
  }
  if (Object.keys(next).length === 0) return before;
  const [updated] = await w.tx.update(schema.comments).set(next).where(eq(schema.comments.id, id)).returning();
  const after = found(updated, "Comment");

  const subject = await requireSubject(w.tx, w.workspaceId, after.subjectType as CommentSubject, after.subjectId);
  const target = { type: subject.type, id: subject.id };
  if (next.body !== undefined) {
    await followFiles(w, { type: "comment", id }, before.body, after.body);
    if (hasReferences(before.body) || hasReferences(after.body)) await syncDiscussionReferences(w, target);
    const known = new Set(mentionedUsers(before.body));
    await notifyMentioned(
      w,
      after,
      subject,
      mentionedUsers(after.body).filter((user) => !known.has(user)),
    );
    await indexComment(w, after);
  }
  if (next.resolvedAt !== undefined)
    await w.activity({
      subject: target,
      projectId: subject.projectId,
      verb: next.resolvedAt ? "comment.resolved" : "comment.reopened",
      data: { commentId: id },
    });
  await announce(w, { type: after.subjectType as CommentSubject, id: after.subjectId });
  return after;
}

export async function deleteComment(w: Write, id: string): Promise<void> {
  const where = and(
    eq(schema.comments.workspaceId, w.workspaceId),
    eq(schema.comments.id, id),
    isNull(schema.comments.deletedAt),
  );
  const [row] = await w.tx.select().from(schema.comments).where(where);
  const comment = found(row, "Comment");
  if (!isAuthor(w, comment) && w.caller.role !== "admin" && w.caller.role !== "owner")
    throw forbidden("Only the person who wrote this comment, or an admin, can delete it");
  const subject = { type: comment.subjectType as CommentSubject, id: comment.subjectId };
  // The issue is locked before the comment, in the same order as everything else that changes both.
  await countOnIssue(w, subject, -1);
  const [deleted] = comment.externalId
    ? await w.tx
        .update(schema.comments)
        .set({ body: "", anchor: null, externalUrl: null, deletedAt: new Date() })
        .where(where)
        .returning({ id: schema.comments.id })
    : await w.tx.delete(schema.comments).where(where).returning({ id: schema.comments.id });
  found(deleted, "Comment");
  // Not deleted: whoever takes the deletion back gets the pictures back as well.
  const files = await w.tx
    .select({ id: schema.attachments.id })
    .from(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, w.workspaceId),
        eq(schema.attachments.subjectType, "comment"),
        eq(schema.attachments.subjectId, id),
      ),
    );
  await releaseFiles(
    w,
    { type: "comment", id },
    files.map((file) => file.id),
  );
  if (hasReferences(comment.body)) await syncDiscussionReferences(w, subject);
  await forgetQuotes(w, comment);
  await w.index({ type: subject.type, id, title: "", body: "" });
  await w.activity({
    subject,
    projectId: (await findSubject(w.tx, w.workspaceId, subject.type, subject.id))?.projectId ?? null,
    verb: "comment.deleted",
    data: { commentId: id, author: comment.author },
  });
  await announce(w, subject);
}
