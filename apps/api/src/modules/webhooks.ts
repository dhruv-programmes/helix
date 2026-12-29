import { createId, WEBHOOK_EVENTS } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateToken } from "../kernel/auth.ts";
import { type AppContext, type Caller, requireCapability, systemCaller } from "../kernel/context.ts";
import { createSecret, hmacSha256 } from "../kernel/crypto.ts";
import { found, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import type { Job } from "../kernel/jobs.ts";
import { iso, toWebhook, toWebhookDelivery } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { derivedId, type RecordedEvent } from "../services/automation-engine.ts";
import { adminIds } from "../services/integration-checks.ts";
import { outbound, parseOutboundUrl } from "../services/outbound.ts";
import { recordDeployment } from "../services/pull-requests.ts";

type HookRow = typeof schema.webhooks.$inferSelect;
type DeliveryRow = typeof schema.webhookDeliveries.$inferSelect;

export const WEBHOOK_JOB = "webhook.deliver";
const DAY = 24 * 3600_000;
const TIMEOUT_MS = 10_000;
/** Waits between attempts: 10 s, 1 min, 5 min, 30 min, 2 h. Long enough to outlast a deployment or a short outage. */
const RETRY_AFTER_MS = [10_000, 60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1;
const DISABLE_AFTER = 50;
const KEEP_DELIVERIES_MS = 30 * DAY;

const hooks = schema.webhooks;
const deliveries = schema.webhookDeliveries;
const secretContext = (webhookId: string) => `webhook:${webhookId}`;
/** Paths of webhook addresses often contain a credential, so only the host goes into the audit log. */
const hostOf = (url: string) => new URL(url).host;

/**
 * What a receiver gets. This shape is public: add fields, never change or remove one.
 * `id` identifies the event and stays the same across retries and hooks. `data` is the event's own payload,
 * such as { issue } or { feedback, customer }.
 */
export interface WebhookPayload extends Record<string, unknown> {
  id: string;
  event: string;
  createdAt: string;
  workspaceId: string;
  actor: RecordedEvent["actor"];
  data: Record<string, unknown>;
}

/** Queues one delivery per subscribed hook. A retried event finds the deliveries it already made. */
export async function queueDeliveries(ctx: AppContext, event: RecordedEvent): Promise<void> {
  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event.name)) return;
  const enabled = await ctx.db
    .select()
    .from(hooks)
    .where(and(eq(hooks.workspaceId, event.workspaceId), eq(hooks.enabled, true)));
  const subscribed = enabled.filter((hook) => hook.events.includes(event.name));
  if (subscribed.length === 0) return;
  const [cause] = await ctx.db
    .select({ createdAt: schema.jobs.createdAt })
    .from(schema.jobs)
    .where(eq(schema.jobs.id, event.id));
  const payload: WebhookPayload = {
    id: event.id,
    event: event.name,
    createdAt: iso(cause?.createdAt ?? new Date()),
    workspaceId: event.workspaceId,
    actor: event.actor,
    data: event.payload,
  };
  await write(ctx, systemCaller(event.workspaceId), async (w) => {
    const created = await w.tx
      .insert(deliveries)
      .values(
        subscribed.map((hook) => ({
          id: derivedId("delivery", event.id, hook.id),
          workspaceId: w.workspaceId,
          webhookId: hook.id,
          event: event.name,
          payload,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: deliveries.id });
    for (const { id } of created) await w.enqueue(WEBHOOK_JOB, { deliveryId: id, attempt: 1 });
  });
}

function signingSecret(ctx: AppContext, hook: HookRow): string {
  try {
    return ctx.vault.open(hook.secretCipher, secretContext(hook.id));
  } catch {
    throw new Error(
      "The signing secret cannot be read, because this server's secret key changed. Delete this webhook and add it again.",
    );
  }
}

/** Sends once. The signature covers the time, so a captured request cannot be replayed later as a new one. */
async function send(ctx: AppContext, hook: HookRow, delivery: DeliveryRow) {
  const body = JSON.stringify(delivery.payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  try {
    const secret = signingSecret(ctx, hook);
    const { status } = await outbound(ctx, hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-helix-event": delivery.event,
        "x-helix-delivery": delivery.id,
        "x-helix-timestamp": timestamp,
        "x-helix-signature": `sha256=${hmacSha256(secret, `${timestamp}.${body}`)}`,
      },
      body,
      timeoutMs: TIMEOUT_MS,
      maxBytes: 1024 * 1024,
    });
    const ok = status >= 200 && status < 300;
    return { ok, status, error: ok ? null : `The receiver answered with status ${status}` };
  } catch (error) {
    const { name, code } = error as { name?: string; code?: string };
    const timedOut = name === "TimeoutError" || code === "ABORT_ERR";
    const message = timedOut
      ? `No answer within ${TIMEOUT_MS / 1000} seconds`
      : error instanceof Error
        ? error.message
        : String(error);
    return { ok: false, status: null, error: message.slice(0, 500) };
  }
}

/** Stores the outcome of one attempt. Returns null when another worker already recorded this attempt. */
async function recordAttempt(
  w: Write,
  delivery: DeliveryRow,
  result: Awaited<ReturnType<typeof send>>,
  final: boolean,
): Promise<DeliveryRow | null> {
  const now = new Date();
  const [updated] = await w.tx
    .update(deliveries)
    .set({
      attempts: delivery.attempts + 1,
      status: result.ok ? "delivered" : final ? "failed" : "pending",
      responseStatus: result.status,
      error: result.error,
      deliveredAt: result.ok ? now : null,
    })
    .where(and(eq(deliveries.id, delivery.id), eq(deliveries.attempts, delivery.attempts)))
    .returning();
  if (!updated) return null;
  await w.tx
    .update(hooks)
    .set({ lastDeliveryAt: now, lastStatus: result.status, ...(result.ok ? { failureCount: 0 } : {}) })
    .where(eq(hooks.id, delivery.webhookId));
  return updated;
}

/** Counts a delivery that was given up on, and turns the hook off when nothing has got through for a long time. */
async function countFailure(w: Write, webhookId: string): Promise<void> {
  const [hook] = await w.tx
    .update(hooks)
    .set({ failureCount: sql`${hooks.failureCount} + 1` })
    .where(eq(hooks.id, webhookId))
    .returning();
  if (!hook?.enabled || hook.failureCount < DISABLE_AFTER) return;
  await w.tx.update(hooks).set({ enabled: false }).where(eq(hooks.id, webhookId));
  const host = hostOf(hook.url);
  await w.audit("webhook.disabled", { type: "webhook", id: webhookId }, { host, failures: hook.failureCount });
  await w.notify(await adminIds(w), {
    kind: "system",
    title: `The webhook to ${host} was turned off`,
    body: `${hook.failureCount} deliveries in a row failed. Fix the receiver, then turn the webhook on again under Integrations.`,
    subject: { type: "integration", id: webhookId },
  });
}

async function deliver(ctx: AppContext, job: Job): Promise<void> {
  const { deliveryId, attempt } = job.payload as { deliveryId: string; attempt: number };
  const [row] = await ctx.db
    .select({ delivery: deliveries, hook: hooks })
    .from(deliveries)
    .innerJoin(hooks, eq(hooks.id, deliveries.webhookId))
    .where(eq(deliveries.id, deliveryId));
  // The hook was deleted, or this attempt was recorded before the worker could finish its job.
  if (row?.delivery.status !== "pending" || row.delivery.attempts !== attempt - 1) return;
  const { delivery, hook } = row;
  if (!hook.enabled) {
    await ctx.db
      .update(deliveries)
      .set({ status: "failed", error: "The webhook was turned off" })
      .where(eq(deliveries.id, deliveryId));
    return;
  }
  const result = await send(ctx, hook, delivery);
  const final = attempt >= MAX_ATTEMPTS;
  await write(ctx, systemCaller(hook.workspaceId), async (w) => {
    if (!(await recordAttempt(w, delivery, result, final)) || result.ok) return;
    if (final) await countFailure(w, hook.id);
    else
      await w.enqueue(
        WEBHOOK_JOB,
        { deliveryId, attempt: attempt + 1 },
        { runAt: new Date(Date.now() + (RETRY_AFTER_MS[attempt - 1] ?? 0)) },
      );
  });
}

/** Receivers' addresses and errors stay with a delivery for a while, then go: payloads contain customer text. */
export async function pruneDeliveries(ctx: AppContext, now = Date.now()): Promise<void> {
  await ctx.db.delete(deliveries).where(lt(deliveries.createdAt, new Date(now - KEEP_DELIVERIES_MS)));
}

const deployBody = z.object({
  sha: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Send the full commit hash"),
  environment: z.string().trim().min(1).max(60),
  status: z.enum(["success", "failure"]),
  /** Whether the people who use the application get this version. Without it, the environment's name decides. */
  production: z.boolean().optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(1000)
    .optional(),
});

/** Outgoing webhooks, and the inbound deployment hook at POST /hooks/deploy. */
export function registerWebhooks(app: FastifyInstance, ctx: AppContext): void {
  const owned = (caller: Caller, id: string) => and(eq(hooks.workspaceId, caller.workspaceId), eq(hooks.id, id));
  const findHook = async (caller: Caller, id: string) =>
    found((await ctx.db.select().from(hooks).where(owned(caller, id)))[0], "Webhook");

  endpoint(app, ctx, "webhooks.list", async ({ caller }) => {
    const rows = await ctx.db
      .select()
      .from(hooks)
      .where(eq(hooks.workspaceId, caller.workspaceId))
      .orderBy(hooks.createdAt);
    return rows.map(toWebhook);
  });

  endpoint(app, ctx, "webhooks.create", async ({ caller, body }) => {
    const url = parseOutboundUrl(ctx, body.url).href;
    const id = createId("webhook");
    const secret = createSecret("hlx_whk");
    const events = [...new Set(body.events)];
    const row = await write(ctx, caller, async (w) => {
      const [created] = await w.tx
        .insert(hooks)
        .values({
          id,
          workspaceId: w.workspaceId,
          url,
          events,
          secretCipher: ctx.vault.seal(secret, secretContext(id)),
        })
        .returning();
      await w.audit("webhook.created", { type: "webhook", id }, { host: hostOf(url), events });
      return found(created, "Webhook");
    });
    return { webhook: toWebhook(row), secret };
  });

  endpoint(app, ctx, "webhooks.update", async ({ caller, params, body }) => {
    const { url: address, events, enabled } = body;
    const url = address === undefined ? undefined : parseOutboundUrl(ctx, address).href;
    const patch = {
      ...(url === undefined ? {} : { url }),
      ...(events === undefined ? {} : { events: [...new Set(events)] }),
      // Turning a hook on again gives it a fresh start, or its next failure would turn it off.
      ...(enabled === undefined ? {} : { enabled, ...(enabled ? { failureCount: 0 } : {}) }),
    };
    if (Object.keys(patch).length === 0) return toWebhook(await findHook(caller, params.id));
    const row = await write(ctx, caller, async (w) => {
      const [updated] = await w.tx.update(hooks).set(patch).where(owned(caller, params.id)).returning();
      const hook = found(updated, "Webhook");
      await w.audit(
        "webhook.updated",
        { type: "webhook", id: hook.id },
        { host: hostOf(hook.url), changed: Object.keys(body), enabled: hook.enabled },
      );
      return hook;
    });
    return toWebhook(row);
  });

  endpoint(app, ctx, "webhooks.delete", async ({ caller, params }) => {
    await write(ctx, caller, async (w) => {
      const [removed] = await w.tx.delete(hooks).where(owned(caller, params.id)).returning();
      const hook = found(removed, "Webhook");
      await w.audit("webhook.deleted", { type: "webhook", id: hook.id }, { host: hostOf(hook.url) });
    });
    return { ok: true };
  });

  endpoint(app, ctx, "webhooks.deliveries", async ({ caller, params }) => {
    const hook = await findHook(caller, params.id);
    const rows = await ctx.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.webhookId, hook.id))
      .orderBy(desc(deliveries.createdAt), desc(deliveries.id))
      .limit(100);
    return rows.map(toWebhookDelivery);
  });

  endpoint(
    app,
    ctx,
    "webhooks.test",
    async ({ caller, params }) => {
      const hook = await findHook(caller, params.id);
      const id = createId("delivery");
      const payload: WebhookPayload = {
        id,
        event: "test",
        createdAt: iso(new Date()),
        workspaceId: caller.workspaceId,
        actor: caller.actor,
        data: { message: "This is a test from HELIX. Nothing happened in your workspace." },
      };
      const [delivery] = await ctx.db
        .insert(deliveries)
        .values({ id, workspaceId: caller.workspaceId, webhookId: hook.id, event: "test", payload })
        .returning();
      const pending = found(delivery, "Delivery");
      const result = await send(ctx, hook, pending);
      // One try, so the person sees at once what is wrong. A failed test does not count towards turning the hook off.
      return toWebhookDelivery(
        found(await write(ctx, caller, (w) => recordAttempt(w, pending, result, true)), "Delivery"),
      );
    },
    { rateLimit: { max: 20, timeWindow: "1 minute" } },
  );

  app.post(
    "/hooks/deploy",
    {
      schema: {
        operationId: "hooks.deploy",
        summary: "Report a deployment, from a CI pipeline. Needs an API token with the executions.review scope",
        tags: ["hooks"],
        security: [{ token: [] }],
        body: deployBody,
      },
      onRequest: async (request) => {
        const auth = await authenticateToken(ctx, request, ["api"]);
        if (!auth) throw unauthorized("Send an API token as Authorization: Bearer <token>");
        requireCapability(auth.caller, "executions.review");
        request.caller = auth.caller;
      },
    },
    async (request) => {
      const caller = request.caller as Caller;
      const { url, production, ...body } = request.body as z.output<typeof deployBody>;
      const deployment = { ...body, url: url ?? null, isProduction: production ?? null };
      const matches = await write(ctx, caller, (w) =>
        recordDeployment(w, deployment, { source: "webhook", actor: caller.actor }),
      );
      return { ok: true as const, executions: matches.map(({ id, number }) => ({ id, number })) };
    },
  );

  ctx.jobs.register(WEBHOOK_JOB, (job) => deliver(ctx, job));
  ctx.jobs.every("webhooks.prune", DAY, () => pruneDeliveries(ctx));
}
