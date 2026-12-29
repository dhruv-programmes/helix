import { createId, DEFAULT_REPOSITORY_CONFIG, DEFAULT_WIDGET_CONFIG } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { createSecret } from "../kernel/crypto.ts";
import { alreadyCreated, badRequest, conflict, found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toApplication, toFeedback, toIssue, toLabel, toProject, toRepository } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { deleteRecordings } from "../services/images.ts";
import { issueColumns } from "../services/issues.ts";
import { assertBranchName, assertOnGitHub, normalizeRepository } from "../services/project-repositories.ts";
import { chunks, deleteContent, deleteExecutions, deletePullRequests } from "../services/workspace-cleanup.ts";
import { assertActiveMember, changedFields, requireLiveProject, takeTurns } from "../services/workspace-rules.ts";
import { hueOf } from "../services/workspaces.ts";

/** Projects, repositories, applications, labels. */
export function registerProjects(app: FastifyInstance, ctx: AppContext): void {
  const { projects, repositories, applications, labels, issues, executions, pullRequests } = schema;

  const indexProject = (w: Write, project: typeof projects.$inferSelect) =>
    w.index({
      type: "project",
      id: project.id,
      title: `${project.key} ${project.name}`,
      body: project.description,
    });

  endpoint(app, ctx, "projects.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      await assertActiveMember(w, body.leadId, "leadId");
      const [project] = await w.tx
        .insert(projects)
        .values({
          id: createId("project"),
          workspaceId: caller.workspaceId,
          key: body.key,
          name: body.name,
          description: body.description ?? "",
          hue: body.hue ?? hueOf(body.name),
          leadId: body.leadId ?? null,
        })
        .onConflictDoNothing({ target: [projects.workspaceId, projects.key] })
        .returning();
      if (!project) throw conflict(`Another project already uses the key ${body.key}`, { key: "Already in use" });
      w.upsert("projects", toProject(project));
      await indexProject(w, project);
      await w.activity({
        subject: { type: "project", id: project.id },
        projectId: project.id,
        verb: "project.created",
        data: { name: project.name },
      });
      return toProject(project);
    }),
  );

  endpoint(app, ctx, "projects.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(projects.workspaceId, caller.workspaceId), eq(projects.id, params.id));
      const [row] = await w.tx.select().from(projects).where(where).for("update");
      const before = found(row, "Project");
      const { archived, ...fields } = body;
      if (fields.leadId !== before.leadId) await assertActiveMember(w, fields.leadId, "leadId");
      const archives = archived !== undefined && archived !== (before.archivedAt !== null);
      const changes = changedFields(before, fields);
      if (!archives && Object.keys(changes).length === 0) return toProject(before);
      const [updated] = await w.tx
        .update(projects)
        .set({ ...fields, ...(archives ? { archivedAt: archived ? new Date() : null } : {}), updatedAt: new Date() })
        .where(where)
        .returning();
      const after = found(updated, "Project");
      w.upsert("projects", toProject(after));
      await indexProject(w, after);
      const subject = { type: "project" as const, id: after.id };
      if (Object.keys(changes).length > 0)
        await w.activity({ subject, projectId: after.id, verb: "project.updated", data: { changes } });
      if (archives)
        await w.activity({ subject, projectId: after.id, verb: archived ? "project.archived" : "project.restored" });
      return toProject(after);
    }),
  );

  /* Runners execute a repository's commands, so every change to one is audited. */

  endpoint(app, ctx, "repositories.create", async ({ caller, params, body }) => {
    const { workspaceId } = caller;
    assertBranchName(body.defaultBranch);
    if (body.provider === "github") {
      const place = await normalizeRepository({ tx: ctx.db, workspaceId }, body);
      await assertOnGitHub(ctx, workspaceId, { ...place, branch: body.defaultBranch });
    }
    return write(ctx, caller, async (w) => {
      const project = await requireLiveProject(w, params.id);
      const [row] = await w.tx
        .insert(repositories)
        .values({
          id: createId("repository"),
          workspaceId: caller.workspaceId,
          projectId: project.id,
          provider: body.provider,
          ...(await normalizeRepository(w, body)),
          defaultBranch: body.defaultBranch,
          config: { ...DEFAULT_REPOSITORY_CONFIG, ...body.config },
        })
        .returning();
      const repository = toRepository(found(row, "Repository"));
      w.upsert("repositories", repository);
      const { name, location, provider, config } = repository;
      await w.activity({
        subject: { type: "repository", id: repository.id },
        projectId: project.id,
        verb: "repository.linked",
        data: { name },
      });
      await w.audit(
        "repository.linked",
        { type: "repository", id: repository.id },
        { name, location, provider, config },
      );
      return repository;
    });
  });

  endpoint(app, ctx, "repositories.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(repositories.workspaceId, caller.workspaceId), eq(repositories.id, params.id));
      const [row] = await w.tx.select().from(repositories).where(where).for("update");
      const before = found(row, "Repository");
      const next = { ...body };
      if (body.defaultBranch !== undefined) assertBranchName(body.defaultBranch);
      if (body.config) next.config = { ...DEFAULT_REPOSITORY_CONFIG, ...before.config, ...body.config };
      if (body.name !== undefined || body.location !== undefined)
        Object.assign(
          next,
          await normalizeRepository(w, {
            provider: before.provider,
            name: body.name ?? before.name,
            location: body.location ?? before.location,
          }),
        );
      if (before.provider === "github" && body.location === undefined && body.name && body.name !== before.name)
        throw badRequest("A GitHub repository is named by its address. Change the address instead.", {
          name: "Set by the address",
        });
      const changes = changedFields(before, next);
      if (Object.keys(changes).length === 0) return toRepository(before);
      const [updated] = await w.tx
        .update(repositories)
        .set({ ...next, updatedAt: new Date() })
        .where(where)
        .returning();
      const repository = toRepository(found(updated, "Repository"));
      w.upsert("repositories", repository);
      await w.audit("repository.updated", { type: "repository", id: repository.id }, { changes });
      return repository;
    }),
  );

  endpoint(app, ctx, "repositories.delete", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(repositories.workspaceId, caller.workspaceId), eq(repositories.id, params.id));
      const [row] = await w.tx.select().from(repositories).where(where).for("update");
      const { id, name, location, projectId } = found(row, "Repository");
      await deleteExecutions(w, eq(executions.repositoryId, id));
      await deletePullRequests(w, eq(pullRequests.repositoryId, id));
      await deleteContent(w, "repository", [id]);
      await w.tx.delete(repositories).where(where);
      w.remove("repositories", id);
      await w.activity({
        subject: { type: "project", id: projectId },
        projectId,
        verb: "repository.unlinked",
        data: { name },
      });
      await w.audit("repository.unlinked", { type: "repository", id }, { name, location });
      return { ok: true as const };
    }),
  );

  endpoint(app, ctx, "applications.create", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const project = await requireLiveProject(w, params.id);
      const [row] = await w.tx
        .insert(applications)
        .values({
          id: createId("application"),
          workspaceId: caller.workspaceId,
          projectId: project.id,
          name: body.name,
          environment: body.environment,
          ingestKey: createSecret("hlx_pub"),
          widget: DEFAULT_WIDGET_CONFIG,
        })
        .returning();
      const application = toApplication(found(row, "Application"));
      w.upsert("applications", application);
      const { name, environment } = application;
      const subject = { type: "application" as const, id: application.id };
      await w.activity({ subject, projectId: project.id, verb: "application.connected", data: { name, environment } });
      await w.audit("application.connected", subject, { name, environment });
      return application;
    }),
  );

  endpoint(app, ctx, "applications.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(applications.workspaceId, caller.workspaceId), eq(applications.id, params.id));
      const [row] = await w.tx.select().from(applications).where(where).for("update");
      const before = found(row, "Application");
      const { rotateKey, ...fields } = body;
      const changes = changedFields(before, fields);
      if (!rotateKey && Object.keys(changes).length === 0) return toApplication(before);
      const [updated] = await w.tx
        .update(applications)
        .set({ ...fields, ...(rotateKey ? { ingestKey: createSecret("hlx_pub") } : {}), updatedAt: new Date() })
        .where(where)
        .returning();
      const application = toApplication(found(updated, "Application"));
      w.upsert("applications", application);
      const target = { type: "application", id: application.id };
      if (Object.keys(changes).length > 0) await w.audit("application.updated", target, { changes });
      if (rotateKey) await w.audit("application.key_rotated", target);
      return application;
    }),
  );

  endpoint(app, ctx, "applications.delete", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const s = schema;
      const ws = caller.workspaceId;
      const where = and(eq(applications.workspaceId, ws), eq(applications.id, params.id));
      const [row] = await w.tx.select().from(applications).where(where).for("update");
      const { id, name, environment, projectId } = found(row, "Application");

      // What the application captured goes with it. Feedback stays, with its diagnostics: it is what people said.
      const recordings = await w.tx
        .select({ id: s.recordings.id })
        .from(s.recordings)
        .where(and(eq(s.recordings.workspaceId, ws), eq(s.recordings.applicationId, id)));
      for (const part of chunks(recordings))
        await deleteRecordings(
          w,
          part.map((recording) => recording.id),
        );
      const errors = await w.tx
        .delete(s.errorGroups)
        .where(and(eq(s.errorGroups.workspaceId, ws), eq(s.errorGroups.applicationId, id)))
        .returning({ id: s.errorGroups.id });
      await deleteContent(
        w,
        "error_group",
        errors.map((group) => group.id),
      );
      for (const group of errors) w.remove("errorGroups", group.id);
      const captured = and(eq(s.diagnostics.workspaceId, ws), eq(s.diagnostics.applicationId, id));
      await w.tx.delete(s.diagnostics).where(and(captured, isNull(s.diagnostics.feedbackId)));
      await w.tx.update(s.diagnostics).set({ applicationId: null, errorGroupId: null }).where(captured);
      const feedback = await w.tx
        .update(s.feedback)
        .set({ applicationId: null })
        .where(and(eq(s.feedback.workspaceId, ws), eq(s.feedback.applicationId, id)))
        .returning();
      for (const item of feedback) w.upsert("feedback", toFeedback(item));
      await deleteContent(w, "application", [id]);
      await w.tx.delete(applications).where(where);
      w.remove("applications", id);
      await w.activity({
        subject: { type: "project", id: projectId },
        projectId,
        verb: "application.disconnected",
        data: { name, environment },
      });
      await w.audit("application.disconnected", { type: "application", id }, { name, environment });
      return { ok: true as const };
    }),
  );

  const assertLabelName = async (w: Write, name: string, exceptId = "") => {
    await takeTurns(w, "label-names");
    const [taken] = await w.tx
      .select({ id: labels.id })
      .from(labels)
      .where(
        and(
          eq(labels.workspaceId, w.workspaceId),
          sql`lower(${labels.name}) = lower(${name})`,
          ne(labels.id, exceptId),
        ),
      );
    if (taken) throw conflict(`There is already a label called ${name}`, { name: "Already in use" });
  };

  endpoint(app, ctx, "labels.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      // A label sent twice must not find its own name taken.
      await assertLabelName(w, body.name, body.id);
      const [row] = await w.tx
        .insert(labels)
        .values({ id: body.id ?? createId("label"), workspaceId: caller.workspaceId, name: body.name, hue: body.hue })
        .onConflictDoNothing({ target: labels.id })
        .returning();
      if (!row) throw alreadyCreated("This label was already created");
      w.upsert("labels", toLabel(row));
      return toLabel(row);
    }),
  );

  endpoint(app, ctx, "labels.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      if (body.name !== undefined) await assertLabelName(w, body.name, params.id);
      const where = and(eq(labels.workspaceId, caller.workspaceId), eq(labels.id, params.id));
      const [row] = await w.tx.select().from(labels).where(where).for("update");
      const before = found(row, "Label");
      if (Object.keys(changedFields(before, body)).length === 0) return toLabel(before);
      const [updated] = await w.tx.update(labels).set(body).where(where).returning();
      const label = toLabel(found(updated, "Label"));
      w.upsert("labels", label);
      return label;
    }),
  );

  endpoint(app, ctx, "labels.delete", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      // The label goes first: an issue that is getting it right now holds it, so this waits and then sees that issue.
      const [row] = await w.tx
        .delete(labels)
        .where(and(eq(labels.workspaceId, caller.workspaceId), eq(labels.id, params.id)))
        .returning();
      const { id, name } = found(row, "Label");
      const tagged = await w.tx
        .select({ id: issues.id })
        .from(issues)
        .where(
          and(eq(issues.workspaceId, caller.workspaceId), sql`${issues.labelIds} @> ${JSON.stringify([id])}::jsonb`),
        )
        .orderBy(asc(issues.id))
        .for("update");
      for (const part of chunks(tagged)) {
        const changed = await w.tx
          .update(issues)
          .set({ labelIds: sql`${issues.labelIds} - ${id}::text` })
          .where(
            and(
              eq(issues.workspaceId, caller.workspaceId),
              inArray(
                issues.id,
                part.map((issue) => issue.id),
              ),
            ),
          )
          .returning(issueColumns);
        for (const issue of changed) w.upsert("issues", toIssue(issue));
      }
      await deleteContent(w, "label", [id]);
      w.remove("labels", id);
      await w.audit("label.deleted", { type: "label", id }, { name, issues: tagged.length });
      return { ok: true as const };
    }),
  );
}
