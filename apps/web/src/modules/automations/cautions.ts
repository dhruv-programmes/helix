import type { Agent, Automation, Repository, Runner } from "@helix/contracts";
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL } from "@helix/contracts";
import { money, plural } from "@/lib/format.ts";
import type { DraftAction } from "./draft.ts";
import type { Definition } from "./sentence.ts";
import { fieldOf, NEEDS_ISSUE, TRIGGERS, type Trigger } from "./vocabulary.ts";

/* Mirrors MAX_AUTOMATION_DEPTH in apps/api/src/kernel/context.ts. */
export const CHAIN_LIMIT = 3;

/** Something true about a rule that its author may not expect, shown at the line it is about. */
export interface Caution {
  /** The line, or "rule" for all of it. */
  line: string;
  tone: "warn" | "note";
  text: string;
  /** Offered as a button when one change settles it. */
  fix?: "create_issue";
}
export interface Surroundings {
  /** Null for a rule that is not saved yet. */
  ruleId: string | null;
  rules: readonly Automation[];
  agents: readonly Agent[];
  runners: readonly Runner[];
  repositories: readonly Repository[];
  projects: readonly { id: string; name: string; archivedAt: string | null }[];
}
type Keyed = Omit<Definition, "conditions" | "actions"> & {
  conditions: readonly (Definition["conditions"][number] & { key: string })[];
  actions: readonly DraftAction[];
};

/** Which trigger an action sets off in turn. Agents report back later, as themselves. */
const SETS_OFF: Partial<Record<DraftAction["type"], Trigger>> = {
  set_status: "issue.status_changed",
  set_priority: "issue.priority_changed",
  create_issue: "issue.created",
};
const overlaps = (a: string | null, b: string | null) => a === null || b === null || a === b;
const list = (names: readonly string[], most = 3) =>
  names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", ");
const NO_ISSUE: Partial<Record<Trigger, string>> = {
  "feedback.created": "New feedback does not belong to an issue yet",
  "error_group.created": "A new error does not belong to an issue yet",
  "error_group.spiked": "Many errors do not belong to an issue",
};

export function cautionsOf(rule: Keyed, around: Surroundings): Caution[] {
  const cautions: Caution[] = [];
  const say = (line: string, tone: Caution["tone"], text: string, fix?: Caution["fix"]) =>
    cautions.push({ line, tone, text, ...(fix ? { fix } : {}) });
  const others = around.rules.filter(
    (other) => other.enabled && other.id !== around.ruleId && overlaps(other.projectId, rule.projectId),
  );

  for (const condition of rule.conditions) {
    const field = fieldOf(rule.trigger, condition.field);
    if (!field.known && !(condition.op === "exists" && condition.value === false))
      say(
        condition.key,
        "warn",
        `HELIX does not know ${field.phrase} when ${TRIGGERS[rule.trigger].when}, so this rule would never run. Remove the condition.`,
      );
  }

  const creates = rule.actions.some((action) => action.type === "create_issue");
  let saidNoIssue = false;
  for (const action of rule.actions) {
    if (!creates && !saidNoIssue && NEEDS_ISSUE.includes(action.type)) {
      const why = NO_ISSUE[rule.trigger];
      if (why) {
        say(
          action.key,
          "warn",
          `${why}, and without one this is skipped. Create the issue in the same rule: that always happens first.`,
          "create_issue",
        );
        saidNoIssue = true;
      } else if (rule.trigger === "pull_request.merged") {
        say(action.key, "note", "Skipped for pull requests that do not belong to an issue.");
        saidNoIssue = true;
      }
    }
    if (action.type === "set_status" && action.status === "closed")
      say(action.key, "note", "An issue a rule closes gets the reason “won't fix”.");
    if (action.type === "dispatch_agent") agentCautions(rule, action, around, say);
    chainCautions(rule, action, others, say);
  }
  return cautions;
}

