import {
  createId,
  excerpt,
  type FeedbackKind,
  type FeedbackSource,
  type FeedbackStatus,
  MAX_MARKDOWN,
  type Priority,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alreadyCreated, badRequest, conflict, found } from "../kernel/errors.ts";
import { toCustomer, toFeedback, toIssue } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { loadIntegration } from "./credentials.ts";
import { customerActor, getCustomer, lockCustomers, refreshCustomer } from "./customers.ts";
import { EMAIL_JOB, type OutgoingEmail } from "./email.ts";
import { type CreateIssueInput, createIssue } from "./issues.ts";

type FeedbackRow = typeof schema.feedback.$inferSelect;
export interface NewFeedback {
  id?: string;
  projectId: string;
  applicationId?: string | null;
  customerId?: string | null;
  source: FeedbackSource;
  kind: FeedbackKind;
  body: string;
  environmentInfo?: FeedbackRow["environmentInfo"];
  customFields?: FeedbackRow["customFields"];
  submissionId?: string | null;
  recordingId?: string | null;
  attachmentCount?: number;
  errorCount?: number;
}

const f = schema.feedback;
const subjectOf = (id: string) => ({ type: "feedback" as const, id });

/** The first sentence, or the whole first line when that sentence says too little ("Hi."). */
export function feedbackTitle(body: string): string {
  const line = body.trim().split(/\r?\n/, 1)[0] ?? "";
  const sentence = /^(.{12,}?)[.!?](?=\s|$)/.exec(line)?.[1] ?? line;
  return excerpt(sentence, 90) || excerpt(body, 90) || "Feedback";
}

async function assertProject(w: Write, projectId: string): Promise<void> {
  const [project] = await w.tx
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, w.workspaceId), eq(schema.projects.id, projectId)));
  found(project, "Project");
}

/** Reads one feedback item and locks it for the rest of the write. */
async function lockFeedback(w: Write, id: string): Promise<FeedbackRow> {
  const [row] = await w.tx
    .select()
    .from(f)
    .where(and(eq(f.workspaceId, w.workspaceId), eq(f.id, id)))
    .for("update");
  return found(row, "Feedback");
}

/**
 * Stores feedback, updates customer counts, indexes it, and emits feedback.created. When `submissionId` was already
 * stored for the application, returns that earlier row and changes nothing: compare ids to tell.
 */
export async function createFeedback(w: Write, input: NewFeedback): Promise<FeedbackRow> {
  await assertProject(w, input.projectId);
  if (input.customerId) await lockCustomers(w);
  const customer = input.customerId ? await getCustomer(w, input.customerId) : null;
  // Postgres text cannot hold NUL.
  const body = input.body.replaceAll("\0", "").trim();
  const [row] = await w.tx
    .insert(f)
    .values({
      id: input.id ?? createId("feedback"),
      workspaceId: w.workspaceId,
      projectId: input.projectId,
      applicationId: input.applicationId ?? null,
      customerId: customer?.id ?? null,
      submissionId: input.submissionId ?? null,
      source: input.source,
      kind: input.kind,
      title: feedbackTitle(body),
      excerpt: excerpt(body),
      body,
      recordingId: input.recordingId ?? null,
      environmentInfo: input.environmentInfo ?? null,
      customFields: input.customFields ?? {},
      attachmentCount: input.attachmentCount ?? 0,
      errorCount: input.errorCount ?? 0,
    })
    // Two copies of one submission can arrive at the same moment. The second waits here, then finds the first.
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [earlier] = await w.tx
      .select()
      .from(f)
      .where(
        and(
          eq(f.workspaceId, w.workspaceId),
          eq(f.applicationId, input.applicationId ?? ""),
          eq(f.submissionId, input.submissionId ?? ""),
        ),
      );
    if (!earlier) throw alreadyCreated("Feedback with this id already exists");
    return earlier;
  }

  const feedback = toFeedback(row);
  w.upsert("feedback", feedback);
  await w.index({ type: "feedback", id: row.id, title: row.title, body });
  const current = customer ? await refreshCustomer(w, customer.id, row.createdAt) : null;
  const byHand = input.source === "manual" || input.source === "api";
  await w.activity({
    subject: subjectOf(row.id),
    projectId: row.projectId,
    verb: "feedback.created",
    data: { kind: row.kind, source: row.source },
    actor: byHand ? w.caller.actor : customerActor(customer),
  });
  await w.event({
    name: "feedback.created",
    subject: subjectOf(row.id),
    projectId: row.projectId,
    payload: { feedback, customer: current ? toCustomer(current) : null },
  });
  return row;
}

