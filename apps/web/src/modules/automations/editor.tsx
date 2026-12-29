import type { AutomationAction } from "@helix/contracts";
import { CircleAlert, Info, Plus, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { IconButton, Input, Textarea } from "@/components/ui/basics.tsx";
import { PriorityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useMyId } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { cn } from "@/lib/utils.ts";
import { type Caution, cautionsOf } from "./cautions.ts";
import { type Draft, type DraftAction, type DraftCondition, newAction, newCondition, withOperator } from "./draft.ts";
import { agentsAndRunners, useNames } from "./lookup.ts";
import {
  actionOptions,
  environmentValues,
  fieldOptions,
  operatorOptions,
  priorityValues,
  projectScope,
  RefMark,
  refOptions,
  statusValues,
  triggerOptions,
  ValueMark,
  valueOptions,
} from "./options.tsx";
import { actionPieces, conditionPieces, RUNNER_WORDS, textOf } from "./sentence.ts";
import { SentenceText } from "./sentence-text.tsx";
import { ACTIONS, type ActionType, CONVERTIBLE, fieldOf, operatorOf, TRIGGERS } from "./vocabulary.ts";

/** A word of the sentence that opens a list. */
const slot = "h-7 max-w-full gap-1.5 bg-raised px-2 font-medium shadow-control hover:bg-active";
const open = "text-subtle font-normal";
const Filler = ({ children }: { children: ReactNode }) => <span className="shrink-0 text-muted">{children}</span>;

/**
 * The rule as a sentence whose words are pickers. `problems` are shown at the line they are about, once someone tried
 * to save; cautions are always there.
 */
export function RuleEditor({
  ruleId,
  draft,
  problems,
  change,
}: {
  ruleId: string | null;
  draft: Draft;
  problems: Record<string, string>;
  change: (patch: Partial<Draft>) => void;
}) {
  const me = useMyId();
  const root = useRef<HTMLDivElement>(null);
  const cautions = useDerived(
    ["agents", "runners", "repositories", "projects", "automations"],
    () => cautionsOf(draft, { ruleId, ...agentsAndRunners() }),
    [draft, ruleId],
  );

  /** After adding a line, its first open part is ready to fill in: a list opens, a field has the cursor. */
  const continueAt = (key: string) =>
    setTimeout(() => {
      const next = root.current?.querySelector<HTMLElement>(`[data-line="${key}"] [data-next]`);
      if (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) next.focus();
      else next?.querySelector("button")?.click();
    }, 60);
  const setCondition = (next: DraftCondition) =>
    change({ conditions: draft.conditions.map((condition) => (condition.key === next.key ? next : condition)) });
  const setAction = (next: DraftAction) =>
    change({ actions: draft.actions.map((action) => (action.key === next.key ? next : action)) });
  const addAction = (type: ActionType) => {
    const action = newAction(type, me);
    // The engine creates the issue before anything else, so it reads first too.
    change({ actions: type === "create_issue" ? [action, ...draft.actions] : [...draft.actions, action] });
    continueAt(action.key);
  };
  const notes = (key: string) => (
    <Notes
      problem={problems[key]}
      cautions={cautions.filter((caution) => caution.line === key)}
      onFix={() => addAction("create_issue")}
    />
  );

  return (
    <div ref={root} className="flex flex-col gap-4">
      <Clause word="When">
        <Line id="trigger" invalid={Boolean(problems.trigger)}>
          <Picker
            label="What starts the rule"
            className={slot}
            width={280}
            options={() => triggerOptions(draft.trigger, (trigger) => change({ trigger }))}
          >
            <span className="truncate">{TRIGGERS[draft.trigger].when}</span>
          </Picker>
          <Filler>in</Filler>
          <Picker
            label="In which project"
            className={slot}
            options={() => projectScope(draft.projectId, (projectId) => change({ projectId }))}
          >
            <Reference type="project" id={draft.projectId} none="any project" />
          </Picker>
        </Line>
        {notes("trigger")}
      </Clause>

      <Clause word="If">
        {draft.conditions.length === 0 && (
          <p className="flex min-h-7 items-center text-muted">
            anything. Without a condition the rule runs every time.
          </p>
        )}
        {draft.conditions.map((condition, i) => (
          <div key={condition.key}>
            <Line
              id={condition.key}
              invalid={Boolean(problems[condition.key])}
              joiner={i > 0 ? "and" : undefined}
              remove={{
                label: "Remove this condition",
                run: () => change({ conditions: draft.conditions.filter((item) => item.key !== condition.key) }),
              }}
            >
              <ConditionWords condition={condition} draft={draft} onChange={setCondition} />
            </Line>
            {notes(condition.key)}
          </div>
        ))}
        <Picker
          label="Add a condition"
          className="-ml-1 w-fit text-muted hover:text-ink"
          width={280}
          placeholder="Find something to compare"
          options={() =>
            fieldOptions(draft.trigger, null, (path) => {
              const condition = newCondition(draft.trigger, path);
              change({ conditions: [...draft.conditions, condition] });
              continueAt(condition.key);
            })
          }
        >
          <Plus className="size-3.5" /> Add a condition
        </Picker>
      </Clause>

      <Clause word="Then">
        {draft.actions.map((action, i) => (
          <div key={action.key}>
            <Line
              id={action.key}
              invalid={Boolean(problems[action.key])}
              joiner={i > 0 ? "and" : undefined}
              remove={{
                label: "Remove this action",
                run: () => change({ actions: draft.actions.filter((item) => item.key !== action.key) }),
              }}
            >
              <ActionWords
                action={action}
                draft={draft}
                onChange={setAction}
                onType={(type) => {
                  const next = { ...newAction(type, me), key: action.key };
                  setAction(next);
                  continueAt(action.key);
                }}
              />
            </Line>
            {notes(action.key)}
          </div>
        ))}
        {notes("actions")}
        <Picker
          label="Add an action"
          className={cn("w-fit text-muted hover:text-ink", draft.actions.length === 0 ? cn(slot, "text-ink") : "-ml-1")}
          options={() => actionOptions(draft.trigger, null, addAction)}
        >
          <Plus className="size-3.5" /> {draft.actions.length === 0 ? "Choose what happens" : "Add an action"}
        </Picker>
      </Clause>
    </div>
  );
}

function Clause({ word, children }: { word: string; children: ReactNode }) {
  return (
    <section aria-label={word} className="grid grid-cols-[40px_minmax(0,1fr)] gap-x-2 text-sm">
      <h2 className="flex h-7 items-center font-semibold">{word}</h2>
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </section>
  );
}
function Line({
  id,
  joiner,
  invalid,
  remove,
  children,
}: {
  id: string;
  joiner?: string | undefined;
  invalid: boolean;
  remove?: { label: string; run: () => void };
  children: ReactNode;
}) {
  return (
    <div
      data-line={id}
      data-invalid={invalid || undefined}
      className="flex min-w-0 items-start gap-1 data-invalid:[&_[data-open]]:text-bad"
    >
      {/* As wide as its words, so the remove button stands beside them, and at the edge once they wrap. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 has-[textarea]:flex-1">
        {joiner && <Filler>{joiner}</Filler>}
        {children}
      </div>
      {remove && (
        <IconButton label={remove.label} className="size-7 shrink-0 text-faint hover:text-ink" onClick={remove.run}>
          <X className="size-3.5!" />
        </IconButton>
      )}
    </div>
  );
}

function Notes({
  problem,
  cautions,
  onFix,
}: {
  problem: string | undefined;
  cautions: readonly Caution[];
  onFix: () => void;
}) {
  if (!problem && cautions.length === 0) return null;
  return (
    <ul className="mt-1.5 flex max-w-[68ch] flex-col gap-1 text-xs">
      {problem && (
        <li role="alert" className="flex items-start gap-1.5 text-bad">
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden /> {problem}
        </li>
      )}
      {cautions.map((caution) => (
        <li
          key={caution.text}
          className={cn("flex items-start gap-1.5", caution.tone === "warn" ? "text-ink" : "text-muted")}
        >
          {caution.tone === "warn" ? (
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warn" aria-label="Careful" />
          ) : (
            <Info className="mt-px size-3.5 shrink-0 text-faint" aria-hidden />
          )}
          <span className="min-w-0">
            {caution.text}
            {caution.fix && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={onFix}
                  className="font-medium underline decoration-line-strong underline-offset-3 hover:decoration-ink"
                >
                  Create the issue first
                </button>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Reference({
  type,
  id,
  none,
}: {
  type: "project" | "user" | "label" | "agent" | "application" | "repository";
  id: string | null;
  none: string;
}) {
  const { nameOf } = useNames();
  if (!id)
    return (
      <span data-open="" className={cn("truncate", type === "project" ? "" : open)}>
        {none}
      </span>
    );
  const name = nameOf(type, id);
  return (
    <>
      <RefMark type={type} id={id} />
      <span className={cn("truncate", name === null && "text-bad")}>{name ?? "deleted"}</span>
    </>
  );
}

/* ── If ── */

function ConditionWords({
  condition,
  draft,
  onChange,
}: {
  condition: DraftCondition;
  draft: Draft;
  onChange: (next: DraftCondition) => void;
}) {
  const field = fieldOf(draft.trigger, condition.field);
  const operator = operatorOf(field, condition);
  return (
    <>
      <Picker
        label="What to compare"
        className={slot}
        width={280}
        options={() =>
          fieldOptions(draft.trigger, condition.field, (path) => {
            if (path !== condition.field) onChange({ ...newCondition(draft.trigger, path), key: condition.key });
          })
        }
      >
        <span className="truncate">{field.phrase}</span>
      </Picker>
      <Picker
        label="How to compare"
        className={slot}
        width={180}
        options={() =>
          operatorOptions(field, operator.id, (next) => onChange(withOperator(draft.trigger, condition, next)))
        }
      >
        <span className="truncate">{operator.text}</span>
      </Picker>
      {condition.op !== "exists" && <ConditionValue condition={condition} draft={draft} onChange={onChange} />}
    </>
  );
}
function ConditionValue({
  condition,
  draft,
  onChange,
}: {
  condition: DraftCondition;
  draft: Draft;
  onChange: (next: DraftCondition) => void;
}) {
  const { nameOf } = useNames();
  const field = fieldOf(draft.trigger, condition.field);
  const { value: kind } = field;
  const chosen = [condition.value].flat().filter((item) => item !== null && item !== "");
  const listed = kind.kind === "choice" || kind.kind === "ref" || (kind.kind === "text" && kind.suggest);
  if (!listed)
    return (
      <Input
        data-next=""
        aria-label="Value"
        inputMode={kind.kind === "number" ? "decimal" : "text"}
        value={condition.value === null ? "" : String(condition.value)}
        placeholder={kind.kind === "number" ? "0" : "Text"}
        maxLength={kind.kind === "number" ? 15 : 200}
        onChange={(event) => onChange({ ...condition, value: event.target.value })}
        className={cn("h-7 font-medium", kind.kind === "number" ? "w-24 tabular-nums" : "w-56 max-w-full")}
      />
    );
  // The words after the operator, exactly as the sentence says them.
  const [, , ...pieces] = conditionPieces(draft.trigger, { ...condition, value: condition.value }, nameOf);
  return (
    <span data-next="" className="inline-flex min-w-0 max-w-full">
      <Picker
        label="Value"
        className={slot}
        options={() => valueOptions(field, condition, (value) => onChange({ ...condition, value }))}
        {...(kind.kind === "text"
          ? {
              placeholder: "Choose or type",
              emptyText: "Type a value",
              create: {
                label: (text: string) => `Use “${text}”`,
                run: (value: string) => onChange({ ...condition, value }),
              },
            }
          : {})}
      >
        {chosen.length === 0 ? (
          <span data-open="" className={open}>
            {condition.op === "in" ? "choose values" : "choose a value"}
          </span>
        ) : (
          <>
            {chosen.length === 1 && <ValueMark kind={kind} value={String(chosen[0])} />}
            <SentenceText pieces={pieces} className="truncate" />
          </>
        )}
      </Picker>
    </span>
  );
}

/* ── Then ── */

function ActionWords({
  action,
  draft,
  onChange,
  onType,
}: {
  action: DraftAction;
  draft: Draft;
  onChange: (next: DraftAction) => void;
  onType: (type: ActionType) => void;
}) {
  // Keeps the key while the rest is replaced.
  const set = (next: AutomationAction) => onChange({ ...next, key: action.key });
  return (
    <>
      <Picker
        label="What to do"
        className={slot}
        options={() => actionOptions(draft.trigger, action.type, (type) => type !== action.type && onType(type))}
      >
        <span className="truncate">
          {action.type === "assign" && action.userId === null ? "unassign it" : ACTIONS[action.type].verb}
        </span>
      </Picker>
      <ActionValue action={action} trigger={draft.trigger} set={set} />
    </>
  );
}
function ActionValue({
  action,
  trigger,
  set,
}: {
  action: DraftAction;
  trigger: Draft["trigger"];
  set: (next: AutomationAction) => void;
}) {
  const { nameOf } = useNames();
  switch (action.type) {
    case "set_status":
      return (
        <Next>
          <Picker
            label="Status"
            className={slot}
            options={() => statusValues(action.status, (status) => set({ type: "set_status", status }))}
          >
            <ValueWords action={action} />
          </Picker>
        </Next>
      );
    case "set_priority":
      return (
        <Next>
          <Picker
            label="Priority"
            className={slot}
            options={() => priorityValues(action.priority, (priority) => set({ type: "set_priority", priority }))}
          >
            <ValueWords action={action} />
          </Picker>
        </Next>
      );
    case "assign":
      return (
        <Next>
          <Picker
            label="Who gets it"
            className={slot}
            options={() => [
              ...refOptions("user", action.userId ? [action.userId] : [], (userId) => set({ type: "assign", userId })),
              {
                id: "nobody",
                title: "Nobody",
                hint: "Unassigns it",
                selected: action.userId === null,
                run: () => set({ type: "assign", userId: null }),
              },
            ]}
          >
            {action.userId === null ? (
              <span className={open}>nobody</span>
            ) : (
              <Reference type="user" id={action.userId} none="choose someone" />
            )}
          </Picker>
        </Next>
      );
    case "add_label":
      return (
        <Next>
          <Picker
            label="Label"
            className={slot}
            options={() => refOptions("label", [action.labelId], (labelId) => set({ type: "add_label", labelId }))}
          >
            <Reference type="label" id={action.labelId} none="choose a label" />
          </Picker>
        </Next>
      );
    case "create_issue":
      return CONVERTIBLE.includes(trigger) ? (
        <>
          <Filler>in</Filler>
          <Picker
            label="In which project"
            className={slot}
            options={() => [
              {
                id: "same",
                title: "The same project",
                selected: action.projectId === null,
                run: () => set({ type: "create_issue", projectId: null }),
              },
              ...refOptions("project", action.projectId ? [action.projectId] : [], (projectId) =>
                set({ type: "create_issue", projectId }),
              ),
            ]}
          >
            <Reference type="project" id={action.projectId} none="the same project" />
          </Picker>
        </>
      ) : null;
    case "dispatch_agent":
      return (
        <>
          <Next>
            <Picker
              label="Agent"
              className={slot}
              options={() =>
                refOptions("agent", [action.agentId], (agentId) =>
                  set({ type: "dispatch_agent", agentId, environment: action.environment }),
                )
              }
            >
              <Reference type="agent" id={action.agentId} none="choose an agent" />
            </Picker>
          </Next>
          <Filler>on</Filler>
          <Picker
            label="Where it runs"
            className={slot}
            width={260}
            options={() =>
              environmentValues(action.environment, (environment) =>
                set({ type: "dispatch_agent", agentId: action.agentId, environment }),
              )
            }
          >
            <span className="truncate">{RUNNER_WORDS[action.environment]}</span>
          </Picker>
        </>
      );
    case "notify": {
      const { userIds, message } = action;
      const [, ...people] = actionPieces({ type: "notify", userIds, message }, nameOf);
      return (
        <>
          <Next>
            <Picker
              label="Who hears about it"
              className={slot}
              options={() =>
                refOptions(
                  "user",
                  userIds,
                  (id) =>
                    set({
                      type: "notify",
                      message,
                      userIds: userIds.includes(id) ? userIds.filter((item) => item !== id) : [...userIds, id],
                    }),
                  true,
                )
              }
            >
              {userIds.length === 0 ? (
                <span data-open="" className={open}>
                  choose people
                </span>
              ) : (
                <SentenceText pieces={people} className="truncate" />
              )}
            </Picker>
          </Next>
          <Textarea
            aria-label="Message to them"
            rows={1}
            maxLength={500}
            value={message}
            placeholder="Message (optional). They also see the rule's name and a link."
            onChange={(event) => set({ type: "notify", userIds, message: event.target.value })}
            className="min-h-8 basis-full"
          />
        </>
      );
    }
    case "add_comment":
      return (
        <Textarea
          data-next=""
          aria-label="Comment"
          rows={2}
          maxLength={5000}
          value={action.body}
          placeholder="The comment, in Markdown. It is the same text every time."
          onChange={(event) => set({ type: "add_comment", body: event.target.value })}
          className="basis-full"
        />
      );
  }
}
const Next = ({ children }: { children: ReactNode }) => (
  <span data-next="" className="inline-flex min-w-0 max-w-full">
    {children}
  </span>
);
function ValueWords({ action }: { action: Extract<AutomationAction, { type: "set_status" | "set_priority" }> }) {
  return (
    <>
      {action.type === "set_status" ? (
        <StatusIcon status={action.status} />
      ) : (
        <PriorityIcon priority={action.priority} />
      )}
      <span className="truncate">{textOf(actionPieces(action, () => null).slice(1))}</span>
    </>
  );
}
