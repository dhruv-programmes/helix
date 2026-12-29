import {
  type AutomationCondition,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUSES,
  type IssueStatus,
  PRIORITIES,
  PRIORITY_LABEL,
  type Priority,
  type Severity,
} from "@helix/contracts";
import type { ReactNode } from "react";
import type { CommandOption, Icon } from "@/commands/registry.ts";
import { Avatar, ProjectMark } from "@/components/ui/basics.tsx";
import { AgentMark, RepositoryMark } from "@/components/ui/brands.tsx";
import { OBJECT_ICON, PriorityIcon, SeverityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { useRow } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { RUNNER_WORDS } from "./sentence.ts";
import {
  ACTIONS,
  type ActionType,
  actionsFor,
  type Field,
  type FieldValue,
  fieldsFor,
  type Operator,
  operatorsFor,
  type RefType,
  TRIGGERS,
  type Trigger,
} from "./vocabulary.ts";

/* The lists behind the words of a rule. They are read when a list opens, from what is in memory at that moment. */

const mark = (render: () => ReactNode): Icon => render as unknown as Icon;

/** The mark in front of a chosen value, the same one the object has everywhere else. */
export function ValueMark({ kind, value }: { kind: FieldValue; value: string }) {
  if (kind.kind === "ref") return <RefMark type={kind.type} id={value} />;
  if (kind.kind !== "choice" || !(value in kind.options)) return null;
  if (kind.mark === "priority") return <PriorityIcon priority={value as Priority} />;
  if (kind.mark === "status") return <StatusIcon status={value as IssueStatus} />;
  if (kind.mark === "severity") return <SeverityIcon severity={value as Severity} />;
  return null;
}
export function RefMark({ type, id }: { type: RefType; id: string }) {
  const user = useRow("users", type === "user" ? id : null);
  const label = useRow("labels", type === "label" ? id : null);
  const agent = useRow("agents", type === "agent" ? id : null);
  const project = useRow("projects", type === "project" ? id : null);
  const repository = useRow("repositories", type === "repository" ? id : null);
  if (user) return <Avatar user={user} size={16} />;
  if (label)
    return <span className="size-2 shrink-0 rounded-full" style={{ background: `oklch(0.65 0.15 ${label.hue})` }} />;
  if (agent) return <AgentMark kind={agent.kind} className="size-4" />;
  if (project) return <ProjectMark project={project} size={14} />;
  if (repository) return <RepositoryMark provider={repository.provider} />;
  const Fallback = OBJECT_ICON[type];
  return type === "application" || type === "repository" ? <Fallback className="size-3.5 text-subtle" /> : null;
}

const byName = <T extends { name: string }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name));
export function refsOf(type: RefType): { id: string; title: string; hint?: string }[] {
  switch (type) {
    case "user":
      return byName(store.all("users"))
        .filter((user) => user.active)
        .map((user) => ({ id: user.id, title: user.name }));
    case "agent":
      return byName(store.all("agents")).map((agent) => ({
        id: agent.id,
        title: agent.name,
        ...(agent.enabled ? {} : { hint: "Off" }),
      }));
    case "project":
      return byName(store.all("projects"))
        .filter((project) => !project.archivedAt)
        .map((project) => ({ id: project.id, title: project.name, hint: project.key }));
    case "application":
      return byName(store.all("applications")).map((app) => ({
        id: app.id,
        title: app.name,
        hint: app.environment,
      }));
    case "label":
      return byName(store.all("labels")).map((label) => ({ id: label.id, title: label.name }));
    case "repository":
      return byName(store.all("repositories")).map((repository) => ({ id: repository.id, title: repository.name }));
  }
}

export const triggerOptions = (current: Trigger, choose: (trigger: Trigger) => void): CommandOption[] =>
  (Object.keys(TRIGGERS) as Trigger[]).map((trigger) => {
    const { when, group } = TRIGGERS[trigger];
    return {
      id: trigger,
      title: when.charAt(0).toUpperCase() + when.slice(1),
      keywords: `${group} ${trigger}`,
      selected: trigger === current,
      run: () => choose(trigger),
    };
  });