/** Attaches feedback to an issue (or detaches with null), keeping status and both counts right. */
export async function linkFeedback(w: Write, feedbackId: string, issueId: string | null): Promise<FeedbackRow> {
  const before = await lockFeedback(w, feedbackId);
  if (before.issueId === issueId) return before;

  // Both issues are locked in one fixed order, so moving two items in opposite directions cannot deadlock.
  const ids = [before.issueId, issueId].filter((id): id is string => id !== null);
  const locked = await w.tx
    .select({ id: schema.issues.id })
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, w.workspaceId), inArray(schema.issues.id, ids)))
    .orderBy(asc(schema.issues.id))
    .for("update");
  if (issueId)
    found(
      locked.find((issue) => issue.id === issueId),
      "Issue",
    );

  const [row] = await w.tx
    .update(f)
    .set({ issueId, status: issueId ? "linked" : "new", updatedAt: new Date() })
    .where(eq(f.id, before.id))
    .returning();
  const after = found(row, "Feedback");
  w.upsert("feedback", toFeedback(after));

  for (const { id } of locked) {
    const [changed] = await w.tx
      .update(schema.issues)
      .set({
        feedbackCount: sql`(select count(*)::int from ${f} f where f.workspace_id = ${w.workspaceId} and f.issue_id = ${id})`,
        updatedAt: new Date(),
      })
      .where(eq(schema.issues.id, id))
      .returning();
    const issue = found(changed, "Issue");
    w.upsert("issues", toIssue(issue));
    const linked = id === issueId;
    await w.activity({
      subject: { type: "issue", id },
      projectId: issue.projectId,
      verb: linked ? "issue.feedback_linked" : "issue.feedback_unlinked",
      data: { feedbackId: after.id },
    });
    await w.activity({
      subject: subjectOf(after.id),
      projectId: after.projectId,
      verb: linked ? "feedback.linked" : "feedback.unlinked",
      data: { issueId: id, identifier: issue.identifier },
    });
    if (linked)
      await w.notify([issue.assigneeId], {
        kind: "feedback",
        title: `${issue.identifier} has new customer feedback`,
        body: issue.title,
        subject: { type: "issue", id },
      });
  }
  return after;
}

const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");

/**
 * What a new issue takes over from several reports: every word they wrote, and who and where from the first one, in the
 * order they were chosen. What does not fit is said, and stays readable in the linked reports.
 */
export async function fromReports(
  w: Write,
  feedbackIds: readonly string[],
  given: Pick<CreateIssueInput, "description" | "environment">,
): Promise<Pick<CreateIssueInput, "description" | "environment" | "environmentInfo" | "reporter">> {
  const ids = [...new Set(feedbackIds)];
  const rows = await w.tx
    .select()
    .from(f)
    .where(and(eq(f.workspaceId, w.workspaceId), inArray(f.id, ids)));
  const items = ids.map((id) =>
    found(
      rows.find((row) => row.id === id),
      "Feedback",
    ),
  );
  const first = found(items[0], "Feedback");
  const own = given.description.trim();
  let description = `${own ? `${own}\n\n` : ""}${items.length === 1 ? "A customer" : "Customers"} reported:`;
  let left = items.length;
  for (const item of items) {
    const next = `${description}\n\n${quote(item.body)}`;
    if (next.length > MAX_MARKDOWN - 100) break;
    description = next;
    left--;
  }
  if (left > 0)
    description += `\n\nThe text of ${left === 1 ? "one more report" : `${left} more reports`} did not fit.`;
  const customer = first.customerId ? await getCustomer(w, first.customerId) : null;
  return {
    description,
    environment: given.environment ?? first.environmentInfo?.environment?.slice(0, 60) ?? null,
    environmentInfo: first.environmentInfo,
    reporter: customerActor(customer),
  };
}

/** Creates an issue carrying over the feedback's text, environment, attachments and recording. */
export async function convertFeedback(
  w: Write,
  feedbackId: string,
  options: { title?: string; priority?: string } = {},
): Promise<typeof schema.issues.$inferSelect> {
  const item = await lockFeedback(w, feedbackId);
  if (item.issueId) throw conflict("This feedback already belongs to an issue");
  const customer = item.customerId ? await getCustomer(w, item.customerId) : null;
  const created = await createIssue(w, {
    projectId: item.projectId,
    title: options.title ?? item.title,
    description: `A customer reported:\n\n${quote(item.body)}`,
    type: item.kind === "bug" || item.kind === "feature" ? item.kind : "task",
    status: "triage",
    priority: (options.priority as Priority | undefined) ?? "none",
    severity: null,
    assigneeId: null,
    labelIds: [],
    parentId: null,
    environment: item.environmentInfo?.environment?.slice(0, 60) ?? null,
    environmentInfo: item.environmentInfo,
    dueDate: null,
    reporter: customerActor(customer),
  });
  // Attachments, diagnostics and the recording belong to the feedback, and are found from the issue through this link.
  await linkFeedback(w, item.id, created.id);
  const [issue] = await w.tx.select().from(schema.issues).where(eq(schema.issues.id, created.id));
  return found(issue, "Issue");
}

export interface FeedbackPatch {
  status?: FeedbackStatus;
  kind?: FeedbackKind;
  issueId?: string | null;
  customerId?: string | null;
  projectId?: string;
}

