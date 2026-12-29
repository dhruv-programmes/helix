import { DEFAULT_PREFERENCES, type Role } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { authenticate, endSession, SESSION_COOKIE, startSession } from "../kernel/auth.ts";
import type { AppContext } from "../kernel/context.ts";
import { systemCaller } from "../kernel/context.ts";
import { hashPassword, safeEqual, sha256, verifyPassword } from "../kernel/crypto.ts";
import { badRequest, conflict, forbidden, found, HelixError, notFound, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toUser, toWorkspace } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { EMAIL_JOB, emailConfigured } from "../services/email.ts";
import {
  createPasswordLink,
  helpWithPassword,
  openPasswordLink,
  redeemPasswordLink,
  tellPasswordChanged,
} from "../services/password-links.ts";
import { changedFields } from "../services/workspace-rules.ts";
import { addMember, createUser, createWorkspace } from "../services/workspaces.ts";

const STRICT = { max: 10, timeWindow: "1 minute" };
/** Compared against when no account matches, so a wrong email takes as long as a wrong password. */
const DECOY = hashPassword("decoy-password-for-timing");

export async function sessionInfo(ctx: AppContext, userId: string, workspaceId: string) {
  const rows = await ctx.db
    .select({ user: schema.users, membership: schema.memberships, workspace: schema.workspaces })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
    .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.active, true)));
  const current = rows.find((row) => row.workspace.id === workspaceId);
  if (!current) throw unauthorized();
  return {
    user: toUser(current.user, current.membership),
    workspace: toWorkspace(current.workspace),
    preferences: { ...DEFAULT_PREFERENCES, ...current.membership.preferences },
    workspaces: rows.map((row) => ({
      id: row.workspace.id,
      slug: row.workspace.slug,
      name: row.workspace.name,
      role: row.membership.role as Role,
    })),
  };
}

