import {
  type Automation,
  type AutomationAction,
  type AutomationCondition,
  type BodyOf,
  type Capability,
  createId,
} from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { type AppContext, requireCapability } from "../kernel/context.ts";
import { badRequest, found } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { toAutomation, toAutomationRun } from "../kernel/serialize.ts";
import { DOMAIN_EVENT_JOB, type Write, write } from "../kernel/write.ts";
import { readEvent, runAutomations } from "../services/automation-engine.ts";
import { queueDeliveries } from "./webhooks.ts";

const rules = schema.automations;
const DAY = 24 * 3600_000;
const KEEP_RUNS_MS = 90 * DAY;
type Definition = Pick<Automation, "projectId" | "trigger" | "conditions" | "actions">;

/** Triggers whose subject can be turned into an issue. */
const CONVERTIBLE: readonly Automation["trigger"][] = ["feedback.created", "error_group.created", "error_group.spiked"];

function checkCondition({ op, value }: AutomationCondition, i: number): void {
  const problem =
    op === "in" && !(Array.isArray(value) && value.length > 0)
      ? "Choose at least one value"
      : (op === "gt" || op === "lt") && (value === null || value === "" || !Number.isFinite(Number(value)))
        ? "Enter a number"
        : op === "exists" && typeof value !== "boolean"
          ? "Choose yes or no"
          : op !== "in" && Array.isArray(value)
            ? "Choose one value"
            : null;
  if (problem) throw badRequest(`Condition ${i + 1}: ${problem.toLowerCase()}`, { [`conditions.${i}.value`]: problem });
}

/** What an action does must be something its author may do, or a rule would be a way around a role or a token's scopes. */
const NEEDS: Record<AutomationAction["type"], Capability | null> = {
  set_status: "issues.write",
  set_priority: "issues.write",
  assign: "issues.write",
  add_label: "issues.write",
  add_comment: "issues.write",
  create_issue: "issues.write",
  dispatch_agent: "executions.dispatch",
  notify: null,
};

/** Everything a rule refers to must exist in this workspace now. If it goes away later, the run says so. */
async function checkDefinition(w: Write, { projectId, trigger, conditions, actions }: Definition): Promise<void> {
  conditions.forEach(checkCondition);
  const known = async (
    table: typeof schema.projects | typeof schema.labels | typeof schema.agents,
    id: string,
    field: string,
    what: string,
  ) => {
    const [row] = await w.tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.workspaceId, w.workspaceId), eq(table.id, id)));
    if (!row) throw badRequest(`${what} in this rule does not exist`, { [field]: "Not found" });
  };
  const members = async (ids: string[], field: string) => {
    const wanted = [...new Set(ids)];
    const active = wanted.length
      ? await w.tx
          .select({ id: schema.memberships.userId })
          .from(schema.memberships)
          .where(
            and(
              eq(schema.memberships.workspaceId, w.workspaceId),
              eq(schema.memberships.active, true),
              inArray(schema.memberships.userId, wanted),
            ),
          )
      : [];
    if (active.length !== wanted.length)
      throw badRequest("This rule names someone who is not an active member of this workspace", {
        [field]: "Not an active member",
      });
  };
  if (projectId) await known(schema.projects, projectId, "projectId", "The project");
  for (const [i, action] of actions.entries()) {
    const needs = NEEDS[action.type];
    if (needs) requireCapability(w.caller, needs);
    const field = (name: string) => `actions.${i}.${name}`;
    if (action.type === "assign" && action.userId) await members([action.userId], field("userId"));
    else if (action.type === "notify") {
      if (action.userIds.length === 0)
        throw badRequest("Choose who to notify", { [field("userIds")]: "Nobody chosen" });
      await members(action.userIds, field("userIds"));
    } else if (action.type === "add_label") await known(schema.labels, action.labelId, field("labelId"), "The label");
    else if (action.type === "dispatch_agent")
      await known(schema.agents, action.agentId, field("agentId"), "The agent");
    else if (action.type === "create_issue") {
      if (!CONVERTIBLE.includes(trigger))
        throw badRequest("An issue can only be created from feedback or an error. Choose another trigger or action.", {
          [field("type")]: "Does not fit this trigger",
        });
      if (action.projectId) await known(schema.projects, action.projectId, field("projectId"), "The project");
    }
  }
}

