import { type ExecutionState, isActiveExecution, type ObjectType } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { conflict } from "../kernel/errors.ts";
import { toErrorGroup, toFeedback, toIssue, toPullRequest } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { deleteBlobs, handOver } from "./images.ts";
import { issueColumns, lockIssue, resolveIssueId } from "./issues.ts";

/*
 * Most of what belongs to an object refers to it by type and id, without a foreign key, so deleting the object has to
 * remove it explicitly. These run inside the write that deletes the object itself.
 */

/** Postgres accepts 65,535 parameters in one statement, and a busy workspace has more rows than that. */
export function* chunks<T>(items: T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/** Removes what hangs off objects that are being deleted: comments, links, files, history, notifications, search text. */
export async function deleteContent(w: Write, type: ObjectType, allIds: string[]): Promise<void> {
  const { tx, workspaceId } = w;
  const s = schema;
  for (const ids of chunks(allIds)) {
    const comments = await tx
      .delete(s.comments)
      .where(
        and(
          eq(s.comments.workspaceId, workspaceId),
          eq(s.comments.subjectType, type),
          inArray(s.comments.subjectId, ids),
        ),
      )
      .returning({ id: s.comments.id });
    const files = await tx
      .select({ id: s.attachments.id, key: s.attachments.blobKey })
      .from(s.attachments)
      .where(
        and(
          eq(s.attachments.workspaceId, workspaceId),
          or(
            and(eq(s.attachments.subjectType, type), inArray(s.attachments.subjectId, ids)),
            and(
              eq(s.attachments.subjectType, "comment"),
              inArray(
                s.attachments.subjectId,
                comments.map((comment) => comment.id),
              ),
            ),
          ),
        ),
      )
      .for("update");
    // What somebody quoted elsewhere stays there, except what a customer sent: that goes with the report.
    const all = files.map((file) => file.id);
    const gone = new Set(type === "feedback" ? all : await handOver(w, all, { type, id: ids }));
    if (gone.size > 0) await tx.delete(s.attachments).where(inArray(s.attachments.id, [...gone]));
    await deleteBlobs(
      w,
      files.flatMap((file) => (gone.has(file.id) ? file.key : [])),
    );
    const links = await tx
      .delete(s.links)
      .where(
        and(
          eq(s.links.workspaceId, workspaceId),
          or(
            and(eq(s.links.sourceType, type), inArray(s.links.sourceId, ids)),
            and(eq(s.links.targetType, type), inArray(s.links.targetId, ids)),
          ),
        ),
      )
      .returning({ id: s.links.id });
    for (const link of links) w.remove("links", link.id);
    await tx
      .delete(s.activity)
      .where(
        and(
          eq(s.activity.workspaceId, workspaceId),
          eq(s.activity.subjectType, type),
          inArray(s.activity.subjectId, ids),
        ),
      );
    const notifications = await tx
      .delete(s.notifications)
      .where(
        and(
          eq(s.notifications.workspaceId, workspaceId),
          eq(s.notifications.subjectType, type),
          inArray(s.notifications.subjectId, ids),
        ),
      )
      .returning({ id: s.notifications.id, userId: s.notifications.userId });
    for (const { id, userId } of notifications)
      w.personalChange(userId, { collection: "notifications", op: "delete", id });
    await tx
      .delete(s.searchDocuments)
      .where(
        and(
          eq(s.searchDocuments.workspaceId, workspaceId),
          or(
            and(eq(s.searchDocuments.type, type), inArray(s.searchDocuments.id, ids)),
            and(eq(s.searchDocuments.parentType, type), inArray(s.searchDocuments.parentId, ids)),
          ),
        ),
      );
  }
}

/** Deletes executions with their events, evidence, diffs and tokens. Refuses while an agent is still working. */
export async function deleteExecutions(w: Write, match: SQL): Promise<void> {
  const { tx, workspaceId } = w;
  const s = schema;
  const rows = await tx
    .select({ id: s.executions.id, state: s.executions.state })
    .from(s.executions)
    .where(and(eq(s.executions.workspaceId, workspaceId), match))
    .orderBy(s.executions.id)
    .for("update");
  if (rows.some((row) => isActiveExecution(row.state as ExecutionState)))
    throw conflict("An agent is still working on this. Cancel the run first, then try again.");
  const allIds = rows.map((row) => row.id);
  await deleteContent(w, "execution", allIds);
  for (const ids of chunks(allIds)) {
    await tx
      .delete(s.changedFiles)
      .where(
        and(
          eq(s.changedFiles.workspaceId, workspaceId),
          eq(s.changedFiles.ownerType, "execution"),
          inArray(s.changedFiles.ownerId, ids),
        ),
      );
    await tx
      .delete(s.apiTokens)
      .where(and(eq(s.apiTokens.workspaceId, workspaceId), inArray(s.apiTokens.executionId, ids)));
    const pullRequests = await tx
      .update(s.pullRequests)
      .set({ executionId: null })
      .where(and(eq(s.pullRequests.workspaceId, workspaceId), inArray(s.pullRequests.executionId, ids)))
      .returning();
    for (const row of pullRequests) w.upsert("pullRequests", toPullRequest(row));
    // Events, evidence and runner jobs go with the row.
    await tx.delete(s.executions).where(and(eq(s.executions.workspaceId, workspaceId), inArray(s.executions.id, ids)));
    for (const id of ids) w.remove("executions", id);
    const latest = tx
      .select({ id: s.executions.id })
      .from(s.executions)
      .where(and(eq(s.executions.workspaceId, workspaceId), eq(s.executions.issueId, s.issues.id)))
      .orderBy(sql`${s.executions.createdAt} desc`)
      .limit(1);
    const issues = await tx
      .update(s.issues)
      .set({ latestExecutionId: sql`(${latest})` })
      .where(and(eq(s.issues.workspaceId, workspaceId), inArray(s.issues.latestExecutionId, ids)))
      .returning(issueColumns);
    for (const row of issues) w.upsert("issues", toIssue(row));
  }
}

export async function deletePullRequests(w: Write, match: SQL): Promise<void> {
  const { tx, workspaceId } = w;
  const s = schema;
  const rows = await tx
    .delete(s.pullRequests)
    .where(and(eq(s.pullRequests.workspaceId, workspaceId), match))
    .returning({ id: s.pullRequests.id });
  const allIds = rows.map((row) => row.id);
  await deleteContent(w, "pull_request", allIds);
  for (const ids of chunks(allIds)) {
    await tx
      .delete(s.changedFiles)
      .where(
        and(
          eq(s.changedFiles.workspaceId, workspaceId),
          eq(s.changedFiles.ownerType, "pull_request"),
          inArray(s.changedFiles.ownerId, ids),
        ),
      );
    for (const id of ids) w.remove("pullRequests", id);
  }
}

/** Permanently deletes an issue and its executions. Feedback and errors that pointed at it stay, unlinked. */
export async function deleteIssue(w: Write, idOrIdentifier: string): Promise<void> {
  const { tx, workspaceId } = w;
  const s = schema;
  // Runs lock themselves before their issue. The same order here, so the two cannot wait for each other.
  const id = await resolveIssueId(tx, workspaceId, idOrIdentifier);
  await tx
    .select({ id: s.executions.id })
    .from(s.executions)
    .where(and(eq(s.executions.workspaceId, workspaceId), eq(s.executions.issueId, id)))
    .orderBy(s.executions.id)
    .for("update");
  // Linking a report locks the report before the issue as well.
  await tx
    .select({ id: s.feedback.id })
    .from(s.feedback)
    .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.issueId, id)))
    .orderBy(s.feedback.id)
    .for("update");
  const issue = await lockIssue(w, id);
  await deleteExecutions(w, eq(s.executions.issueId, issue.id));
  await deleteContent(w, "issue", [issue.id]);

  const feedback = await tx
    .update(s.feedback)
    .set({
      issueId: null,
      status: sql`case when ${s.feedback.status} = 'linked' then 'new' else ${s.feedback.status} end`,
      updatedAt: new Date(),
    })
    .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.issueId, issue.id)))
    .returning();
  for (const row of feedback) w.upsert("feedback", toFeedback(row));
  const errors = await tx
    .update(s.errorGroups)
    .set({ issueId: null })
    .where(and(eq(s.errorGroups.workspaceId, workspaceId), eq(s.errorGroups.issueId, issue.id)))
    .returning();
  for (const row of errors) w.upsert("errorGroups", toErrorGroup(row));
  const pullRequests = await tx
    .update(s.pullRequests)
    .set({ issueId: null })
    .where(and(eq(s.pullRequests.workspaceId, workspaceId), eq(s.pullRequests.issueId, issue.id)))
    .returning();
  for (const row of pullRequests) w.upsert("pullRequests", toPullRequest(row));
  for (const column of ["parentId", "duplicateOfId"] as const) {
    const others = await tx
      .update(s.issues)
      .set({ [column]: null })
      .where(and(eq(s.issues.workspaceId, workspaceId), eq(s.issues[column], issue.id)))
      .returning(issueColumns);
    for (const row of others) w.upsert("issues", toIssue(row));
  }

  await tx.delete(s.issues).where(eq(s.issues.id, issue.id));
  w.remove("issues", issue.id);
  const what = { identifier: issue.identifier, title: issue.title };
  await w.activity({
    subject: { type: "project", id: issue.projectId },
    projectId: issue.projectId,
    verb: "issue.deleted",
    // The id is what erasing a customer finds the title by.
    data: { ...what, issueId: issue.id },
  });
  await w.audit("issue.deleted", { type: "issue", id: issue.id }, what);
}
