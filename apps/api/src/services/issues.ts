import {
  createId,
  excerpt,
  ISSUE_STATUS_LABEL,
  type Issue,
  type IssuePatch,
  type IssueStatus,
  isOpenStatus,
  type issueCreateSchema,
  plainText,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { alreadyCreated, badRequest, conflict, found } from "../kernel/errors.ts";
import { toIssue } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { claimFiles, followFiles } from "./images.ts";
import { issueIdsByIdentifier, mentionedUsers, syncDiscussionReferences, syncReferences } from "./references.ts";
import { assertActiveMember, changedFields, requireLiveProject, takeTurns } from "./workspace-rules.ts";

type IssueRow = typeof schema.issues.$inferSelect;
const { description: _description, environmentInfo: _environmentInfo, ...listColumns } = getTableColumns(schema.issues);
/** What `toIssue` needs: everything except the long description. */
export const issueColumns = listColumns;
/** Linking feedback is the caller's job, because it also changes the feedback. */
export type CreateIssueInput = Omit<z.output<typeof issueCreateSchema>, "feedbackIds" | "quoteFeedback"> & {
  reporter?: IssueRow["reporter"];
  environmentInfo?: IssueRow["environmentInfo"];
  occurrenceCount?: number;
};

/** Holds the labels until the write ends, so none can be deleted between this check and its use. */
export async function assertLabels(w: Write, ids: string[] | undefined): Promise<void> {
  if (!ids?.length) return;
  const unique = [...new Set(ids)];
  const rows = await w.tx
    .select({ id: schema.labels.id })
    .from(schema.labels)
    .where(and(eq(schema.labels.workspaceId, w.workspaceId), inArray(schema.labels.id, unique)))
    .orderBy(schema.labels.id)
    .for("share");
  if (rows.length !== unique.length)
    throw badRequest("One of the labels no longer exists", { labelIds: "Unknown label" });
}

/** Parents must be in the same workspace and must not form a loop. */
async function assertParent(w: Write, issueId: string, parentId: string | null | undefined): Promise<void> {
  let current = parentId ?? null;
  for (let depth = 0; current; depth++) {
    if (current === issueId)
      throw badRequest("An issue cannot be its own ancestor", { parentId: "This would create a loop" });
    if (depth > 20) throw badRequest("Issues can be nested up to 20 levels", { parentId: "Nested too deeply" });
    const [parent] = await w.tx
      .select({ parentId: schema.issues.parentId })
      .from(schema.issues)
      .where(and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, current)));
    current = found(parent, "Parent issue").parentId;
  }
}

function parseDueDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest("The due date is not a valid date", { dueDate: "Not a date" });
  return date;
}

/** Turns an id or an identifier such as HEL-42 into an id. The id itself is not checked. */
export async function resolveIssueId(on: Database, workspaceId: string, idOrIdentifier: string): Promise<string> {
  if (idOrIdentifier.startsWith("iss_")) return idOrIdentifier;
  const identifier = idOrIdentifier.toUpperCase();
  return found((await issueIdsByIdentifier(on, workspaceId, [identifier])).get(identifier), "Issue");
}

/** Reads one issue and locks it for the rest of the write. Accepts an id or an identifier such as HEL-42. */
export async function lockIssue(w: Write, idOrIdentifier: string): Promise<IssueRow> {
  const id = await resolveIssueId(w.tx, w.workspaceId, idOrIdentifier);
  const [row] = await w.tx
    .select()
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, id)))
    .for("update");
  return found(row, "Issue");
}

const issueEvent = (issue: Issue, extra: Record<string, unknown> = {}) => ({
  subject: { type: "issue" as const, id: issue.id },
  projectId: issue.projectId,
  payload: { issue, ...extra },
});

const notifyMentioned = (w: Write, issue: Issue, userIds: string[]) =>
  w.notify(userIds, {
    kind: "mention",
    title: `${w.caller.actor.name} mentioned you in ${issue.identifier}`,
    body: issue.title,
    subject: { type: "issue", id: issue.id },
  });