function chainCautions(
  rule: Keyed,
  action: DraftAction,
  others: readonly Automation[],
  say: (line: string, tone: Caution["tone"], text: string) => void,
): void {
  const next = SETS_OFF[action.type];
  if (!next) return;
  // Two rules that start from the same change and set different values take turns forever.
  const rival =
    next === rule.trigger
      ? others.find(
          (other) =>
            other.trigger === rule.trigger &&
            other.actions.some(
              (theirs) =>
                (theirs.type === "set_status" && action.type === "set_status" && theirs.status !== action.status) ||
                (theirs.type === "set_priority" &&
                  action.type === "set_priority" &&
                  theirs.priority !== action.priority),
            ),
        )
      : undefined;
  if (rival) {
    const theirs = rival.actions.find((item) => item.type === action.type);
    const target =
      theirs?.type === "set_status"
        ? ISSUE_STATUS_LABEL[theirs.status]
        : theirs?.type === "set_priority"
          ? PRIORITY_LABEL[theirs.priority]
          : "something else";
    say(
      action.key,
      "warn",
      `“${rival.name}” sets it to ${target} on the same change, so the two undo each other. HELIX stops after ${CHAIN_LIMIT} rules in a row and says so in the history. Give one of them a condition that keeps them apart.`,
    );
    return;
  }
  const follows = others.filter((other) => other.trigger === next).map((other) => `“${other.name}”`);
  const itself = next === rule.trigger;
  if (follows.length === 0 && !itself) return;
  const sets = itself
    ? `This starts the rule again${follows.length > 0 ? `, and ${list(follows)} too` : ""}`
    : `This also starts ${list(follows)}`;
  say(
    action.key,
    "note",
    `${sets}. HELIX stops after ${CHAIN_LIMIT} rules in a row, and skips a change that is already made.`,
  );
}

function agentCautions(
  rule: Keyed,
  action: Extract<DraftAction, { type: "dispatch_agent" }>,
  { agents, runners, repositories, projects }: Surroundings,
  say: (line: string, tone: Caution["tone"], text: string) => void,
): void {
  const agent = agents.find((row) => row.id === action.agentId);
  const name = agent?.name ?? "the agent";
  const limits = agent
    ? agent.limits.maxCostUsd === null
      ? ` One run may take ${plural(agent.limits.maxMinutes, "minute")} and has no spending limit.`
      : ` One run stops at ${money(agent.limits.maxCostUsd)} or ${plural(agent.limits.maxMinutes, "minute")}.`
    : "";
  const every =
    rule.conditions.length === 0
      ? `There is no condition, so every time ${TRIGGERS[rule.trigger].when}, a run starts and spends money.`
      : "Every match starts a run, and runs spend money.";
  say(
    action.key,
    rule.conditions.length === 0 || agent?.limits.maxCostUsd === null ? "warn" : "note",
    `${every}${limits}`,
  );
  say(
    action.key,
    "note",
    `This rule starts at most ${CHAIN_LIMIT} runs per issue, and none while an agent is working on it.${
      rule.trigger === "execution.failed" ? " That also ends a rule that keeps retrying a run that keeps failing." : ""
    } It uses ${name}'s usual permissions, and never approves or merges.`,
  );
  if (agent && !agent.enabled)
    say(action.key, "warn", `${agent.name} is turned off, so this is skipped until someone turns it on.`);
  const fitting = runners.filter((runner) => runner.environment === action.environment);
  if (!fitting.some((runner) => runner.online))
    say(
      action.key,
      "warn",
      fitting.length === 0
        ? `There is no ${action.environment} runner. Runs wait until you add one.`
        : `No ${action.environment} runner is online. Runs wait until one is.`,
    );
  const unfit = projects
    .filter((project) => !project.archivedAt && overlaps(rule.projectId, project.id))
    .filter((project) => repositories.filter((repository) => repository.projectId === project.id).length !== 1)
    .map((project) => project.name);
  if (unfit.length > 0)
    say(
      action.key,
      "warn",
      `Skipped in ${list(unfit)}: a rule can only start an agent in a project with exactly one repository.`,
    );
}
