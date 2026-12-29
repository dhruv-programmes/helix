import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";
import { API_PREFIX, can, createId, type Role } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authenticate } from "../kernel/auth.ts";
import { type AppContext, requireCapability } from "../kernel/context.ts";
import { createSecret, sha256 } from "../kernel/crypto.ts";
import { conflict, forbidden, found, HelixError, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { PermanentJobError } from "../kernel/jobs.ts";
import { toApiToken, toAuditEntry, toInvite, toUser, toWorkspace } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import {
  EMAIL_JOB,
  emailConfigured,
  type OutgoingEmail,
  openedEmail,
  sealedEmail,
  sendEmail,
} from "../services/email.ts";
import { exportWorkspace, openExport } from "../services/workspace-export.ts";
import { applyRetention } from "../services/workspace-retention.ts";
import { changedFields, takeTurns } from "../services/workspace-rules.ts";

const DAY = 24 * 3600_000;
const INVITE_DAYS = 7;

/** Workspace settings, members, invitations, tokens, audit log, retention, export. */
export function registerWorkspace(app: FastifyInstance, ctx: AppContext): void {
  const { workspaces, memberships, users, sessions, invites, apiTokens, auditLog, recordings } = schema;

  endpoint(app, ctx, "workspace.update", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      const [row] = await w.tx.select().from(workspaces).where(eq(workspaces.id, caller.workspaceId)).for("update");
      const before = found(row, "Workspace");
      const { retention, ...settings } = body.settings ?? {};
      const next = {
        name: body.name ?? before.name,
        settings: {
          ...before.settings,
          ...settings,
          retention: { ...before.settings.retention, ...retention },
        },
      };
      const changes = changedFields(before, next);
      if (Object.keys(changes).length === 0) return toWorkspace(before);
      const [after] = await w.tx.update(workspaces).set(next).where(eq(workspaces.id, before.id)).returning();
      const saved = toWorkspace(found(after, "Workspace"));
      const days = next.settings.retention.recordingsDays;
      if (days !== before.settings.retention.recordingsDays)
        await w.tx
          .update(recordings)
          .set({ expiresAt: sql`${recordings.createdAt} + ${days}::int * interval '1 day'` })
          .where(eq(recordings.workspaceId, before.id));
      w.upsert("workspaces", saved);
      await w.audit("workspace.updated", { type: "workspace", id: before.id }, { changes });
      return saved;
    }),
  );

  endpoint(app, ctx, "members.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const activeOwner = and(eq(memberships.role, "owner"), eq(memberships.active, true));
      // Locks every active owner too, always in the same order, so two owners cannot remove each other at once.
      const rows = await w.tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.workspaceId, caller.workspaceId), or(eq(memberships.userId, params.id), activeOwner)))
        .orderBy(memberships.userId)
        .for("update");
      const before = found(
        rows.find((row) => row.userId === params.id),
        "Member",
      );
      const role = body.role ?? (before.role as Role);
      const active = body.active ?? before.active;
      const where = and(eq(memberships.workspaceId, caller.workspaceId), eq(memberships.userId, before.userId));
      const [user] = await w.tx.select().from(users).where(eq(users.id, before.userId));
      const changes = changedFields(before, { role, active });
      if (Object.keys(changes).length === 0) return toUser(found(user, "Member"), before);

      if (role !== before.role && before.userId === caller.userId)
        throw forbidden("You cannot change your own role. Ask another owner or admin to do it.");
      // Otherwise a token could give someone more access than it has itself.
      if (role !== before.role && !caller.userId) throw forbidden("Only a signed-in person can change roles");
      if ((before.role === "owner" || role === "owner") && caller.role !== "owner")
        throw forbidden("Only an owner can add, change or remove owners");
      const losesOwner = before.role === "owner" && before.active && !(role === "owner" && active);
      if (losesOwner && !rows.some((row) => row.userId !== before.userId))
        throw conflict("A workspace needs at least one active owner. Make someone else an owner first.");

      const [after] = await w.tx.update(memberships).set({ role, active }).where(where).returning();
      if (!active) {
        await w.tx
          .delete(sessions)
          .where(and(eq(sessions.workspaceId, caller.workspaceId), eq(sessions.userId, before.userId)));
        // Runner tokens stay: they belong to a machine, and its runs would stop with them.
        await w.tx
          .update(apiTokens)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(apiTokens.workspaceId, caller.workspaceId),
              eq(apiTokens.kind, "api"),
              isNull(apiTokens.revokedAt),
              eq(apiTokens.createdBy, before.userId),
            ),
          );
      }
      // An invitation is a way in, so those a person made end with their right to invite.
      const withdrawn =
        active && can(role, "members.manage")
          ? []
          : await w.tx
              .delete(invites)
              .where(
                and(
                  eq(invites.workspaceId, caller.workspaceId),
                  eq(invites.invitedBy, before.userId),
                  isNull(invites.acceptedAt),
                ),
              )
              .returning({ email: invites.email });
      const member = toUser(found(user, "Member"), found(after, "Member"));
      w.upsert("users", member);
      await w.audit(
        "member.updated",
        { type: "user", id: before.userId },
        { changes, ...(withdrawn.length > 0 ? { withdrawnInvitations: withdrawn.map(({ email }) => email) } : {}) },
      );
      return member;
    }),
  );

  endpoint(app, ctx, "invites.list", async ({ caller }) =>
    (
      await ctx.db
        .select()
        .from(invites)
        .where(
          and(
            eq(invites.workspaceId, caller.workspaceId),
            isNull(invites.acceptedAt),
            gt(invites.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(invites.createdAt))
    ).map(toInvite),
  );

  endpoint(app, ctx, "invites.create", async ({ caller, body }) => {
    // An invited admin would outlive the token that invited them.
    if (!caller.userId) throw forbidden("Only a signed-in person can invite people");
    const email = body.email.trim().toLowerCase();
    const token = createSecret("hlx_inv");
    const url = `${ctx.config.publicUrl}/invite/${token}`;
    const emailed = await emailConfigured(ctx, caller.workspaceId);
    const invite = await write(ctx, caller, async (w) => {
      await takeTurns(w, "invites");
      const [member] = await w.tx
        .select({ role: memberships.role, active: memberships.active })
        .from(users)
        .innerJoin(memberships, eq(memberships.userId, users.id))
        .where(and(eq(memberships.workspaceId, caller.workspaceId), sql`lower(${users.email}) = ${email}`));
      if (member?.active) throw conflict("This person is already in the workspace", { email: "Already a member" });
      if (member?.role === "owner" && caller.role !== "owner")
        throw forbidden("Only an owner can add, change or remove owners");
      await w.tx
        .delete(invites)
        .where(and(eq(invites.workspaceId, caller.workspaceId), eq(invites.email, email), isNull(invites.acceptedAt)));
      const [row] = await w.tx
        .insert(invites)
        .values({
          id: createId("invite"),
          workspaceId: caller.workspaceId,
          email,
          role: body.role,
          tokenHash: sha256(token),
          invitedBy: caller.userId,
          expiresAt: new Date(Date.now() + INVITE_DAYS * DAY),
        })
        .returning();
      const created = found(row, "Invitation");
      await w.audit("invite.created", { type: "invite", id: created.id }, { email, role: body.role });
      if (emailed) {
        const [workspace] = await w.tx
          .select({ name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, caller.workspaceId));
        const name = found(workspace, "Workspace").name;
        const text = `${caller.actor.name} invited you to ${name} on HELIX.\n\nJoin here:\n${url}\n\nThe link works once and expires in ${INVITE_DAYS} days. If you did not expect this, ignore this message.\n`;
        await w.enqueue(
          EMAIL_JOB,
          sealedEmail(ctx, caller.workspaceId, { to: email, subject: `Join ${name} on HELIX`, text }),
        );
      }
      return created;
    });
    return { invite: toInvite(invite), url, emailed };
  });

  endpoint(app, ctx, "invites.revoke", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .delete(invites)
        .where(and(eq(invites.workspaceId, caller.workspaceId), eq(invites.id, params.id), isNull(invites.acceptedAt)))
        .returning();
      const { id, email } = found(row, "Invitation");
      await w.audit("invite.revoked", { type: "invite", id }, { email });
      return { ok: true as const };
    }),
  );

  // Execution tokens come and go with their run and are no one's to manage.
  const managedTokens = (workspaceId: string) =>
    and(
      eq(apiTokens.workspaceId, workspaceId),
      inArray(apiTokens.kind, ["api", "runner"]),
      isNull(apiTokens.revokedAt),
    );

  endpoint(app, ctx, "tokens.list", async ({ caller }) =>
    (
      await ctx.db.select().from(apiTokens).where(managedTokens(caller.workspaceId)).orderBy(desc(apiTokens.createdAt))
    ).map(toApiToken),
  );

  endpoint(app, ctx, "tokens.create", async ({ caller, body }) => {
    // A token that could make tokens would outlive its own expiry and revocation.
    if (!caller.userId) throw forbidden("Only a signed-in person can create tokens");
    const scopes = [...new Set(body.scopes)];
    const missing = scopes.filter((scope) => !caller.capabilities.has(scope));
    if (missing.length > 0)
      throw new HelixError("forbidden", `You cannot give a token access you do not have: ${missing.join(", ")}`, {
        scopes: "More than your own access",
      });
    const secret = createSecret("hlx_api");
    const token = await write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .insert(apiTokens)
        .values({
          id: createId("token"),
          workspaceId: caller.workspaceId,
          kind: "api",
          name: body.name,
          tokenHash: sha256(secret),
          scopes,
          createdBy: caller.userId,
          expiresAt: body.expiresInDays === null ? null : new Date(Date.now() + body.expiresInDays * DAY),
        })
        .returning();
      const created = found(row, "Token");
      await w.audit("token.created", { type: "token", id: created.id }, { name: created.name, scopes });
      return created;
    });
    return { token: toApiToken(token), secret };
  });

  endpoint(app, ctx, "tokens.revoke", async ({ caller, params }) =>
    write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .update(apiTokens)
        .set({ revokedAt: new Date() })
        .where(and(managedTokens(caller.workspaceId), eq(apiTokens.id, params.id)))
        .returning();
      const { id, name, kind } = found(row, "Token");
      await w.audit("token.revoked", { type: "token", id }, { name, kind });
      return { ok: true as const };
    }),
  );

  endpoint(app, ctx, "audit.list", async ({ caller, query }) => {
    const rows = await ctx.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.workspaceId, caller.workspaceId),
          query.cursor === undefined ? undefined : lt(auditLog.id, query.cursor),
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(query.limit + 1);
    const items = rows.slice(0, query.limit).map(toAuditEntry);
    return { items, nextCursor: rows.length > query.limit ? (items.at(-1)?.id ?? null) : null };
  });

  endpoint(app, ctx, "system.export", async ({ caller }) => ({ url: await exportWorkspace(ctx, caller) }), {
    rateLimit: { max: 6, timeWindow: "1 minute" },
  });

  app.get(`${API_PREFIX}/system/exports/:id`, { schema: { hide: true } }, async (request, reply) => {
    const caller = await authenticate(ctx, request);
    if (!caller) throw unauthorized();
    requireCapability(caller, "workspace.manage");
    const file = await openExport(ctx, caller.workspaceId, (request.params as { id: string }).id);
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header("content-type", "application/json; charset=utf-8")
      .header("content-disposition", `attachment; filename="helix-export-${day}.json"`)
      .header("cache-control", "private, no-store")
      .send(
        pipeline(file, createGunzip(), (error) => {
          if (error) ctx.log.warn({ err: error }, "export download ended early");
        }),
      );
  });

  ctx.jobs.register(EMAIL_JOB, async (job) => {
    if (!job.workspaceId) throw new PermanentJobError("An email needs a workspace to send from");
    await sendEmail(ctx, job.workspaceId, openedEmail(ctx, job.workspaceId, job.payload as unknown as OutgoingEmail));
  });
  ctx.jobs.every("retention", DAY, () => applyRetention(ctx));
}
