import { can, type Role } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, count, eq, gt, inArray, sql } from "drizzle-orm";
import { type AppContext, type Caller, systemCaller } from "../kernel/context.ts";
import { createSecret, hashPassword, sha256 } from "../kernel/crypto.ts";
import { conflict, forbidden, found } from "../kernel/errors.ts";
import { Write, write } from "../kernel/write.ts";
import { loadIntegration } from "./credentials.ts";
import { EMAIL_JOB, emailConfigured, sealedEmail } from "./email.ts";

const DAY = 24 * 3600_000;
/** An emailed link lies in a mailbox, so it lives only as long as it takes to read a mail. */
const EMAILED_MINUTES = 30;
/** Enough for somebody who asks again, and too few to fill the mailbox of somebody else. */
const EMAILED_AT_ONCE = 3;
const EMAILED_A_DAY = 10;
const { auditLog, integrations, memberships, notifications, passwordLinks, sessions, users } = schema;

const membershipsOf = (tx: Database, userId: string) =>
  tx.select().from(memberships).where(eq(memberships.userId, userId)).orderBy(memberships.createdAt);

type Membership = typeof memberships.$inferSelect;
/** Whether somebody with these memberships may manage a person in every workspace that person is or was in. */
const mayManageAll = (makers: Membership[], theirs: Membership[]) => {
  const roles = new Map(makers.map((each) => [each.workspaceId, each.active ? (each.role as Role) : null]));
  return theirs.every((each) => mayManageAs(roles.get(each.workspaceId), each));
};
const mayManageAs = (role: Role | null | undefined, each: Membership) =>
  can(role, "members.manage") && (each.role !== "owner" || role === "owner");

/**
 * Whoever has a link can sign in as its person, in every workspace that person belongs to. So its maker must be allowed
 * to manage them in all of those, also in the ones the person was removed from, which may let them back in one day.
 * Checked when the link is made and once more when it is used, because roles change in between.
 */
async function assertMayReset(tx: Database, makerId: string, workspaceId: string, userId: string): Promise<void> {
  const theirs = await membershipsOf(tx, userId);
  const here = found(
    theirs.find((each) => each.workspaceId === workspaceId),
    "Member",
  );
  if (makerId === userId)
    throw forbidden("Change your own password in your settings, or ask another admin for a link.");
  const makers = await membershipsOf(tx, makerId);
  const role = makers.find((each) => each.workspaceId === workspaceId && each.active)?.role as Role | undefined;
  if (!can(role, "members.manage")) throw forbidden("Whoever made this link may no longer do so. Ask for a new one.");
  if (!mayManageAs(role, here)) throw forbidden("Only an owner can give another owner a new password");
  if (!here.active) throw conflict("This person is deactivated. Reactivate them first.");
  if (!mayManageAll(makers, theirs))
    throw forbidden(
      "This person also belongs to a workspace whose members you cannot manage, and the new password would open that one too. Ask whoever runs this server to make the link.",
    );
}

const linkRow = (token: string) =>
  and(eq(passwordLinks.tokenHash, sha256(token)), gt(passwordLinks.expiresAt, new Date()));

/** Records something about a person in each of their workspaces, where it matters just as much. */
async function auditEverywhere(w: Write, userId: string, action: string, data: Record<string, unknown>): Promise<void> {
  for (const { workspaceId, active } of await membershipsOf(w.tx, userId))
    if (active)
      await new Write(w.ctx, { ...w.caller, workspaceId }, w.tx).audit(action, { type: "user", id: userId }, data);
}

/** `maker` is null for the command on the server. A new link replaces the one before. */
export async function createPasswordLink(
  ctx: AppContext,
  maker: Caller | null,
  userId: string,
): Promise<{ url: string; expiresAt: string }> {
  // A token could otherwise become the person who made it, or anybody else.
  if (maker && !maker.userId) throw forbidden("Only a signed-in person can make a link for a new password");
  const token = createSecret("hlx_pwd");
  const expiresAt = new Date(Date.now() + DAY);
  const [membership] = (await membershipsOf(ctx.db, userId)).filter((each) => each.active);
  const caller = maker ?? systemCaller(found(membership, "An active member with this account").workspaceId);
  await write(ctx, caller, async (w) => {
    if (maker?.userId) await assertMayReset(w.tx, maker.userId, maker.workspaceId, userId);
    await w.tx.delete(passwordLinks).where(eq(passwordLinks.userId, userId));
    await w.tx.insert(passwordLinks).values({
      tokenHash: sha256(token),
      userId,
      workspaceId: maker?.workspaceId ?? null,
      createdBy: maker?.userId ?? null,
      expiresAt,
    });
    await auditEverywhere(w, userId, "member.password_link_created", maker ? {} : { onServer: true });
  });
  return { url: `${ctx.config.publicUrl}/password/${token}`, expiresAt: expiresAt.toISOString() };
}