export async function createIssue(w: Write, input: CreateIssueInput): Promise<IssueRow> {
  await assertActiveMember(w, input.assigneeId, "assigneeId");
  await assertLabels(w, input.labelIds);
  const id = input.id ?? createId("issue");
  await assertParent(w, id, input.parentId);
  const dueDate = parseDueDate(input.dueDate);
  const [project] = await w.tx
    .update(schema.projects)
    .set({ nextIssueNumber: sql`${schema.projects.nextIssueNumber} + 1` })
    .where(and(eq(schema.projects.workspaceId, w.workspaceId), eq(schema.projects.id, input.projectId)))
    .returning({
      key: schema.projects.key,
      next: schema.projects.nextIssueNumber,
      archivedAt: schema.projects.archivedAt,
    });
  const { key, next, archivedAt } = found(project, "Project");
  if (archivedAt)
    throw badRequest("This project is archived. Restore it before adding issues.", { projectId: "Archived" });
  const number = next - 1;
  const now = new Date();
  const [row] = await w.tx
    .insert(schema.issues)
    .values({
      id,
      workspaceId: w.workspaceId,
      projectId: input.projectId,
      number,
      identifier: `${key}-${number}`,
      title: input.title,
      description: input.description,
      excerpt: excerpt(input.description),
      type: input.type,
      status: input.status,
      priority: input.priority,
      severity: input.severity,
      reporter: input.reporter ?? w.caller.actor,
      assigneeId: input.assigneeId,
      labelIds: [...new Set(input.labelIds)],
      parentId: input.parentId,
      environment: input.environment,
      environmentInfo: input.environmentInfo ?? null,
      occurrenceCount: input.occurrenceCount ?? 0,
      dueDate,
      // New issues land at the top of their column.
      sortOrder: -now.getTime(),
      resolvedAt: isOpenStatus(input.status) ? null : now,
      closedReason: input.status === "closed" ? "wont_fix" : null,
    })
    .onConflictDoNothing({ target: schema.issues.id })
    .returning();
  if (!row) throw alreadyCreated("This issue was already created");
  await claimFiles(w, { type: "issue", id }, row.description);
  const created = row;
  await w.tx.insert(schema.issueTransitions).values({
    workspaceId: w.workspaceId,
    issueId: id,
    projectId: input.projectId,
    fromStatus: null,
    toStatus: created.status,
  });
  const { mentionedUserIds } = await syncReferences(w, { type: "issue", id }, created.description);
  await w.index({
    type: "issue",
    id,
    title: `${created.identifier} ${created.title}`,
    body: plainText(created.description),
  });
  const issue = toIssue(created);
  w.upsert("issues", issue);
  await w.activity({
    subject: { type: "issue", id },
    projectId: created.projectId,
    verb: "issue.created",
    data: { title: created.title },
  });
  await w.notify([created.assigneeId], {
    kind: "assigned",
    title: `${created.identifier} was assigned to you`,
    body: created.title,
    subject: { type: "issue", id },
  });
  await notifyMentioned(
    w,
    issue,
    mentionedUserIds.filter((userId) => userId !== created.assigneeId),
  );
  await w.event({ name: "issue.created", ...issueEvent(issue) });
  return created;
}

const TRACKED = [
  "type",
  "priority",
  "severity",
  "assigneeId",
  "parentId",
  "duplicateOfId",
  "environment",
  "dueDate",
  "projectId",
  "identifier",
  "title",
  "labelIds",
] as const;

