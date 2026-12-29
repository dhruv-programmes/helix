import {
  type Automation,
  type AutomationAction,
  type AutomationCondition,
  type ExecutionEnvironment,
  ISSUE_STATUS_LABEL,
  type ObjectRef,
  PRIORITY_LABEL,
} from "@helix/contracts";
import { fieldOf, operatorOf, type RefType, TRIGGERS, type Trigger } from "./vocabulary.ts";

/** The name of something a rule refers to, or null when it is gone. */
export type NameOf = (type: RefType, id: string) => string | null;

/** A stretch of the sentence. Values stand out from the words that connect them, and lead to the object they name. */
export interface Piece {
  text: string;
  value?: true;
  ref?: ObjectRef;
  /** What it named was deleted. */
  missing?: true;
}
export type Definition = Pick<Automation, "projectId" | "trigger" | "conditions" | "actions">;

const word = (text: string): Piece => ({ text });
const value = (text: string): Piece => ({ text, value: true });
const GONE: Record<RefType, string> = {
  user: "someone who left",
  label: "a deleted label",
  agent: "a deleted agent",
  application: "a deleted application",
  repository: "a removed repository",
  project: "a deleted project",
};
function named(type: RefType, id: string, nameOf: NameOf): Piece {
  const name = nameOf(type, id);
  return name === null ? { text: GONE[type], missing: true } : { text: name, value: true, ref: { type, id } };
}
/** "a", "a and b", "a, b and c". */
export function joined(items: Piece[][], last: string): Piece[] {
  return items.flatMap((item, i) => (i === 0 ? item : [word(i === items.length - 1 ? ` ${last} ` : ", "), ...item]));
}
export const textOf = (pieces: readonly Piece[]) => pieces.map((piece) => piece.text).join("");

const shorten = (text: string, max = 60) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const MANY_PEOPLE = 3;

export const RUNNER_WORDS: Record<ExecutionEnvironment, string> = {
  local: "a local runner",
  cloud: "a cloud runner",
};

export function triggerPieces(trigger: Trigger, projectId: string | null, nameOf: NameOf): Piece[] {
  return [value(TRIGGERS[trigger].when), ...(projectId ? [word(" in "), named("project", projectId, nameOf)] : [])];
}

export function conditionPieces(trigger: Trigger, condition: AutomationCondition, nameOf: NameOf): Piece[] {
  const field = fieldOf(trigger, condition.field);
  const operator = operatorOf(field, condition);
  const start = [word(`${field.phrase} ${operator.text}`)];
  if (condition.op === "exists") return start;
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  const shown = values.map((item): Piece[] => {
    if (item === null || item === "") return [{ text: "…", missing: true }];
    const { value: kind } = field;
    if (kind.kind === "ref") return [named(kind.type, String(item), nameOf)];
    if (kind.kind === "choice") return [value(kind.options[String(item)] ?? String(item))];
    if (kind.kind === "number" || typeof item === "number") return [value(Number(item).toLocaleString("en-US"))];
    return [value(`“${shorten(String(item), 40)}”`)];
  });
  return [...start, word(" "), ...(shown.length > 0 ? joined(shown, "or") : [{ text: "…", missing: true as const }])];
}

export function actionPieces(action: AutomationAction, nameOf: NameOf): Piece[] {
  switch (action.type) {
    case "set_status":
      return [word("set the status to "), value(ISSUE_STATUS_LABEL[action.status])];
    case "set_priority":
      return [word("set the priority to "), value(PRIORITY_LABEL[action.priority])];
    case "assign":
      return action.userId === null
        ? [value("unassign it")]
        : [word("assign it to "), named("user", action.userId, nameOf)];
    case "add_label":
      return [word("add the label "), named("label", action.labelId, nameOf)];
    case "add_comment":
      return [word("comment "), value(`“${shorten(action.body)}”`)];
    case "create_issue":
      return [
        value("create an issue"),
        ...(action.projectId ? [word(" in "), named("project", action.projectId, nameOf)] : []),
      ];
    case "dispatch_agent":
      return [
        word("start "),
        named("agent", action.agentId, nameOf),
        word(" on "),
        value(RUNNER_WORDS[action.environment]),
      ];
    case "notify": {
      if (action.userIds.length > MANY_PEOPLE + 1) {
        const first = action.userIds.slice(0, MANY_PEOPLE - 1).map((id) => [named("user", id, nameOf)]);
        return [
          word("notify "),
          ...joined([...first, [value(`${action.userIds.length - MANY_PEOPLE + 1} others`)]], "and"),
        ];
      }
      return [
        word("notify "),
        ...joined(
          action.userIds.map((id) => [named("user", id, nameOf)]),
          "and",
        ),
      ];
    }
  }
}

/** The whole rule as one sentence: "When feedback arrives, if the kind is Bug, then create an issue." */
export function rulePieces(rule: Definition, nameOf: NameOf): Piece[] {
  const conditions = rule.conditions.map((condition) => conditionPieces(rule.trigger, condition, nameOf));
  const actions = rule.actions.map((action) => actionPieces(action, nameOf));
  return [
    word("When "),
    ...triggerPieces(rule.trigger, rule.projectId, nameOf),
    ...(conditions.length > 0 ? [word(", if "), ...joined(conditions, "and"), word(", then ")] : [word(", ")]),
    ...joined(actions, "and"),
  ];
}

/** A name for a rule nobody named: what it does, then when. */
export function suggestedName(rule: Definition, nameOf: NameOf): string {
  if (rule.actions.length === 0) return "";
  const what = textOf(
    joined(
      rule.actions.map((action) => actionPieces(action, nameOf)),
      "and",
    ),
  );
  const text = `${what} when ${TRIGGERS[rule.trigger].when}`;
  return shorten(text.charAt(0).toUpperCase() + text.slice(1), 120);
}
