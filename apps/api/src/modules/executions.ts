import { createId } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, gt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext, Caller } from "../kernel/context.ts";
import { createSecret, sha256 } from "../kernel/crypto.ts";
import { badRequest, conflict, forbidden, found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toAgent, toExecutionDetail, toExecutionEvent, toRunner, toVerification } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { recordEvidence } from "../services/evidence.ts";
import {
  assertPermissions,
  controlExecution,
  dispatchExecution,
  type ExecutionRow,
  lockExecution,
  previewExecution,
  recordRunActivity,
  reverifyExecution,
  reviewExecution,
  storable,
  wrongState,
} from "../services/executions.ts";
import { readOwnNotifications } from "../services/notifications.ts";
import { deliverExecution } from "../services/pull-requests.ts";
import { removeRunner } from "../services/runner-jobs.ts";
import { changedFields } from "../services/workspace-rules.ts";

type AgentRow = typeof schema.agents.$inferSelect;

function assertRunnable(agent: Pick<AgentRow, "kind" | "command" | "permissions">): void {
  if (agent.kind === "command" && !agent.command[0]?.trim())
    throw badRequest("Enter the command this agent runs", { command: "Enter a command" });
  assertPermissions(agent.permissions);
}

/** Agents, runners and executions. */
export function registerExecutions(app: FastifyInstance, ctx: AppContext): void {
  const { agents: a, runners, executions: x, executionEvents: events, verifications: v, changedFiles: c } = schema;

  async function readExecution(caller: Caller, id: string): Promise<ExecutionRow> {
    const [row] = await ctx.db
      .select()
      .from(x)
      .where(and(eq(x.workspaceId, caller.workspaceId), eq(x.id, id)));
    return found(row, "Execution");
  }

  /* An agent decides what runs on a runner's machine, so every change to one is audited. */

  endpoint(app, ctx, "agents.create", async ({ caller, body }) => {
    assertRunnable(body);
    return write(ctx, caller, async (w) => {
      const [row] = await w.tx
        .insert(a)
        .values({ id: createId("agent"), workspaceId: w.workspaceId, ...body })
        .returning();
      const agent = toAgent(found(row, "Agent"));
      w.upsert("agents", agent);
      const { id, name, ...settings } = agent;
      await w.audit("agent.created", { type: "agent", id }, { name, ...settings });
      return agent;
    });
  });

  endpoint(app, ctx, "agents.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const where = and(eq(a.workspaceId, w.workspaceId), eq(a.id, params.id));
      const [row] = await w.tx.select().from(a).where(where).for("update");
      const before = found(row, "Agent");
      const changes = changedFields(before, body);
      if (Object.keys(changes).length === 0) return toAgent(before);
      assertRunnable({ ...before, ...body });
      const [updated] = await w.tx
        .update(a)
        .set({ ...body, updatedAt: new Date() })
        .where(where)
        .returning();
      const agent = toAgent(found(updated, "Agent"));
      w.upsert("agents", agent);
      await w.audit("agent.updated", { type: "agent", id: agent.id }, { name: agent.name, changes });
      return agent;
    }),
  );

  endpoint(app, ctx, "agents.delete", async ({ caller, params: { id } }) => {
    await write(ctx, caller, async (w) => {
      const where = and(eq(a.workspaceId, w.workspaceId), eq(a.id, id));
      const [row] = await w.tx.select().from(a).where(where).for("update");
      const { name } = found(row, "Agent");
      const [used] = await w.tx
        .select({ id: x.id })
        .from(x)
        .where(and(eq(x.workspaceId, w.workspaceId), eq(x.agentId, id)))
        .limit(1);
      if (used)
        throw conflict(
          `${name} has executions, and their history has to keep saying who did the work. Turn the agent off instead.`,
        );
      await w.tx.delete(a).where(where);
      w.remove("agents", id);
      await w.audit("agent.deleted", { type: "agent", id }, { name });
    });
    return { ok: true };
  });

  endpoint(app, ctx, "runners.create", async ({ caller, body }) => {
    // A token that could make tokens would outlive its own expiry and revocation.
    if (!caller.userId) throw forbidden("Only a signed-in person can add a runner");
    const secret = createSecret("hlx_run");
    const runner = await write(ctx, caller, async (w) => {
      const tokenId = createId("token");
      await w.tx.insert(schema.apiTokens).values({
        id: tokenId,
        workspaceId: w.workspaceId,
        kind: "runner",
        name: body.name,
        tokenHash: sha256(secret),
        scopes: [],
        createdBy: caller.userId,
      });
      const [row] = await w.tx
        .insert(runners)
        .values({ id: createId("runner"), workspaceId: w.workspaceId, tokenId, ...body })
        .returning();
      const created = toRunner(found(row, "Runner"), 0);
      w.upsert("runners", created);
      await w.audit("runner.created", { type: "runner", id: created.id }, body);
      return created;
    });
    return { runner, secret };
  });

  endpoint(app, ctx, "runners.delete", async ({ caller, params }) => {
    await write(ctx, caller, (w) => removeRunner(w, params.id));
    return { ok: true };
  });

  endpoint(app, ctx, "executions.dispatch", async ({ caller, body }) =>
    write(ctx, caller, async (w) => toExecutionDetail(await dispatchExecution(w, body))),
  );

  endpoint(app, ctx, "executions.preview", async ({ caller, body }) => previewExecution(ctx, caller.workspaceId, body));

  endpoint(app, ctx, "executions.get", async ({ caller, params }) => {
    const execution = await readExecution(caller, params.id);
    const verifications = await ctx.db
      .select()
      .from(v)
      .where(and(eq(v.workspaceId, caller.workspaceId), eq(v.executionId, execution.id)))
      .orderBy(asc(v.createdAt), asc(v.id));
    return {
      execution: toExecutionDetail(execution),
      verifications: verifications.map(toVerification),
      commits: execution.commits,
    };
  });

  endpoint(app, ctx, "executions.brief", async ({ caller, params }) => {
    const { prompt } = await readExecution(caller, params.id);
    return { prompt };
  });

  endpoint(app, ctx, "executions.events", async ({ caller, params, query }) => {
    const { id } = await readExecution(caller, params.id);
    const rows = await ctx.db
      .select()
      .from(events)
      .where(and(eq(events.workspaceId, caller.workspaceId), eq(events.executionId, id), gt(events.seq, query.after)))
      .orderBy(asc(events.seq))
      .limit(query.limit + 1);
    return { events: rows.slice(0, query.limit).map(toExecutionEvent), hasMore: rows.length > query.limit };
  });

  endpoint(app, ctx, "executions.files", async ({ caller, params }) => {
    const { id } = await readExecution(caller, params.id);
    const rows = await ctx.db
      .select({ file: c.file })
      .from(c)
      .where(and(eq(c.workspaceId, caller.workspaceId), eq(c.ownerType, "execution"), eq(c.ownerId, id)))
      .orderBy(asc(c.position));
    return rows.map((row) => row.file);
  });

  endpoint(app, ctx, "executions.control", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => toExecutionDetail(await controlExecution(w, params.id, body.action))),
  );

  endpoint(app, ctx, "executions.reverify", async ({ caller, params }) =>
    write(ctx, caller, async (w) => toExecutionDetail(await reverifyExecution(w, params.id))),
  );

  endpoint(app, ctx, "executions.review", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const { execution, followUpId } = await reviewExecution(w, params.id, body);
      await readOwnNotifications(w, { type: "execution", id: params.id }, ["execution_ready", "review_requested"]);
      return { execution: toExecutionDetail(execution), followUpId };
    }),
  );

  endpoint(app, ctx, "executions.deliver", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => toExecutionDetail(await deliverExecution(w, params.id, body))),
  );

  endpoint(app, ctx, "executions.evidence", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const execution = await lockExecution(w, params.id);
      const source = evidenceSource(w);
      if (execution.state !== "completed" || execution.review !== "approved")
        throw wrongState(execution, "be reported as deployed or resolved. Approve the change first");
      const { verification } = await recordEvidence(w, execution, {
        ...body,
        source,
        actor: caller.actor,
        headSha: execution.headSha,
      });
      const { level, status, summary } = body;
      const verb = level === "deployment" ? "execution.deployed" : "execution.resolution_confirmed";
      await w.audit("execution.evidence", { type: "execution", id: execution.id }, { level, status, summary });
      await recordRunActivity(w, execution, verb, { status, summary: storable(summary.slice(0, 1000)) });
      return toVerification(verification);
    }),
  );
}

/** A person vouches in their own name. A script with a token vouches as a script, which counts for less. */
function evidenceSource({ caller }: Write): "user" | "webhook" {
  if (caller.executionId) throw forbidden("An agent cannot confirm its own work");
  return caller.userId ? "user" : "webhook";
}