/** `basedOn` is the description the new one was written from, for writers that must not replace someone else's text. */
export async function updateIssue(
  w: Write,
  idOrIdentifier: string,
  patch: IssuePatch,
  { basedOn }: { basedOn?: string | undefined } = {},
): Promise<IssueRow> {
  if (patch.parentId !== undefined) await takeTurns(w, "issue-tree");
  const before = await lockIssue(w, idOrIdentifier);
  // A repeated request finds its own text, which is fine.
  if (basedOn !== undefined && before.description !== basedOn && before.description !== patch.description)
    throw conflict("Someone else changed the description in the meantime. Read it again before you replace it.", {
      basedOn: "Not the current description",
    });
  if (patch.assigneeId !== before.assigneeId) await assertActiveMember(w, patch.assigneeId, "assigneeId");
  await assertLabels(
    w,
    patch.labelIds?.filter((id) => !before.labelIds.includes(id)),
  );
  if (patch.parentId !== before.parentId) await assertParent(w, before.id, patch.parentId);
  if (patch.duplicateOfId) {
    if (patch.duplicateOfId === before.id)
      throw badRequest("An issue cannot duplicate itself", { duplicateOfId: "Same issue" });
    const [original] = await w.tx
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, patch.duplicateOfId)));
    found(original, "Original issue");
  }

  const now = new Date();
  const { dueDate, projectId, labelIds, ...simple } = patch;
  const next: Partial<IssueRow> = { ...simple };
  if (labelIds) next.labelIds = [...new Set(labelIds)];
  if (dueDate !== undefined) next.dueDate = parseDueDate(dueDate);
  if (patch.description !== undefined) next.excerpt = excerpt(patch.description);

  const status = patch.status ?? (before.status as IssueStatus);
  const statusChanged = status !== before.status;
  const wasOpen = isOpenStatus(before.status as IssueStatus);
  if (isOpenStatus(status)) {
    next.resolvedAt = null;
    if (!wasOpen) next.reopenedCount = before.reopenedCount + 1;
  } else if (wasOpen) next.resolvedAt = now;
  // Only a closed issue has a reason, and it always has one.
  if (status !== "closed") next.closedReason = null;
  else if (statusChanged || patch.closedReason !== undefined)
    next.closedReason =
      patch.closedReason ?? ((patch.duplicateOfId ?? before.duplicateOfId) ? "duplicate" : "wont_fix");

  // Moving to another project gives the issue a new number there; the old identifier keeps resolving through activity.
  if (projectId && projectId !== before.projectId) {
    await requireLiveProject(w, projectId);
    const [project] = await w.tx
      .update(schema.projects)
      .set({ nextIssueNumber: sql`${schema.projects.nextIssueNumber} + 1` })
      .where(and(eq(schema.projects.workspaceId, w.workspaceId), eq(schema.projects.id, projectId)))
      .returning({ key: schema.projects.key, next: schema.projects.nextIssueNumber });
    const target = found(project, "Project");
    next.projectId = projectId;
    next.number = target.next - 1;
    next.identifier = `${target.key}-${target.next - 1}`;
  }

  // Saying again what is already true is not a change. Clients still get the row, to settle their optimistic copy.
  if (Object.keys(changedFields(before, next)).length === 0) {
    w.upsert("issues", toIssue(before));
    return before;
  }
  const [row] = await w.tx
    .update(schema.issues)
    .set({ ...next, updatedAt: now })
    .where(eq(schema.issues.id, before.id))
    .returning();
  const after = found(row, "Issue");
  const issue = toIssue(after);
  w.upsert("issues", issue);
  const subject = { type: "issue" as const, id: after.id };

  if (patch.description !== undefined && patch.description !== before.description) {
    await followFiles(w, subject, before.description, after.description);
    await syncDiscussionReferences(w, subject);
    await w.activity({ subject, projectId: after.projectId, verb: "issue.description_changed" });
    const known = new Set(mentionedUsers(before.description));
    await notifyMentioned(
      w,
      issue,
      mentionedUsers(after.description).filter((userId) => !known.has(userId)),
    );
  }
  if (
    after.title !== before.title ||
    after.description !== before.description ||
    after.identifier !== before.identifier
  ) {
    await w.index({
      type: "issue",
      id: after.id,
      title: `${after.identifier} ${after.title}`,
      body: plainText(after.description),
    });
  }
  const changes = changedFields(before, after, [...TRACKED, ...(statusChanged ? [] : ["closedReason" as const])]);
  if (Object.keys(changes).length > 0)
    await w.activity({ subject, projectId: after.projectId, verb: "issue.updated", data: { changes } });

  if (statusChanged) {
    await w.tx.insert(schema.issueTransitions).values({
      workspaceId: w.workspaceId,
      issueId: after.id,
      projectId: after.projectId,
      fromStatus: before.status,
      toStatus: after.status,
    });
    await w.activity({
      subject,
      projectId: after.projectId,
      verb: "issue.status_changed",
      data: { from: before.status, to: after.status, reason: after.closedReason },
    });
    await w.notify([after.assigneeId, after.reporter.type === "user" ? after.reporter.id : null], {
      kind: "status",
      title: `${after.identifier} moved to ${ISSUE_STATUS_LABEL[after.status as IssueStatus]}`,
      body: after.title,
      subject,
    });
    await w.event({ name: "issue.status_changed", ...issueEvent(issue, { from: before.status, to: after.status }) });
    if (after.status === "resolved") await w.event({ name: "issue.resolved", ...issueEvent(issue) });
  }
  if (after.priority !== before.priority)
    await w.event({
      name: "issue.priority_changed",
      ...issueEvent(issue, { from: before.priority, to: after.priority }),
    });
  if (after.assigneeId && after.assigneeId !== before.assigneeId) {
    await w.notify([after.assigneeId], {
      kind: "assigned",
      title: `${after.identifier} was assigned to you`,
      body: after.title,
      subject,
    });
  }
  await w.event({ name: "issue.updated", ...issueEvent(issue) });
  return after;
}
