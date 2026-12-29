import { createId, type IntegrationKind } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { type AppContext, type Caller, systemCaller } from "../kernel/context.ts";
import { createSecret } from "../kernel/crypto.ts";
import { badRequest, conflict, found, HelixError } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toIntegration } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { type IntegrationRow, loadIntegration, secretContext, webhookSecretContext } from "../services/credentials.ts";
import {
  checkIntegration,
  credentialTarget,
  listGitHubRepositories,
  parseIntegrationConfig,
  recordCheck,
} from "../services/integration-checks.ts";

const HOUR = 3600_000;
const CHECK_EVERY = 6 * HOUR;
const t = schema.integrations;
const DEFAULT_NAME: Record<IntegrationKind, string> = { github: "GitHub", email: "Email", ai: "AI provider" };

const defaultName = (kind: IntegrationKind, account: string | null) =>
  account ? `${DEFAULT_NAME[kind]} (${account})` : DEFAULT_NAME[kind];
/** A name HELIX made up contains the account, so it is made again when the credential may be someone else's. */
const chosenName = (kind: IntegrationKind, name: string | undefined) =>
  name === DEFAULT_NAME[kind] || name?.startsWith(`${DEFAULT_NAME[kind]} (`) ? undefined : name;

const matching = (workspaceId: string, kind: IntegrationKind) => and(eq(t.workspaceId, workspaceId), eq(t.kind, kind));

async function findRow(on: Database, workspaceId: string, kind: IntegrationKind): Promise<IntegrationRow | null> {
  return (await on.select().from(t).where(matching(workspaceId, kind)))[0] ?? null;
}

function storedSecret(ctx: AppContext, row: IntegrationRow): string | null {
  if (!row.secretCipher) return null;
  try {
    return ctx.vault.open(row.secretCipher, secretContext(row.id));
  } catch {
    // The cipher is bound to HELIX_SECRET_KEY. Retrying cannot help; entering the credential again does.
    throw badRequest(
      "The stored credential cannot be read, because this server's secret key changed. Enter it again.",
      {
        secret: "Enter it again",
      },
    );
  }
}

/** Checks a saved connection and records the outcome. A failure is an outcome here, not an error. */
async function recheck(ctx: AppContext, caller: Caller, row: IntegrationRow): Promise<IntegrationRow> {
  const kind = row.kind as IntegrationKind;
  let outcome: Pick<IntegrationRow, "status" | "lastError" | "permissions">;
  try {
    const { permissions } = await checkIntegration(ctx, kind, row.config, storedSecret(ctx, row));
    outcome = { status: "connected", lastError: null, permissions };
  } catch (error) {
    if (!(error instanceof HelixError)) ctx.log.error({ err: error, integration: row.id }, "integration check failed");
    const lastError =
      error instanceof HelixError ? error.message : "The check failed. The details are in the server log.";
    outcome = { status: "error", lastError, permissions: row.permissions };
  }
  return recordCheck(ctx, caller, row, outcome);
}

/** Whether `config.webhookSecret` was sent: it is a secret, so it is taken out before config is stored and synced. */
function takeWebhookSecret(kind: IntegrationKind, input: Record<string, unknown>) {
  if (kind !== "github" || !("webhookSecret" in input)) return { webhookSecret: null, input };
  const { webhookSecret, ...rest } = input;
  if (typeof webhookSecret !== "string" || webhookSecret.length < 16 || webhookSecret.length > 200)
    throw badRequest("A webhook secret needs 16 to 200 characters", { "config.webhookSecret": "16 to 200 characters" });
  return { webhookSecret, input: rest };
}

/** Notices expired tokens and changed passwords before someone needs them. */
export async function checkDueIntegrations(ctx: AppContext, now = Date.now()): Promise<void> {
  const due = await ctx.db
    .select()
    .from(t)
    .where(
      and(ne(t.status, "disabled"), or(isNull(t.lastCheckedAt), lt(t.lastCheckedAt, new Date(now - CHECK_EVERY)))),
    );
  for (const row of due) {
    try {
      await recheck(ctx, systemCaller(row.workspaceId), row);
    } catch (error) {
      // Deleted meanwhile, for example. The other connections still get their check.
      ctx.log.warn({ err: error, integration: row.id }, "could not record an integration check");
    }
  }
}