/** Whose link this is. Refuses one that its maker could not make any more. */
export async function openPasswordLink(tx: Database, token: string) {
  const [row] = await tx
    .select({ link: passwordLinks, user: users })
    .from(passwordLinks)
    .innerJoin(users, eq(users.id, passwordLinks.userId))
    .where(linkRow(token));
  const { link, user } = found(row, "This link");
  if (link.createdBy && link.workspaceId) await assertMayReset(tx, link.createdBy, link.workspaceId, user.id);
  if (link.emailed && !(link.workspaceId && (await mayMailLink(tx, link.workspaceId, user.id))))
    throw forbidden("Whoever runs the mail server may no longer read this link. Ask for a new one.");
  const active = (await membershipsOf(tx, user.id)).filter((each) => each.active);
  const there = active.find((each) => each.workspaceId === link.workspaceId) ?? active[0];
  return { user, workspaceId: found(there, "An active member with this account").workspaceId };
}

/** Sets the password and signs the person out everywhere. Returns where to sign them in again. */
export async function redeemPasswordLink(
  ctx: AppContext,
  token: string,
  password: string,
  ip: string,
): Promise<{ userId: string; workspaceId: string }> {
  const { user, workspaceId } = await openPasswordLink(ctx.db, token);
  const passwordHash = await hashPassword(password);
  const actor = { type: "user" as const, id: user.id, name: user.name };
  await write(ctx, { ...systemCaller(workspaceId, actor), ip }, async (w) => {
    // Two uses at once: the second waits here and then finds nothing.
    await w.tx.select().from(users).where(eq(users.id, user.id)).for("update");
    await openPasswordLink(w.tx, token);
    await w.tx.delete(passwordLinks).where(eq(passwordLinks.userId, user.id));
    await w.tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await w.tx.delete(sessions).where(eq(sessions.userId, user.id));
    await auditEverywhere(w, user.id, "auth.password_reset", {});
    await tellPasswordChanged(w, user.email);
  });
  return { userId: user.id, workspaceId };
}

/** Whoever changed a password without the account's owner is noticed this way. */
export async function tellPasswordChanged(w: Write, email: string): Promise<void> {
  if (!(await emailConfigured(w.ctx, w.workspaceId, w.tx))) return;
  await w.enqueue(EMAIL_JOB, {
    to: email,
    subject: "Your HELIX password was changed",
    text: "The password of your HELIX account was changed, and every other browser was signed out.\n\nIf this was not you, ask an admin of your workspace for help at once.\n",
  });
}

/** Who shares a workspace with a person, and which of them could make a link for that person. */
async function peopleAround(tx: Database, userId: string) {
  const theirs = await membershipsOf(tx, userId);
  const places = theirs.filter((each) => each.active).map((each) => each.workspaceId);
  const around = await tx.select().from(memberships).where(inArray(memberships.workspaceId, places));
  const everywhere = await tx
    .select()
    .from(memberships)
    .where(inArray(memberships.userId, [...new Set(around.map((each) => each.userId))]));
  return {
    mayHelp: (id: string) =>
      mayManageAll(
        everywhere.filter((each) => each.userId === id),
        theirs,
      ),
    othersIn: (workspaceId: string) =>
      around.filter((each) => each.workspaceId === workspaceId && each.active && each.userId !== userId),
  };
}

/**
 * The mail server belongs to a workspace, and whoever runs it can read the mail. So a link goes through it only if
 * everyone who can choose that server, and whoever did choose it, could have made the link themselves. Otherwise an
 * admin could become an owner, even one who has left. Checked again when the link is used.
 */
async function mayMailLink(tx: Database, workspaceId: string, userId: string): Promise<boolean> {
  const [mail] = await tx
    .select({ configuredBy: integrations.configuredBy })
    .from(integrations)
    .where(and(eq(integrations.workspaceId, workspaceId), eq(integrations.kind, "email")));
  if (!mail?.configuredBy) return false;
  const { othersIn, mayHelp } = await peopleAround(tx, userId);
  const choosers = othersIn(workspaceId).filter((each) => can(each.role as Role, "integrations.manage"));
  return (mail.configuredBy === userId || mayHelp(mail.configuredBy)) && choosers.every((each) => mayHelp(each.userId));
}

