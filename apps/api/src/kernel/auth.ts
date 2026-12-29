import {
  type Capability,
  MUTATION_ID_HEADER,
  ROLE_CAPABILITIES,
  type Role,
  WORKSPACE_ID_HEADER,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppContext, Caller } from "./context.ts";
import { createSecret, sha256 } from "./crypto.ts";
import { forbidden, HelixError, unauthorized } from "./errors.ts";

export const SESSION_COOKIE = "helix_session";
const SESSION_DAYS = 30;
const TOUCH_MS = 10 * 60_000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const secure = (ctx: AppContext) => ctx.config.publicUrl.startsWith("https://");

export async function startSession(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  workspaceId: string,
): Promise<void> {
  const token = createSecret("hlx_ses");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 3600_000);
  await ctx.db.insert(schema.sessions).values({
    tokenHash: sha256(token),
    userId,
    workspaceId,
    expiresAt,
    ip: request.ip,
    userAgent: request.headers["user-agent"]?.slice(0, 300) ?? null,
  });
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: secure(ctx),
    expires: expiresAt,
  });
}

export async function endSession(ctx: AppContext, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  if (token) await ctx.db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, sha256(token)));
  reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure: secure(ctx) });
}

/**
 * A browser sends the session cookie with cross-site form posts under some conditions. SameSite=Lax stops most of
 * them; requiring a matching Origin on every write stops the rest.
 */
function assertSameOrigin(ctx: AppContext, request: FastifyRequest): void {
  if (SAFE_METHODS.has(request.method)) return;
  const origin = request.headers.origin;
  if (!origin) {
    if (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin")
      throw forbidden("Cross-site request blocked");
    return;
  }
  const allowed = new Set([new URL(ctx.config.publicUrl).origin]);
  if (request.headers.host) allowed.add(`${request.protocol}://${request.headers.host}`);
  if (!allowed.has(origin))
    throw forbidden(
      "Cross-site request blocked. If HELIX runs behind a proxy, set PUBLIC_URL to the address people use.",
    );
}

/**
 * Refuses a tab that still shows the workspace its session has left. Without this it would mix the two: rows of the
 * new workspace among the old ones, and changes meant for one stored in the other.
 */
export function assertSameWorkspace(caller: Pick<Caller, "workspaceId">, shown: unknown): void {
  if (typeof shown === "string" && shown !== caller.workspaceId)
    throw new HelixError(
      "workspace_changed",
      "You switched to another workspace in another tab, so nothing was read or changed here.",
    );
}

const mutationId = (request: FastifyRequest) => {
  const value = request.headers[MUTATION_ID_HEADER];
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : null;
};

/** Bearer tokens for scripts, MCP clients and executions. Runner tokens work only on the runner protocol. */
export async function authenticateToken(
  ctx: AppContext,
  request: FastifyRequest,
  kinds: readonly ("api" | "runner" | "execution")[],
): Promise<{ caller: Caller; token: typeof schema.apiTokens.$inferSelect } | null> {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const now = new Date();
  const [row] = await ctx.db
    .select({ token: schema.apiTokens, creator: { role: schema.memberships.role, active: schema.memberships.active } })
    .from(schema.apiTokens)
    .leftJoin(
      schema.memberships,
      and(
        eq(schema.memberships.workspaceId, schema.apiTokens.workspaceId),
        eq(schema.memberships.userId, schema.apiTokens.createdBy),
      ),
    )
    .where(
      and(
        eq(schema.apiTokens.tokenHash, sha256(header.slice(7).trim())),
        isNull(schema.apiTokens.revokedAt),
        or(isNull(schema.apiTokens.expiresAt), gt(schema.apiTokens.expiresAt, now)),
      ),
    );
  const token = row?.token;
  if (!token || !kinds.includes(token.kind))
    throw unauthorized("This token is not valid here, or it has expired or been revoked");
  if (!token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() > TOUCH_MS) {
    await ctx.db.update(schema.apiTokens).set({ lastUsedAt: now }).where(eq(schema.apiTokens.id, token.id));
  }
  // A script may never do more than the person who made its token, also after that person's role changed.
  const { creator } = row;
  const allowed =
    token.kind === "api" && creator ? (creator.active ? ROLE_CAPABILITIES[creator.role as Role] : []) : null;
  const scopes = token.scopes as Capability[];
  return {
    token,
    caller: {
      workspaceId: token.workspaceId,
      userId: null,
      role: null,
      capabilities: new Set(allowed ? scopes.filter((scope) => allowed.includes(scope)) : scopes),
      actor:
        token.kind === "execution"
          ? { type: "agent", id: token.executionId, name: token.name }
          : { type: "integration", id: token.id, name: token.name },
      tokenId: token.id,
      executionId: token.executionId,
      ip: request.ip,
      mutationId: mutationId(request),
      automationDepth: 0,
    },
  };
}

async function authenticateSession(ctx: AppContext, request: FastifyRequest): Promise<Caller | null> {
  const cookie = request.cookies[SESSION_COOKIE];
  if (!cookie) return null;
  const tokenHash = sha256(cookie);
  const [row] = await ctx.db
    .select({
      session: schema.sessions,
      user: schema.users,
      role: schema.memberships.role,
      active: schema.memberships.active,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .innerJoin(
      schema.memberships,
      and(
        eq(schema.memberships.userId, schema.sessions.userId),
        eq(schema.memberships.workspaceId, schema.sessions.workspaceId),
      ),
    )
    .where(and(eq(schema.sessions.tokenHash, tokenHash), gt(schema.sessions.expiresAt, new Date())));
  if (!row?.active) return null;
  assertSameOrigin(ctx, request);
  assertSameWorkspace(row.session, request.headers[WORKSPACE_ID_HEADER]);
  if (Date.now() - row.session.lastSeenAt.getTime() > TOUCH_MS) {
    await ctx.db
      .update(schema.sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 3600_000) })
      .where(eq(schema.sessions.tokenHash, tokenHash));
  }
  const role = row.role as Role;
  return {
    workspaceId: row.session.workspaceId,
    userId: row.user.id,
    role,
    capabilities: new Set(ROLE_CAPABILITIES[role]),
    actor: { type: "user", id: row.user.id, name: row.user.name },
    tokenId: null,
    executionId: null,
    ip: request.ip,
    mutationId: mutationId(request),
    automationDepth: 0,
  };
}

/** An execution's token opens the MCP server only, which leaves out what an agent has no use for. */
export async function authenticate(ctx: AppContext, request: FastifyRequest): Promise<Caller | null> {
  const token = await authenticateToken(ctx, request, ["api"]);
  return token ? token.caller : authenticateSession(ctx, request);
}