/** The person who answers for the rule: whoever saved it, or whoever created the token that did. */
async function authorId(w: Write): Promise<string | null> {
  if (w.caller.userId || !w.caller.tokenId) return w.caller.userId;
  const [token] = await w.tx
    .select({ createdBy: schema.apiTokens.createdBy })
    .from(schema.apiTokens)
    .where(eq(schema.apiTokens.id, w.caller.tokenId));
  return token?.createdBy ?? null;
}

/** Rules, their runs, and the one handler every domain event passes through. */
export function registerAutomations(app: FastifyInstance, ctx: AppContext): void {
  const owned = (workspaceId: string, id: string) => and(eq(rules.workspaceId, workspaceId), eq(rules.id, id));

  endpoint(app, ctx, "automations.create", async ({ caller, body }) =>
    write(ctx, caller, async (w) => {
      await checkDefinition(w, body);
      const id = createId("automation");
      const [created] = await w.tx
        .insert(rules)
        .values({ id, workspaceId: w.workspaceId, ...body, createdBy: await authorId(w) })
        .returning();
      const automation = toAutomation(found(created, "Rule"));
      w.upsert("automations", automation);
      await w.audit(
        "automation.created",
        { type: "automation", id },
        { name: body.name, trigger: body.trigger, actions: body.actions.map((action) => action.type) },
      );
      return automation;
    }),
  );

  endpoint(app, ctx, "automations.update", async ({ caller, params, body }) =>
    write(ctx, caller, async (w) => {
      const [locked] = await w.tx.select().from(rules).where(owned(w.workspaceId, params.id)).for("update");
      const before = found(locked, "Rule");
      const patch = Object.fromEntries(
        Object.entries(body).filter(([, value]) => value !== undefined),
      ) as BodyOf<"automations.update">;
      // Renaming a rule or turning it off must work even when something it refers to is gone.
      const keys = Object.keys(patch).filter((key) => key !== "name");
      const defines = keys.some((key) => key !== "enabled") || patch.enabled === true;
      const next = { ...before, ...patch } as Definition;
      if (defines) await checkDefinition(w, next);
      const [updated] = await w.tx
        .update(rules)
        .set({ ...patch, ...(defines ? { createdBy: await authorId(w) } : {}), updatedAt: new Date() })
        .where(eq(rules.id, before.id))
        .returning();
      const automation = toAutomation(found(updated, "Rule"));
      w.upsert("automations", automation);
      await w.audit(
        "automation.updated",
        { type: "automation", id: before.id },
        { name: automation.name, changed: Object.keys(patch), enabled: automation.enabled },
      );
      return automation;
    }),
  );

  endpoint(app, ctx, "automations.delete", async ({ caller, params }) => {
    await write(ctx, caller, async (w) => {
      const [removed] = await w.tx.delete(rules).where(owned(w.workspaceId, params.id)).returning();
      const rule = found(removed, "Rule");
      w.remove("automations", rule.id);
      await w.audit("automation.deleted", { type: "automation", id: rule.id }, { name: rule.name });
    });
    return { ok: true };
  });

  endpoint(app, ctx, "automations.runs", async ({ caller, params }) => {
    const [rule] = await ctx.db.select({ id: rules.id }).from(rules).where(owned(caller.workspaceId, params.id));
    const runs = schema.automationRuns;
    const rows = await ctx.db
      .select()
      .from(runs)
      .where(eq(runs.automationId, found(rule, "Rule").id))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(100);
    return rows.map(toAutomationRun);
  });

  // Both steps can be repeated safely, so a job that stops half way is simply run again.
  ctx.jobs.register(DOMAIN_EVENT_JOB, async (job) => {
    const event = readEvent(job);
    await queueDeliveries(ctx, event);
    await runAutomations(ctx, event, job.attempts >= job.maxAttempts);
  });
  ctx.jobs.every("automations.prune", DAY, async () => {
    await ctx.db
      .delete(schema.automationRuns)
      .where(lt(schema.automationRuns.createdAt, new Date(Date.now() - KEEP_RUNS_MS)));
  });
}