/** GitHub, email and AI connections. */
export function registerIntegrations(app: FastifyInstance, ctx: AppContext): void {
  endpoint(
    app,
    ctx,
    "integrations.save",
    async ({ caller, params: { kind }, body }) => {
      const { webhookSecret, input } = takeWebhookSecret(kind, body.config);
      const config = parseIntegrationConfig(ctx, kind, input);
      const existing = await findRow(ctx.db, caller.workspaceId, kind);
      const target = credentialTarget(kind, config);
      if (body.secret === undefined && existing?.secretCipher && credentialTarget(kind, existing.config) !== target)
        throw badRequest(
          "Enter the credential again. HELIX does not send a stored credential to a different address.",
          { secret: "Needed because the address changed" },
        );
      const typed = kind === "email" ? body.secret : body.secret?.trim();
      const secret = typed === undefined ? (existing ? storedSecret(ctx, existing) : null) : typed || null;

      // Outside the write: a slow service must not hold a transaction open. The pair that was checked is the pair
      // that is saved, so a change made meanwhile by someone else cannot mix two people's settings.
      const { account, permissions } = await checkIntegration(ctx, kind, config, secret);

      const row = await write(ctx, caller, async (w) => {
        const [current] = await w.tx.select().from(t).where(matching(w.workspaceId, kind)).for("update");
        const id = current?.id ?? createId("integration");
        const hookSecret =
          webhookSecret ?? (kind === "github" && !current?.webhookSecretCipher ? createSecret("hlx_ghk") : null);
        const now = new Date();
        const values = {
          name: body.name?.trim() || chosenName(kind, current?.name) || defaultName(kind, account),
          status: "connected" as const,
          config,
          secretCipher: secret ? ctx.vault.seal(secret, secretContext(id)) : null,
          ...(hookSecret ? { webhookSecretCipher: ctx.vault.seal(hookSecret, webhookSecretContext(id)) } : {}),
          permissions,
          configuredBy: caller.userId,
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        };
        const [saved] = current
          ? await w.tx.update(t).set(values).where(eq(t.id, id)).returning()
          : await w.tx
              .insert(t)
              .values({ id, workspaceId: w.workspaceId, kind, ...values })
              .onConflictDoNothing()
              .returning();
        if (!saved) throw conflict("Someone else connected this at the same moment. Reload and check their settings.");
        // With another secret, nothing GitHub sends counts until it knows the new one, so HELIX asks again.
        if (hookSecret)
          await w.tx
            .update(schema.repositories)
            .set({ lastEventAt: null })
            .where(eq(schema.repositories.workspaceId, w.workspaceId));
        w.upsert("integrations", toIntegration(saved));
        await w.audit(
          current ? "integration.updated" : "integration.connected",
          { type: "integration", id },
          {
            kind,
            target,
            credentialChanged: body.secret !== undefined,
            webhookSecretChanged: webhookSecret !== null,
          },
        );
        return { saved, madeUp: webhookSecret ? null : hookSecret };
      });
      return { ...toIntegration(row.saved), webhookSecret: row.madeUp };
    },
    { rateLimit: { max: 30, timeWindow: "1 minute" } },
  );

  endpoint(
    app,
    ctx,
    "integrations.check",
    async ({ caller, params: { kind } }) => {
      const row = found(await findRow(ctx.db, caller.workspaceId, kind), "Integration");
      return toIntegration(await recheck(ctx, caller, row));
    },
    { rateLimit: { max: 30, timeWindow: "1 minute" } },
  );

  endpoint(app, ctx, "integrations.delete", async ({ caller, params: { kind } }) => {
    await write(ctx, caller, async (w) => {
      const [removed] = await w.tx.delete(t).where(matching(w.workspaceId, kind)).returning({ id: t.id });
      const { id } = found(removed, "Integration");
      w.remove("integrations", id);
      await w.audit("integration.disconnected", { type: "integration", id }, { kind });
    });
    return { ok: true };
  });

  endpoint(app, ctx, "integrations.githubRepos", async ({ caller }) => {
    const github = await loadIntegration(ctx, caller.workspaceId, "github");
    if (!github?.secret) throw conflict("GitHub is not connected. Connect it under Integrations.");
    return listGitHubRepositories(ctx, String(github.config.apiUrl), github.secret);
  });

  // Hourly and by age, so restarts and several instances neither skip checks nor repeat them.
  ctx.jobs.every("integrations.check", HOUR, () => checkDueIntegrations(ctx));
}
