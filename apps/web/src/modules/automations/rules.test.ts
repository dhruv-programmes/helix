import { AUTOMATION_TRIGGERS, type Automation, type AutomationCondition } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { cautionsOf, type Surroundings } from "./cautions.ts";
import {
  type Draft,
  definitionOf,
  draftOf,
  EMPTY_DRAFT,
  lineOfField,
  newAction,
  newCondition,
  problemsOf,
  sameDefinition,
  withOperator,
} from "./draft.ts";
import { draftFromExample, EXAMPLES } from "./examples.ts";
import { conditionHolds, previewOf, type Records } from "./preview.ts";
import { rulePieces, suggestedName, textOf } from "./sentence.ts";
import { actionsFor, fieldOf, fieldsFor, operatorOf, operatorsFor, TRIGGERS } from "./vocabulary.ts";

const names: Record<string, string> = { u1: "Maya", u2: "Omar", l1: "ios", a1: "Codex", p1: "Storefront" };
const nameOf = (_type: string, id: string) => names[id] ?? null;
const exists = (_type: string, id: string) => id in names;
const draft = (patch: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...patch });
const condition = (field: string, op: AutomationCondition["op"], value: AutomationCondition["value"], key = "c0") => ({
  key,
  field,
  op,
  value,
});
const saved = (patch: Partial<Automation>): Automation => ({
  id: "aut_1",
  name: "Rule",
  projectId: null,
  enabled: true,
  trigger: "issue.created",
  conditions: [],
  actions: [{ type: "set_priority", priority: "high" }],
  runCount: 0,
  lastRunAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

describe("vocabulary", () => {
  it("knows every trigger, and offers something to compare and to do for each", () => {
    expect(Object.keys(TRIGGERS).sort()).toEqual([...AUTOMATION_TRIGGERS].sort());
    for (const trigger of AUTOMATION_TRIGGERS) {
      expect(fieldsFor(trigger).length).toBeGreaterThan(0);
      expect(actionsFor(trigger).length).toBeGreaterThan(0);
    }
  });
  it("offers to create an issue only where the server allows it", () => {
    expect(actionsFor("feedback.created")).toContain("create_issue");
    expect(actionsFor("issue.created")).not.toContain("create_issue");
  });
  it("finds the operator a condition was built with", () => {
    for (const trigger of AUTOMATION_TRIGGERS)
      for (const field of fieldsFor(trigger))
        for (const operator of operatorsFor(field))
          expect(operatorOf(field, { op: operator.op, value: operator.value ?? "x" }).id).toBe(operator.id);
  });
  it("keeps a field it has no words for, and notices one the trigger never supplies", () => {
    expect(fieldOf("issue.created", "issue.somethingNew")).toMatchObject({ phrase: "issue.somethingNew", known: true });
    expect(fieldOf("issue.created", "customer.plan").known).toBe(false);
    expect(fieldOf("feedback.created", "customer.plan").known).toBe(true);
  });
});

describe("the sentence", () => {
  it("reads as one", () => {
    const text = textOf(
      rulePieces(
        {
          trigger: "issue.created",
          projectId: "p1",
          conditions: [
            { field: "issue.priority", op: "in", value: ["urgent", "high"] },
            { field: "issue.labelIds", op: "contains", value: "l1" },
          ],
          actions: [
            { type: "assign", userId: "u1" },
            { type: "notify", userIds: ["u1", "u2"], message: "" },
          ],
        },
        nameOf,
      ),
    );
    expect(text).toMatch(/^When an issue is created in Storefront, if the priority is any of Urgent or High/);
    expect(text).toContain("ios");
    expect(text).toMatch(/notify Maya and Omar$/);
  });
  it("says that something was deleted instead of showing its id", () => {
    const pieces = rulePieces(
      definitionOf(draft({ actions: [{ key: "a", type: "add_label", labelId: "gone" }] })),
      nameOf,
    );
    expect(textOf(pieces)).toContain("a deleted label");
    expect(textOf(pieces)).not.toContain("gone");
    expect(pieces.some((piece) => piece.missing)).toBe(true);
  });
  it("suggests a name only once there is something to name", () => {
    expect(suggestedName(definitionOf(EMPTY_DRAFT), nameOf)).toBe("");
    const name = suggestedName(
      definitionOf(draft({ actions: [{ key: "a", type: "set_priority", priority: "low" }] })),
      nameOf,
    );
    expect(name).toBe("Set the priority to Low when an issue is created");
    expect(name.length).toBeLessThanOrEqual(120);
  });
});

describe("the draft", () => {
  it("is unchanged by opening a rule, whatever order its properties were stored in", () => {
    const rule = saved({ conditions: [{ value: "bug", op: "is", field: "issue.type" }] });
    const again = saved({ conditions: [{ field: "issue.type", op: "is", value: "bug" }] });
    expect(sameDefinition(draftOf(rule), draftOf(again))).toBe(true);
  });
  it("sends numbers as numbers and leaves the line keys out", () => {
    const { conditions } = definitionOf(draft({ conditions: [condition("issue.occurrenceCount", "gt", "12")] }));
    expect(conditions).toEqual([{ field: "issue.occurrenceCount", op: "gt", value: 12 }]);
  });
  it("keeps the value when another operator still fits it", () => {
    const field = fieldOf("issue.created", "issue.priority");
    const any = operatorsFor(field).find((operator) => operator.op === "in");
    if (!any) throw new Error("no such operator");
    const several = withOperator("issue.created", condition("issue.priority", "is", "urgent"), any);
    expect(several.value).toEqual(["urgent"]);
    const is = operatorsFor(field).find((operator) => operator.op === "is");
    if (!is) throw new Error("no such operator");
    expect(withOperator("issue.created", several, is).value).toBe("urgent");
  });
  it("points at every line that is not finished, and at no other", () => {
    const open = newCondition("issue.created", "issue.priority");
    const label = newAction("add_label", "u1");
    const fine = newAction("notify", "u1");
    const found = problemsOf(draft({ conditions: [open], actions: [label, fine] }), exists);
    expect(Object.keys(found).sort()).toEqual([open.key, label.key].sort());
    expect(problemsOf(EMPTY_DRAFT, exists)).toHaveProperty("actions");
  });
  it("tells unassigning from a person nobody chose yet", () => {
    const of = (userId: string | null) =>
      problemsOf(draft({ actions: [{ key: "a", type: "assign", userId }] }), exists);
    expect(of(null)).toEqual({});
    expect(of("")).toHaveProperty("a");
    expect(of("someone-who-left")).toHaveProperty("a");
  });
  it("puts what the server refuses at its line", () => {
    const rule = draft({
      conditions: [condition("issue.type", "is", "bug", "first"), condition("issue.type", "is", "x", "second")],
      actions: [{ key: "act", type: "assign", userId: "u1" }],
    });
    expect(lineOfField(rule, "conditions.1.value")).toBe("second");
    expect(lineOfField(rule, "actions.0.userId")).toBe("act");
    expect(lineOfField(rule, "projectId")).toBe("trigger");
    expect(lineOfField(rule, "name")).toBe("form");
  });
  it("starts from examples that only leave choices open", () => {
    for (const { id } of EXAMPLES) {
      const example = draftFromExample(id, "u1");
      if (!example) throw new Error(`no draft for ${id}`);
      for (const { field } of example.conditions) expect(fieldOf(example.trigger, field).known).toBe(true);
      for (const { type } of example.actions) expect(actionsFor(example.trigger)).toContain(type);
      for (const problem of Object.values(problemsOf(example, exists))) expect(problem).toMatch(/^(Choose|Enter)/);
    }
  });
});

describe("the preview", () => {
  it.each([
    [{ field: "issue.labelIds", op: "contains", value: "l1" }, true],
    [{ field: "issue.labelIds", op: "is_not", value: "l1" }, false],
    [{ field: "issue.assigneeId", op: "exists", value: false }, true],
    [{ field: "issue.assigneeId", op: "is_not", value: "u1" }, true],
    [{ field: "issue.count", op: "gt", value: 4 }, true],
    [{ field: "issue.count", op: "lt", value: "5" }, false],
    [{ field: "issue.title", op: "contains", value: "PAY" }, true],
    [{ field: "issue.missing", op: "is_not", value: "x" }, false],
    [{ field: "issue.priority", op: "in", value: ["low", "high"] }, true],
  ] as [AutomationCondition, boolean][])("judges %j like the engine", (rule, expected) => {
    const facts = {
      issue: { labelIds: ["l1", "l2"], assigneeId: null, count: 5, title: "Cannot pay", priority: "high" },
    };
    expect(conditionHolds(rule, facts)).toBe(expected);
  });

  const now = Date.parse("2026-06-30T00:00:00.000Z");
  const issue = (id: string, createdAt: string, projectId = "p1", type = "bug") =>
    ({ id, createdAt, projectId, type }) as unknown as Records["issues"][number];
  const records = (issues: Records["issues"]): Records => ({
    issues,
    issue: (id) => issues.find((row) => row.id === id),
    feedback: [],
    customers: [],
    errorGroups: [],
    executions: [],
    pullRequests: [],
  });
  it("counts the project's last 30 days, newest first", () => {
    const rows = [
      issue("old", "2026-05-01T00:00:00.000Z"),
      issue("a", "2026-06-10T00:00:00.000Z"),
      issue("b", "2026-06-20T00:00:00.000Z"),
      issue("task", "2026-06-21T00:00:00.000Z", "p1", "task"),
      issue("elsewhere", "2026-06-22T00:00:00.000Z", "p2"),
    ];
    const rule = definitionOf(draft({ projectId: "p1", conditions: [condition("issue.type", "is", "bug")] }));
    expect(previewOf(rule, records(rows), now)).toEqual({ type: "issue", total: 3, ids: ["b", "a"] });
  });
  it("says nothing about what leaves no record", () => {
    expect(previewOf(definitionOf(draft({ trigger: "issue.status_changed" })), records([]), now)).toBeNull();
  });
});

describe("cautions", () => {
  const around = (patch: Partial<Surroundings> = {}): Surroundings => ({
    ruleId: null,
    rules: [],
    agents: [],
    runners: [],
    repositories: [],
    projects: [],
    ...patch,
  });
  const texts = (rule: Draft, surroundings = around()) => cautionsOf(rule, surroundings).map(({ text }) => text);

  it("offers to create the issue that an action needs", () => {
    const rule = draft({
      trigger: "feedback.created",
      actions: [{ key: "a", type: "set_priority", priority: "high" }],
    });
    expect(cautionsOf(rule, around())[0]).toMatchObject({ line: "a", tone: "warn", fix: "create_issue" });
    const fixed = { ...rule, actions: [{ key: "b", type: "create_issue" as const, projectId: null }, ...rule.actions] };
    expect(cautionsOf(fixed, around()).filter((caution) => caution.fix)).toEqual([]);
  });
  it("warns about two rules that undo each other, but not about one that is off", () => {
    const rule = draft({
      trigger: "issue.priority_changed",
      actions: [{ key: "a", type: "set_priority", priority: "low" }],
    });
    const rival = saved({ name: "Raise it", trigger: "issue.priority_changed" });
    expect(texts(rule, around({ rules: [rival] })).join()).toContain("undo each other");
    expect(texts(rule, around({ rules: [{ ...rival, enabled: false }] })).join()).not.toContain("undo each other");
    // The rule itself, as it was saved, is not its own rival.
    expect(texts(rule, around({ rules: [rival], ruleId: rival.id })).join()).not.toContain("undo each other");
  });
  it("always says that agents spend money, and louder without a condition", () => {
    const action = { key: "a", type: "dispatch_agent" as const, agentId: "", environment: "local" as const };
    const without = cautionsOf(draft({ actions: [action] }), around());
    expect(without.find(({ text }) => text.includes("spends money"))?.tone).toBe("warn");
    const limited = cautionsOf(
      draft({ conditions: [condition("issue.type", "is", "bug")], actions: [action] }),
      around(),
    );
    expect(limited.find(({ text }) => text.includes("spend money"))?.tone).toBe("note");
  });
});
