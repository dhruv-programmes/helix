import type { FeedbackDetail } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext, Caller } from "../kernel/context.ts";
import { badRequest, found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toAttachment, toCustomer, toDiagnostic, toFeedback, toIssueDetail, toRecording } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { createCustomer, eraseCustomer, updateCustomer } from "../services/customers.ts";
import { convertFeedback, createFeedback, notifyCustomers, updateFeedback } from "../services/feedback.ts";
import { claimFiles } from "../services/images.ts";
import { findSameError, findSimilar, preferSameError } from "../services/similarity.ts";

const { feedback, attachments, diagnostics, recordings } = schema;

/** Feedback, customers, and finding reports of the same problem. */
export function registerFeedback(app: FastifyInstance, ctx: AppContext): void {
  const load = async (caller: Caller, id: string) => {
    const [row] = await ctx.db
      .select()
      .from(feedback)
      .where(and(eq(feedback.workspaceId, caller.workspaceId), eq(feedback.id, id)));
    return found(row, "Feedback");
  };
  const detail = async (caller: Caller, id: string): Promise<FeedbackDetail> => {
    const row = await load(caller, id);
    const files = await ctx.db
      .select()
      .from(attachments)
      .where(
        and(
          eq(attachments.workspaceId, caller.workspaceId),
          eq(attachments.subjectType, "feedback"),
          eq(attachments.subjectId, row.id),
        ),
      )
      .orderBy(asc(attachments.id));
    return {
      ...toFeedback(row),
      body: row.body,
      environmentInfo: row.environmentInfo,
      customFields: row.customFields,
      attachments: files.map(toAttachment),
    };
  };

  endpoint(app, ctx, "feedback.create", async ({ caller, body }) => {
    const source = body.source ?? (caller.userId ? "manual" : "api");
    const { attachmentIds, ...report } = body;
    const files = new Set(attachmentIds);
    const row = await write(ctx, caller, async (w) => {
      const stored = await createFeedback(w, { ...report, source, attachmentCount: files.size });
      if ((await claimFiles(w, { type: "feedback", id: stored.id }, [...files])) < files.size)
        throw badRequest("An attached file is no longer there. Remove it and attach it again.", {
          attachmentIds: "Not there any more",
        });
      return stored;
    });
    return detail(caller, row.id);
  });

  endpoint(app, ctx, "feedback.get", async ({ caller, params }) => detail(caller, params.id));

  endpoint(app, ctx, "feedback.context", async ({ caller, params }) => {
    const row = await load(caller, params.id);
    const captured = await ctx.db
      .select()
      .from(diagnostics)
      .where(and(eq(diagnostics.workspaceId, caller.workspaceId), eq(diagnostics.feedbackId, row.id)))
      .orderBy(asc(diagnostics.at), asc(diagnostics.id));
    const [recording] = row.recordingId
      ? await ctx.db
          .select()
          .from(recordings)
          .where(and(eq(recordings.workspaceId, caller.workspaceId), eq(recordings.id, row.recordingId)))
      : [];
    return { diagnostics: captured.map(toDiagnostic), recording: recording ? toRecording(recording) : null };
  });

  endpoint(app, ctx, "feedback.update", async ({ caller, params, body }) => {
    await write(ctx, caller, (w) => updateFeedback(w, params.id, body));
    return detail(caller, params.id);
  });

  endpoint(app, ctx, "feedback.convert", async ({ caller, params, body }) =>
    toIssueDetail(await write(ctx, caller, (w) => convertFeedback(w, params.id, body))),
  );

  endpoint(app, ctx, "feedback.similar", async ({ caller, params }) => {
    const { workspaceId } = caller;
    const row = await load(caller, params.id);
    const text = `${row.title}\n${row.body}`;
    const { projectId } = row;
    const [same, reports, issues] = await Promise.all([
      findSameError(ctx.db, workspaceId, row.id),
      findSimilar(ctx.db, workspaceId, text, { type: "feedback", projectId, exclude: [row.id] }),
      findSimilar(ctx.db, workspaceId, text, { type: "issue", projectId, exclude: row.issueId ? [row.issueId] : [] }),
    ]);
    return {
      feedback: preferSameError(same.feedback, reports).map(({ id, ...match }) => ({ feedbackId: id, ...match })),
      issues: preferSameError(
        same.issues.filter((id) => id !== row.issueId),
        issues,
      ).map(({ id, ...match }) => ({ issueId: id, ...match })),
    };
  });

  endpoint(app, ctx, "feedback.notify", async ({ caller, body }) =>
    write(ctx, caller, (w) => notifyCustomers(w, body)),
  );

  endpoint(app, ctx, "issues.similar", async ({ caller, query }) => {
    const matches = await findSimilar(ctx.db, caller.workspaceId, query.text, {
      type: "issue",
      projectId: query.projectId,
      exclude: query.excludeId ? [query.excludeId] : [],
    });
    return matches.map(({ id, ...match }) => ({ issueId: id, ...match }));
  });

  endpoint(app, ctx, "customers.create", async ({ caller, body }) =>
    toCustomer(await write(ctx, caller, (w) => createCustomer(w, body))),
  );
  endpoint(app, ctx, "customers.update", async ({ caller, params, body }) =>
    toCustomer(await write(ctx, caller, (w) => updateCustomer(w, params.id, body))),
  );
  endpoint(app, ctx, "customers.delete", async ({ caller, params }) => {
    await write(ctx, caller, (w) => eraseCustomer(w, params.id));
    return { ok: true };
  });
}
