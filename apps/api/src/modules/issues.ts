import { schema } from "@helix/db";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { found, notFound } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toAttachment, toDiagnostic, toIssueDetail, toRecording } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { fromReports, linkFeedback } from "../services/feedback.ts";
import { assertLabels, createIssue, lockIssue, resolveIssueId, updateIssue } from "../services/issues.ts";
import { deleteIssue } from "../services/workspace-cleanup.ts";
import { takeTurns } from "../services/workspace-rules.ts";

/** Enough to understand a problem. The full history stays reachable from each piece of feedback or error. */
const CONTEXT_LIMITS = { attachments: 100, diagnostics: 300, recordings: 20 };

/** Issues: create, read, update, bulk, delete, captured context. */
export function registerIssues(app: FastifyInstance, ctx: AppContext): void {
  const { issues, feedback, errorGroups, attachments, diagnostics, recordings, comments, executions, pullRequests } =
    schema;

  endpoint(app, ctx, "issues.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      const { feedbackIds, quoteFeedback, ...input } = body;
      const reported = quoteFeedback && feedbackIds.length > 0 ? await fromReports(w, feedbackIds, input) : {};
      const issue = await createIssue(w, { ...input, ...reported });
      if (feedbackIds.length === 0) return toIssueDetail(issue);
      // Sorted, so two people linking overlapping feedback lock it in the same order.
      for (const id of [...new Set(feedbackIds)].sort()) await linkFeedback(w, id, issue.id);
      return toIssueDetail(await lockIssue(w, issue.id));
    }),
  );

  const findIssue = async (workspaceId: string, idOrIdentifier: string) => {
    const id = await resolveIssueId(ctx.db, workspaceId, idOrIdentifier);
    const [row] = await ctx.db
      .select()
      .from(issues)
      .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, id)));
    return found(row, "Issue");
  };

  endpoint(app, ctx, "issues.get", async ({ caller, params }) =>
    toIssueDetail(await findIssue(caller.workspaceId, params.id)),
  );

  endpoint(app, ctx, "issues.update", async ({ caller, params, body: { basedOn, ...patch } }) =>
    toIssueDetail(await write(ctx, caller, (w) => updateIssue(w, params.id, patch, { basedOn }))),
  );

  endpoint(app, ctx, "issues.bulk", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      const { patch = {}, addLabelIds = [], removeLabelIds = [] } = body;
      const ids = [...new Set(body.ids)];
      // Everything that several issues share is locked before the issues, and the issues in one order, so bulk changes
      // that overlap wait for each other instead of deadlocking.
      if (patch.parentId !== undefined) await takeTurns(w, "issue-tree");
      await assertLabels(w, addLabelIds);
      const rows = await w.tx
        .select({ id: issues.id, labelIds: issues.labelIds })
        .from(issues)
        .where(and(eq(issues.workspaceId, caller.workspaceId), inArray(issues.id, ids)))
        .orderBy(asc(issues.id))
        .for("update");
      if (rows.length !== ids.length) throw notFound("One of these issues");
      for (const row of rows) {
        const labelIds = [...new Set([...row.labelIds, ...addLabelIds])].filter((id) => !removeLabelIds.includes(id));
        await updateIssue(w, row.id, { ...patch, labelIds });
      }
      return { updated: rows.length };
    }),
  );

  endpoint(app, ctx, "issues.delete", async ({ caller, params }) => {
    await write(ctx, caller, (w) => deleteIssue(w, params.id));
    return { ok: true as const };
  });

  endpoint(app, ctx, "issues.context", async ({ caller, params }) => {
    const ws = caller.workspaceId;
    const issue = await findIssue(ws, params.id);
    const linked = ctx.db
      .select({ id: feedback.id })
      .from(feedback)
      .where(and(eq(feedback.workspaceId, ws), eq(feedback.issueId, issue.id)));
    const ofIssue = (table: typeof executions | typeof pullRequests) =>
      ctx.db
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.workspaceId, ws), eq(table.issueId, issue.id)));
    /** What people wrote about the issue, about its runs and about its pull requests. */
    const discussion = ctx.db
      .select({ id: comments.id })
      .from(comments)
      .where(
        and(
          eq(comments.workspaceId, ws),
          or(
            and(eq(comments.subjectType, "issue"), eq(comments.subjectId, issue.id)),
            and(eq(comments.subjectType, "execution"), inArray(comments.subjectId, ofIssue(executions))),
            and(eq(comments.subjectType, "pull_request"), inArray(comments.subjectId, ofIssue(pullRequests))),
          ),
        ),
      );
    const groups = ctx.db
      .select({ id: errorGroups.id })
      .from(errorGroups)
      .where(and(eq(errorGroups.workspaceId, ws), eq(errorGroups.issueId, issue.id)));
    const fromFeedback = ctx.db
      .select({ id: feedback.recordingId })
      .from(feedback)
      .where(and(eq(feedback.workspaceId, ws), eq(feedback.issueId, issue.id), isNotNull(feedback.recordingId)));
    const fromErrors = ctx.db
      .select({ id: diagnostics.recordingId })
      .from(diagnostics)
      .where(
        and(
          eq(diagnostics.workspaceId, ws),
          inArray(diagnostics.errorGroupId, groups),
          isNotNull(diagnostics.recordingId),
        ),
      );
    const [files, captured, videos] = await Promise.all([
      ctx.db
        .select()
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, ws),
            or(
              and(eq(attachments.subjectType, "issue"), eq(attachments.subjectId, issue.id)),
              and(eq(attachments.subjectType, "feedback"), inArray(attachments.subjectId, linked)),
              and(eq(attachments.subjectType, "comment"), inArray(attachments.subjectId, discussion)),
            ),
          ),
        )
        .orderBy(desc(attachments.createdAt))
        .limit(CONTEXT_LIMITS.attachments),
      ctx.db
        .select()
        .from(diagnostics)
        .where(
          and(
            eq(diagnostics.workspaceId, ws),
            or(inArray(diagnostics.feedbackId, linked), inArray(diagnostics.errorGroupId, groups)),
          ),
        )
        // One chatty page must not push the errors out of the limit.
        .orderBy(sql`(${diagnostics.level} = 'error') desc`, desc(diagnostics.at))
        .limit(CONTEXT_LIMITS.diagnostics),
      ctx.db
        .select()
        .from(recordings)
        .where(
          and(
            eq(recordings.workspaceId, ws),
            or(inArray(recordings.id, fromFeedback), inArray(recordings.id, fromErrors)),
          ),
        )
        .orderBy(desc(recordings.startedAt))
        .limit(CONTEXT_LIMITS.recordings),
    ]);
    return {
      attachments: files.map(toAttachment),
      diagnostics: captured.sort((a, b) => a.at.getTime() - b.at.getTime()).map(toDiagnostic),
      recordings: videos.map(toRecording),
    };
  });
}