export function registerAuth(app: FastifyInstance, ctx: AppContext): void {
  const needsSetup = async () => {
    const [row] = await ctx.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    return !row;
  };

  endpoint(app, ctx, "auth.status", async ({ request }) => {
    const caller = await authenticate(ctx, request).catch(() => null);
    return { needsSetup: await needsSetup(), signedIn: Boolean(caller?.userId) };
  });

  endpoint(
    app,
    ctx,
    "auth.setup",
    async ({ body, request, reply }) => {
      if (ctx.config.setupToken && !safeEqual(body.setupToken ?? "", ctx.config.setupToken)) {
        throw new HelixError("forbidden", "Enter the setup token from this server's configuration", {
          setupToken: "Does not match SETUP_TOKEN",
        });
      }
      const passwordHash = await hashPassword(body.password);
      const { user, workspace } = await ctx.db.transaction(async (tx) => {
        // Two people opening a fresh instance at once must not both become its owner.
        await tx.execute(sql`lock table users in share row exclusive mode`);
        const [existing] = await tx.select({ id: schema.users.id }).from(schema.users).limit(1);
        if (existing) throw conflict("HELIX is already set up. Sign in instead.");
        const db = tx as unknown as AppContext["db"];
        const created = await createWorkspace(db, { name: body.workspaceName });
        const owner = await createUser(db, { email: body.email, name: body.name, passwordHash });
        await addMember(db, created.id, owner.id, "owner");
        return { user: owner, workspace: created };
      });
      await startSession(ctx, request, reply, user.id, workspace.id);
      return sessionInfo(ctx, user.id, workspace.id);
    },
    { rateLimit: STRICT },
  );

  endpoint(
    app,
    ctx,
    "auth.login",
    async ({ body, request, reply }) => {
      const [user] = await ctx.db
        .select()
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${body.email.trim().toLowerCase()}`);
      const valid = await verifyPassword(body.password, user?.passwordHash ?? (await DECOY));
      const [membership] = user
        ? await ctx.db
            .select()
            .from(schema.memberships)
            .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.active, true)))
            .orderBy(schema.memberships.createdAt)
            .limit(1)
        : [];
      if (!user || !valid || !membership) throw unauthorized("That email and password do not match");
      await startSession(ctx, request, reply, user.id, membership.workspaceId);
      await write(
        ctx,
        { ...systemCaller(membership.workspaceId, { type: "user", id: user.id, name: user.name }), ip: request.ip },
        (w) => w.audit("auth.signed_in"),
      );
      return sessionInfo(ctx, user.id, membership.workspaceId);
    },
    { rateLimit: STRICT },
  );

  endpoint(app, ctx, "auth.logout", async ({ request, reply }) => {
    await endSession(ctx, request, reply);
    // Files and recordings that were looked at stay in the browser's cache otherwise.
    reply.header("clear-site-data", '"cache"');
    return { ok: true };
  });

  endpoint(app, ctx, "auth.session", async ({ caller }) =>
    sessionInfo(ctx, caller.userId as string, caller.workspaceId),
  );

  endpoint(app, ctx, "auth.switch", async ({ caller, body, request, reply }) => {
    const info = await sessionInfo(ctx, caller.userId as string, body.workspaceId).catch(() => {
      throw forbidden("You are not a member of that workspace");
    });
    await endSession(ctx, request, reply);
    await startSession(ctx, request, reply, caller.userId as string, body.workspaceId);
    return info;
  });

  endpoint(
    app,
    ctx,
    "workspaces.create",
    async ({ caller, body, request, reply }) => {
      const userId = caller.userId as string;
      const { memberships } = schema;
      const workspace = await ctx.db.transaction(async (tx) => {
        // Owning one is what shows that this installation is theirs to divide up. Being invited to one is not.
        const [owned] = await tx
          .select({ id: memberships.workspaceId })
          .from(memberships)
          .where(and(eq(memberships.userId, userId), eq(memberships.active, true), eq(memberships.role, "owner")))
          .limit(1);
        if (!owned)
          throw forbidden("Only someone who owns a workspace here can create another one. Ask an owner to do it.");
        const db = tx as unknown as AppContext["db"];
        const created = await createWorkspace(db, { name: body.name });
        await addMember(db, created.id, userId, "owner");
        return created;
      });
      await write(ctx, { ...caller, workspaceId: workspace.id }, (w) =>
        w.audit("workspace.created", { type: "workspace", id: workspace.id }, { name: workspace.name }),
      );
      await endSession(ctx, request, reply);
      await startSession(ctx, request, reply, userId, workspace.id);
      return sessionInfo(ctx, userId, workspace.id);
    },
    { rateLimit: STRICT },
  );

  endpoint(
    app,
    ctx,
    "auth.password",
    async ({ caller, body, request, reply }) => {
      const userId = caller.userId as string;
      const [user] = await ctx.db.select().from(schema.users).where(eq(schema.users.id, userId));
      if (!(await verifyPassword(body.current, found(user, "Account").passwordHash)))
        throw badRequest("Your current password is not right", { current: "Does not match" });
      const passwordHash = await hashPassword(body.next);
      await write(ctx, caller, async (w) => {
        await w.tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, userId));
        // Everyone holding an old session has to sign in again.
        await w.tx.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
        await w.tx.delete(schema.passwordLinks).where(eq(schema.passwordLinks.userId, userId));
        await w.audit("auth.password_changed");
        await tellPasswordChanged(w, found(user, "Account").email);
      });
      await startSession(ctx, request, reply, userId, caller.workspaceId);
      return { ok: true };
    },
    { rateLimit: STRICT },
  );

  endpoint(app, ctx, "members.passwordLink", async ({ caller, params }) => createPasswordLink(ctx, caller, params.id), {
    rateLimit: STRICT,
  });
  endpoint(
    app,
    ctx,
    "auth.forgot",
    async ({ body }) => {
      // Answered before anything is looked up, so neither the words nor the time tell whether the account exists. The
      // work waits a random moment, because on a small server it slows down the next answer.
      const wait = ctx.config.env === "test" ? 0 : 500 + Math.random() * 4000;
      setTimeout(() => {
        helpWithPassword(ctx, body.email).catch((error) =>
          ctx.log.error({ err: error }, "Could not help with a forgotten password"),
        );
      }, wait);
      return { ok: true as const };
    },
    { rateLimit: STRICT },
  );
  /** Whoever opens a dead link learns that it is dead, and not which role somebody lost. */
  const orGone = (error: unknown): never => {
    throw error instanceof HelixError && ["forbidden", "conflict"].includes(error.code) ? notFound("This link") : error;
  };
  endpoint(
    app,
    ctx,
    "auth.passwordLink",
    async ({ params }) => {
      const { user } = await openPasswordLink(ctx.db, params.token).catch(orGone);
      return { email: user.email };
    },
    { rateLimit: STRICT },
  );
  endpoint(
    app,
    ctx,
    "auth.resetPassword",
    async ({ params, body, request, reply }) => {
      const { userId, workspaceId } = await redeemPasswordLink(ctx, params.token, body.password, request.ip).catch(
        orGone,
      );
      await startSession(ctx, request, reply, userId, workspaceId);
      return sessionInfo(ctx, userId, workspaceId);
    },
    { rateLimit: STRICT },
  );
  ctx.jobs.every("expired-password-links", 3600_000, async () => {
    await ctx.db.delete(schema.passwordLinks).where(lt(schema.passwordLinks.expiresAt, new Date()));
  });

  endpoint(
    app,
    ctx,
    "auth.profile",
    async ({ caller, body }) => {
      const { users, memberships } = schema;
      const userId = caller.userId as string;
      const [row] = await ctx.db.select().from(users).where(eq(users.id, userId));
      const before = found(row, "Account");
      const fields = { name: body.name ?? before.name, email: body.email?.trim().toLowerCase() ?? before.email };
      const isNewEmail = fields.email !== before.email;
      // Whoever finds an unlocked computer must not be able to take the account with it.
      if (isNewEmail && !(await verifyPassword(body.password ?? "", before.passwordHash)))
        throw badRequest("Enter your current password to change your email", { password: "Does not match" });
      const tellsOldAddress = isNewEmail && (await emailConfigured(ctx, caller.workspaceId));

      const { user, elsewhere } = await write(ctx, caller, async (w) => {
        // Two people taking the same address at once: the second waits here and then finds it taken.
        await w.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`email:${fields.email}`}))`);
        const [taken] = await w.tx
          .select({ id: users.id })
          .from(users)
          .where(and(sql`lower(${users.email}) = ${fields.email}`, ne(users.id, userId)));
        if (taken) throw conflict("Another account uses this email", { email: "Already in use" });
        const [after] = await w.tx.update(users).set(fields).where(eq(users.id, userId)).returning();
        // A link in the old mailbox must not open the account that has just left it.
        if (isNewEmail) await w.tx.delete(schema.passwordLinks).where(eq(schema.passwordLinks.userId, userId));
        const saved = found(after, "Account");
        const mine = await w.tx.select().from(memberships).where(eq(memberships.userId, userId));
        const here = found(
          mine.find((each) => each.workspaceId === caller.workspaceId),
          "Membership",
        );
        const result = toUser(saved, here);
        w.upsert("users", result);
        const changes = changedFields(before, fields);
        if (Object.keys(changes).length > 0)
          await w.audit("auth.profile_changed", { type: "user", id: userId }, { changes });
        if (tellsOldAddress)
          await w.enqueue(EMAIL_JOB, {
            to: before.email,
            subject: "Your HELIX email was changed",
            text: `You now sign in to HELIX with ${fields.email} instead of this address.\n\nIf this was not you, ask an administrator of your workspace for help at once.\n`,
          });
        return {
          user: result,
          elsewhere: mine
            .filter((each) => each.workspaceId !== caller.workspaceId)
            .map((each) => ({ workspaceId: each.workspaceId, member: toUser(saved, each) })),
        };
      });
      // The other workspaces this person belongs to show the same name.
      for (const { workspaceId, member } of elsewhere)
        await write(ctx, systemCaller(workspaceId, caller.actor), async (w) => {
          w.upsert("users", member);
        });
      return user;
    },
    { rateLimit: STRICT },
  );

  /** Enough of the stored hash to name a session. The whole of it stays here. */
  const sessionId = sql<string>`left(${schema.sessions.tokenHash}, 24)`;
  endpoint(app, ctx, "auth.sessions", async ({ caller, request }) => {
    const { sessions, workspaces } = schema;
    const rows = await ctx.db
      .select({ session: sessions, id: sessionId, workspaceName: workspaces.name })
      .from(sessions)
      .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
      .where(and(eq(sessions.userId, caller.userId as string), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
    const current = sha256(request.cookies[SESSION_COOKIE] ?? "");
    return rows.map(({ session, id, workspaceName }) => ({
      id,
      workspaceName,
      userAgent: session.userAgent,
      ip: session.ip,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt.toISOString(),
      isCurrent: session.tokenHash === current,
    }));
  });
  endpoint(app, ctx, "auth.endSession", async ({ caller, params }) => {
    const { sessions } = schema;
    await write(ctx, caller, async (w) => {
      const ended = await w.tx
        .delete(sessions)
        .where(and(eq(sessions.userId, caller.userId as string), eq(sessionId, params.id)))
        .returning({ userId: sessions.userId });
      found(ended[0], "Session");
      await w.audit("auth.session_ended");
    });
    return { ok: true };
  });

  const openInvite = async (token: string) => {
    const [row] = await ctx.db
      .select({ invite: schema.invites, workspaceName: schema.workspaces.name })
      .from(schema.invites)
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.invites.workspaceId))
      .where(
        and(
          eq(schema.invites.tokenHash, sha256(token)),
          isNull(schema.invites.acceptedAt),
          gt(schema.invites.expiresAt, new Date()),
        ),
      );
    return found(row, "Invitation");
  };
  const userByEmail = async (email: string) =>
    (await ctx.db.select().from(schema.users).where(sql`lower(${schema.users.email}) = ${email.toLowerCase()}`))[0];

  endpoint(
    app,
    ctx,
    "auth.invite",
    async ({ params }) => {
      const { invite, workspaceName } = await openInvite(params.token);
      return { email: invite.email, workspaceName, existingUser: Boolean(await userByEmail(invite.email)) };
    },
    { rateLimit: STRICT },
  );

  endpoint(
    app,
    ctx,
    "auth.accept",
    async ({ params, body, request, reply }) => {
      const { invite } = await openInvite(params.token);
      const existing = await userByEmail(invite.email);
      // An existing account joins with its own password; the invitation alone must not reset it.
      if (existing && !(await verifyPassword(body.password, existing.passwordHash)))
        throw badRequest("Enter the password of your existing HELIX account", {
          password: "Does not match your account",
        });
      const passwordHash = existing ? null : await hashPassword(body.password);
      const userId = await write(ctx, systemCaller(invite.workspaceId), async (w) => {
        const [claimed] = await w.tx
          .update(schema.invites)
          .set({ acceptedAt: new Date() })
          .where(and(eq(schema.invites.id, invite.id), isNull(schema.invites.acceptedAt)))
          .returning();
        if (!claimed) throw conflict("This invitation was already used");
        const user =
          existing ??
          (await createUser(w.tx, { email: invite.email, name: body.name, passwordHash: passwordHash as string }));
        const [already] = await w.tx
          .select()
          .from(schema.memberships)
          .where(and(eq(schema.memberships.workspaceId, invite.workspaceId), eq(schema.memberships.userId, user.id)));
        const [membership] = already
          ? await w.tx
              .update(schema.memberships)
              // Someone who was let back in by other means keeps the role they have by now.
              .set({ active: true, role: already.active ? already.role : invite.role })
              .where(
                and(eq(schema.memberships.workspaceId, invite.workspaceId), eq(schema.memberships.userId, user.id)),
              )
              .returning()
          : [await addMember(w.tx, invite.workspaceId, user.id, invite.role as Role)];
        w.upsert("users", toUser(user, found(membership, "Membership")));
        await w.audit("member.joined", { type: "user", id: user.id }, { role: invite.role });
        return user.id;
      });
      await startSession(ctx, request, reply, userId, invite.workspaceId);
      return sessionInfo(ctx, userId, invite.workspaceId);
    },
    { rateLimit: STRICT },
  );
}