export const projectScope = (current: string | null, choose: (id: string | null) => void): CommandOption[] => [
  { id: "any", title: "Any project", selected: current === null, run: () => choose(null) },
  ...refOptions("project", current ? [current] : [], choose),
];

export function fieldOptions(trigger: Trigger, current: string | null, choose: (path: string) => void) {
  const fields = fieldsFor(trigger);
  // What a field belongs to is worth a word only when there is more than one possibility.
  const mixed = new Set(fields.map((field) => field.about)).size > 1;
  return fields.map(
    (field): CommandOption => ({
      id: field.path,
      title: field.name,
      ...(mixed ? { hint: field.about } : {}),
      keywords: `${field.about} ${field.path}`,
      selected: field.path === current,
      run: () => choose(field.path),
    }),
  );
}

export const operatorOptions = (field: Field, current: string, choose: (operator: Operator) => void) =>
  operatorsFor(field).map(
    (operator): CommandOption => ({
      id: operator.id,
      title: operator.text,
      selected: operator.id === current,
      run: () => choose(operator),
    }),
  );

export function refOptions(
  type: RefType,
  selected: readonly string[],
  choose: (id: string) => void,
  several = false,
): CommandOption[] {
  return refsOf(type).map((item) => ({
    ...item,
    icon: mark(() => <RefMark type={type} id={item.id} />),
    selected: selected.includes(item.id),
    keepOpen: several,
    run: () => choose(item.id),
  }));
}

/** Values for a condition. With several, choosing one again removes it. */
export function valueOptions(
  field: Field,
  { op, value }: Pick<AutomationCondition, "op" | "value">,
  choose: (value: string | string[]) => void,
): CommandOption[] {
  const { value: kind } = field;
  const chosen = [value].flat().map(String);
  const pick = (id: string) => {
    if (op !== "in") return choose(id);
    choose(chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen.filter(Boolean), id]);
  };
  if (kind.kind === "ref") return refOptions(kind.type, chosen, pick, op === "in");
  if (kind.kind === "choice")
    return Object.entries(kind.options).map(([id, title]) => ({
      id,
      title: title.charAt(0).toUpperCase() + title.slice(1),
      icon: kind.mark ? mark(() => <ValueMark kind={kind} value={id} />) : undefined,
      selected: chosen.includes(id),
      keepOpen: op === "in",
      run: () => pick(id),
    })) as CommandOption[];
  if (kind.kind === "text" && kind.suggest === "plan") {
    const plans = [...new Set(store.all("customers").flatMap((customer) => customer.plan ?? []))].sort();
    return plans.map((plan) => ({ id: plan, title: plan, selected: chosen.includes(plan), run: () => choose(plan) }));
  }
  return [];
}

export const actionOptions = (trigger: Trigger, current: ActionType | null, choose: (type: ActionType) => void) =>
  actionsFor(trigger).map(
    (type): CommandOption => ({
      id: type,
      title: ACTIONS[type].name,
      selected: type === current,
      run: () => choose(type),
    }),
  );
export const statusValues = (current: IssueStatus, choose: (status: IssueStatus) => void) =>
  ISSUE_STATUSES.map(
    (status): CommandOption => ({
      id: status,
      title: ISSUE_STATUS_LABEL[status],
      icon: mark(() => <StatusIcon status={status} />),
      selected: status === current,
      run: () => choose(status),
    }),
  );
export const priorityValues = (current: Priority, choose: (priority: Priority) => void) =>
  PRIORITIES.map(
    (priority): CommandOption => ({
      id: priority,
      title: PRIORITY_LABEL[priority],
      icon: mark(() => <PriorityIcon priority={priority} />),
      selected: priority === current,
      run: () => choose(priority),
    }),
  );
export const environmentValues = (current: "local" | "cloud", choose: (environment: "local" | "cloud") => void) =>
  (["local", "cloud"] as const).map(
    (environment): CommandOption => ({
      id: environment,
      title: RUNNER_WORDS[environment].charAt(0).toUpperCase() + RUNNER_WORDS[environment].slice(1),
      hint: environment === "local" ? "Someone's machine" : "A server you control",
      selected: environment === current,
      run: () => choose(environment),
    }),
  );