/**
 * Somebody typed this address on the sign-in page and says they forgot the password. If it is an account, its mailbox
 * gets a link. Where that is not possible, those who may make a link hear about it in their inbox.
 */
export async function helpWithPassword(ctx: AppContext, address: string): Promise<void> {
  const [user] = await ctx.db.select().from(users).where(sql`lower(${users.email}) = ${address.trim().toLowerCase()}`);
  if (!user) return;
  const theirs = await membershipsOf(ctx.db, user.id);
  const places = theirs.filter((each) => each.active).map((each) => each.workspaceId);
  if (places.length === 0) return;

  for (const workspaceId of places) {
    if (!(await mayMailLink(ctx.db, workspaceId, user.id))) continue;
    // A server that failed its last check would swallow the link, and nobody would hear about it.
    const mail = await loadIntegration(ctx, workspaceId, "email");
    if (mail?.row.status !== "connected") continue;
    if (await emailPasswordLink(ctx, user, workspaceId)) return;
  }
  const { othersIn, mayHelp } = await peopleAround(ctx.db, user.id);
  for (const workspaceId of places) {
    const helpers = othersIn(workspaceId)
      .map((each) => each.userId)
      .filter(mayHelp);
    if (helpers.length > 0) return askForPasswordLink(ctx, user, workspaceId, helpers);
  }
  ctx.log.warn(
    { userId: user.id },
    "Somebody who forgot their password asked for help, and nobody in HELIX can give it. Run the reset-password command on this server.",
  );
}

type Person = typeof users.$inferSelect;

/** False when this person was sent so many today that it can only be somebody else asking. */
async function emailPasswordLink(ctx: AppContext, user: Person, workspaceId: string): Promise<boolean> {
  const token = createSecret("hlx_pwd");
  return write(ctx, systemCaller(workspaceId), async (w) => {
    await w.tx.select().from(users).where(eq(users.id, user.id)).for("update");
    // Older ones keep working until they expire. Otherwise a stranger could end every link by asking again.
    const alive = await w.tx
      .select({ tokenHash: passwordLinks.tokenHash })
      .from(passwordLinks)
      .where(
        and(
          eq(passwordLinks.userId, user.id),
          eq(passwordLinks.emailed, true),
          gt(passwordLinks.expiresAt, new Date()),
        ),
      );
    if (alive.length >= EMAILED_AT_ONCE) return true;
    const action = "auth.password_link_emailed";
    const [today] = await w.tx
      .select({ sent: count() })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.workspaceId, workspaceId),
          eq(auditLog.action, action),
          eq(auditLog.targetId, user.id),
          gt(auditLog.createdAt, new Date(Date.now() - DAY)),
        ),
      );
    if ((today?.sent ?? 0) >= EMAILED_A_DAY) return false;
    await w.tx.insert(passwordLinks).values({
      tokenHash: sha256(token),
      userId: user.id,
      workspaceId,
      emailed: true,
      expiresAt: new Date(Date.now() + EMAILED_MINUTES * 60_000),
    });
    await auditEverywhere(w, user.id, action, {});
    await w.enqueue(
      EMAIL_JOB,
      sealedEmail(ctx, workspaceId, {
        to: user.email,
        subject: "Choose a new HELIX password",
        text: `Somebody asked for a new password for your HELIX account.\n\nChoose one here:\n${ctx.config.publicUrl}/password/${token}\n\nThe link works once, for ${EMAILED_MINUTES} minutes. If you did not ask for it, ignore this message: your password stays as it is.\n`,
      }),
    );
    return true;
  });
}

/** Once a day for each person at most, however often somebody presses the button. */
async function askForPasswordLink(
  ctx: AppContext,
  user: Person,
  workspaceId: string,
  helpers: string[],
): Promise<void> {
  await write(ctx, systemCaller(workspaceId), async (w) => {
    await w.tx.select().from(users).where(eq(users.id, user.id)).for("update");
    const [told] = await w.tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, workspaceId),
          eq(notifications.kind, "system"),
          eq(notifications.subjectType, "user"),
          eq(notifications.subjectId, user.id),
          gt(notifications.createdAt, new Date(Date.now() - DAY)),
        ),
      )
      .limit(1);
    if (told) return;
    await w.notify(helpers, {
      kind: "system",
      title: `${user.name} forgot their password`,
      body: "Somebody asked for a new password on the sign-in page. Check with them that it was them, then make a password link under Settings, Members, and send it to them.",
      subject: { type: "user", id: user.id },
    });
  });
}