/** Linking decides the status: feedback on an issue is "linked", and only feedback without one can be dismissed. */
export async function updateFeedback(w: Write, id: string, patch: FeedbackPatch): Promise<FeedbackRow> {
  if (patch.customerId !== undefined) await lockCustomers(w);
  const before = patch.issueId === undefined ? await lockFeedback(w, id) : await linkFeedback(w, id, patch.issueId);
  const status = patch.status ?? (before.status as FeedbackStatus);
  if (status === "linked" && !before.issueId)
    throw badRequest("Choose the issue this feedback belongs to", { issueId: "Required" });
  if (status !== "linked" && before.issueId)
    throw badRequest("This feedback belongs to an issue. Unlink it first.", { status: "Linked to an issue" });
  if (patch.projectId) await assertProject(w, patch.projectId);
  if (patch.customerId) await getCustomer(w, patch.customerId);

  const next = {
    status,
    kind: patch.kind ?? before.kind,
    projectId: patch.projectId ?? before.projectId,
    customerId: patch.customerId === undefined ? before.customerId : patch.customerId,
  };
  const changes = Object.fromEntries(
    (Object.keys(next) as (keyof typeof next)[])
      .filter((field) => next[field] !== before[field])
      .map((field) => [field, { from: before[field], to: next[field] }]),
  );
  if (Object.keys(changes).length === 0) return before;
  const [row] = await w.tx
    .update(f)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(f.id, before.id))
    .returning();
  const after = found(row, "Feedback");
  w.upsert("feedback", toFeedback(after));
  if (changes.customerId)
    for (const customerId of [before.customerId, after.customerId])
      if (customerId) await refreshCustomer(w, customerId);
  await w.activity({
    subject: subjectOf(after.id),
    projectId: after.projectId,
    verb: "feedback.updated",
    data: { changes },
  });
  return after;
}

/**
 * Queues an email to the customers behind these items, one per address, and reports why the others were left out.
 * The customer's own words are not quoted back: an address given to the widget is unverified, so quoting would let
 * anyone use HELIX to send their text to a stranger.
 */
export async function notifyCustomers(
  w: Write,
  { feedbackIds, message, delivery }: { feedbackIds: string[]; message: string; delivery: "email" | "elsewhere" },
): Promise<{ sent: number; skipped: { feedbackId: string; reason: string }[] }> {
  const ids = [...new Set(feedbackIds)];
  const connected = (await loadIntegration(w.ctx, w.workspaceId, "email", w.tx)) !== null;
  const rows = await w.tx
    .select({ item: f, email: schema.customers.email })
    .from(f)
    .leftJoin(
      schema.customers,
      and(eq(schema.customers.workspaceId, f.workspaceId), eq(schema.customers.id, f.customerId)),
    )
    .where(and(eq(f.workspaceId, w.workspaceId), inArray(f.id, ids)))
    .orderBy(asc(f.id))
    .for("update", { of: f });
  const byId = new Map(rows.map((row) => [row.item.id, row]));

  const skipped: { feedbackId: string; reason: string }[] = [];
  const outside: string[] = [];
  const mails = new Map<string, { to: string; items: FeedbackRow[] }>();
  for (const feedbackId of ids) {
    const row = byId.get(feedbackId);
    if (!row) skipped.push({ feedbackId, reason: "This feedback was not found" });
    else if (delivery === "elsewhere") outside.push(feedbackId);
    else if (!row.item.customerId) skipped.push({ feedbackId, reason: "Nobody knows who sent this feedback" });
    else if (!row.email) skipped.push({ feedbackId, reason: "The customer has no email address" });
    else if (!connected) skipped.push({ feedbackId, reason: "Connect an email integration to send updates" });
    else {
      const mail = mails.get(row.email.toLowerCase()) ?? { to: row.email, items: [] };
      mail.items.push(row.item);
      mails.set(row.email.toLowerCase(), mail);
    }
  }
  if (mails.size === 0 && outside.length === 0) return { sent: 0, skipped };

  const [workspace] = await w.tx
    .select({ name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, w.workspaceId));
  const { name } = found(workspace, "Workspace");
  for (const { to, items } of mails.values()) {
    const dates = [...new Set(items.map((item) => item.createdAt.toISOString().slice(0, 10)))].sort().join(", ");
    const email: OutgoingEmail = {
      to,
      subject: `An update on your feedback to ${name}`,
      text: `${message}\n\nThis is about the feedback you sent on ${dates}.\n`,
    };
    await w.enqueue(EMAIL_JOB, { ...email });
  }
  const told = [...outside, ...[...mails.values()].flatMap((mail) => mail.items.map((item) => item.id))];
  const updated = await w.tx
    .update(f)
    .set({ notifiedAt: new Date() })
    .where(and(eq(f.workspaceId, w.workspaceId), inArray(f.id, told)))
    .returning();
  for (const row of updated) {
    w.upsert("feedback", toFeedback(row));
    await w.activity({
      subject: subjectOf(row.id),
      projectId: row.projectId,
      verb: "feedback.customer_notified",
      data: { delivery },
    });
  }
  return { sent: mails.size, skipped };
}
