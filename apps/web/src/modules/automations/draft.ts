import type { Automation, AutomationAction, AutomationCondition, BodyOf } from "@helix/contracts";
import { randomId } from "@/lib/random-id.ts";
import {
  type ActionType,
  CONVERTIBLE,
  type Field,
  fieldOf,
  type Operator,
  operatorsFor,
  type RefType,
  type Trigger,
} from "./vocabulary.ts";

/*
 * A rule while someone edits it. It is the same shape as a saved rule, except that parts may still be empty ("" for
 * something not chosen yet) and that every line has a key, so a line keeps its place on screen while others come and go.
 */
export type DraftCondition = AutomationCondition & { key: string };
export type DraftAction = AutomationAction & { key: string };
export interface Draft {
  name: string;
  projectId: string | null;
  trigger: Trigger;
  conditions: DraftCondition[];
  actions: DraftAction[];
}
type RuleBody = BodyOf<"automations.create">;

const newKey = () => `n${randomId().slice(0, 8)}`;

export const EMPTY_DRAFT: Draft = {
  name: "",
  projectId: null,
  trigger: "issue.created",
  conditions: [],
  actions: [],
};
/** The keys follow from the position, so opening the same rule twice gives the same draft. */
export function draftOf(rule: Pick<Automation, "name" | "projectId" | "trigger" | "conditions" | "actions">): Draft {
  return {
    name: rule.name,
    projectId: rule.projectId,
    trigger: rule.trigger,
    conditions: rule.conditions.map((condition, i) => ({ ...condition, key: `c${i}` })),
    actions: rule.actions.map((action, i) => ({ ...action, key: `a${i}` })),
  };
}
const withoutKey = <T extends { key: string }>({ key: _key, ...rest }: T): Omit<T, "key"> => rest;
/** What the server stores. Text is trimmed and numbers typed as text become numbers. */
export function definitionOf(draft: Draft): Pick<RuleBody, "projectId" | "trigger" | "conditions" | "actions"> {
  return {
    projectId: draft.projectId,
    trigger: draft.trigger,
    conditions: draft.conditions.map((condition) => {
      const { op, value, field } = condition;
      const isNumber = fieldOf(draft.trigger, field).value.kind === "number" || op === "gt" || op === "lt";
      return {
        field,
        op,
        value: typeof value !== "string" ? value : isNumber && value.trim() ? Number(value) : value.trim(),
      };
    }),
    actions: draft.actions.map((action) => {
      const plain = withoutKey(action) as AutomationAction;
      if (plain.type === "add_comment") return { ...plain, body: plain.body.trim() };
      if (plain.type === "notify") return { ...plain, message: plain.message.trim() };
      return plain;
    }),
  };
}
/** Two rules that do the same are equal, whatever order their properties were stored in. */
export const sameDefinition = (a: Draft, b: Draft) => canonical(definitionOf(a)) === canonical(definitionOf(b));
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

/* ── Changing it ── */

const emptyValue = (field: Field, operator: Operator): AutomationCondition["value"] =>
  operator.op === "exists"
    ? (operator.value ?? true)
    : operator.op === "in"
      ? []
      : field.value.kind === "number"
        ? null
        : "";

export function newCondition(trigger: Trigger, path: string): DraftCondition {
  const field = fieldOf(trigger, path);
  const [operator] = operatorsFor(field) as [Operator];
  return { key: newKey(), field: path, op: operator.op, value: emptyValue(field, operator) };
}
/** Another operator on the same field keeps the value when it still fits: "is Urgent" becomes "is any of Urgent". */
export function withOperator(trigger: Trigger, condition: DraftCondition, operator: Operator): DraftCondition {
  const field = fieldOf(trigger, condition.field);
  const before =
    condition.op === "exists" ? [] : [condition.value].flat().filter((item) => item !== null && item !== "");
  const next =
    operator.op === "exists"
      ? (operator.value ?? true)
      : operator.op === "in"
        ? before.map(String)
        : ((before[0] as string | undefined) ?? emptyValue(field, operator));
  return { ...condition, op: operator.op, value: next };
}
export function newAction(type: ActionType, me: string): DraftAction {
  const key = newKey();
  switch (type) {
    case "set_status":
      return { key, type, status: "in_progress" };
    case "set_priority":
      return { key, type, priority: "high" };
    case "assign":
      return { key, type, userId: "" };
    case "add_label":
      return { key, type, labelId: "" };
    case "add_comment":
      return { key, type, body: "" };
    case "create_issue":
      return { key, type, projectId: null };
    case "dispatch_agent":
      return { key, type, agentId: "", environment: "local" };
    case "notify":
      return { key, type, userIds: me ? [me] : [], message: "" };
  }
}

/* ── What is still wrong with it ── */

export type Exists = (type: RefType, id: string) => boolean;
/** Line key to what has to change there. The same checks as the server's, so a rule that passes here can be saved. */
export function problemsOf(draft: Draft, exists: Exists): Record<string, string> {
  const problems: Record<string, string> = {};
  if (draft.projectId && !exists("project", draft.projectId))
    problems.trigger = "This project was deleted. Choose another, or any project.";
  if (draft.actions.length === 0) problems.actions = "Add at least one action. A rule has to do something.";
  for (const { key, field: path, op, value } of draft.conditions) {
    const field = fieldOf(draft.trigger, path);
    if (op === "exists") continue;
    const values = [value].flat();
    if (values.length === 0 || values.some((item) => item === null || (typeof item === "string" && !item.trim())))
      problems[key] =
        field.value.kind === "number" || op === "gt" || op === "lt"
          ? "Enter a number."
          : field.value.kind === "text"
            ? "Enter the text to compare with."
            : "Choose a value.";
    else if ((op === "gt" || op === "lt" || field.value.kind === "number") && !Number.isFinite(Number(value)))
      problems[key] = "Enter a number.";
    else if (field.value.kind === "ref") {
      const { type } = field.value;
      if (values.some((id) => !exists(type, String(id))))
        problems[key] = "Something chosen here was deleted. Choose again, or remove the condition.";
    }
  }
  for (const action of draft.actions) {
    const problem = actionProblem(action, draft.trigger, exists);
    if (problem) problems[action.key] = problem;
  }
  return problems;
}
function actionProblem(action: DraftAction, trigger: Trigger, exists: Exists): string | null {
  switch (action.type) {
    case "create_issue":
      if (!CONVERTIBLE.includes(trigger))
        return "Only feedback and errors can become an issue. Remove this, or start the rule from one of those.";
      return action.projectId && !exists("project", action.projectId)
        ? "This project was deleted. Choose another."
        : null;
    case "assign":
      if (action.userId === null) return null;
      if (!action.userId) return "Choose who gets it.";
      return exists("user", action.userId) ? null : "This person is not an active member. Choose someone else.";
    case "add_label":
      if (!action.labelId) return "Choose a label.";
      return exists("label", action.labelId) ? null : "This label was deleted. Choose another.";
    case "add_comment":
      return action.body.trim() ? null : "Write the comment.";
    case "dispatch_agent":
      if (!action.agentId) return "Choose an agent.";
      return exists("agent", action.agentId) ? null : "This agent was deleted. Choose another.";
    case "notify":
      if (action.userIds.length === 0) return "Choose who to notify.";
      return action.userIds.every((id) => exists("user", id))
        ? null
        : "Someone chosen here is not an active member any more. Remove them.";
    default:
      return null;
  }
}
/** The server names a field as "conditions.0.value" or "actions.1.userId". */
export function lineOfField(draft: Draft, field: string): string {
  const [list, index] = field.split(".");
  const line = list === "conditions" || list === "actions" ? draft[list][Number(index)] : undefined;
  return line?.key ?? (list === "projectId" || list === "trigger" ? "trigger" : "form");
}
