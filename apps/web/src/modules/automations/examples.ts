import type { AutomationAction, AutomationCondition } from "@helix/contracts";
import { type Draft, draftOf } from "./draft.ts";

/** Starting points. Parts that depend on the workspace are left open and asked for when saving. */
interface Example {
  id: string;
  title: string;
  about: string;
  rule: (me: string) => { trigger: Draft["trigger"]; conditions: AutomationCondition[]; actions: AutomationAction[] };
}
export const EXAMPLES: Example[] = [
  {
    id: "errors-to-issues",
    title: "Turn new errors into issues",
    about: "Nobody has to notice an exception first.",
    rule: () => ({
      trigger: "error_group.created",
      conditions: [],
      actions: [
        { type: "create_issue", projectId: null },
        { type: "set_priority", priority: "high" },
      ],
    }),
  },
  {
    id: "error-spike",
    title: "Raise the alarm when an error spikes",
    about: "At least 10 times in an hour, and more than 5 times its usual rate.",
    rule: (me) => ({
      trigger: "error_group.spiked",
      conditions: [],
      actions: [
        { type: "create_issue", projectId: null },
        { type: "set_priority", priority: "urgent" },
        { type: "notify", userIds: [me], message: "This error is happening much more often than usual." },
      ],
    }),
  },
  {
    id: "bug-reports",
    title: "Turn bug reports into issues",
    about: "Every report lands in triage, linked to the customer's words.",
    rule: () => ({
      trigger: "feedback.created",
      conditions: [{ field: "feedback.kind", op: "is", value: "bug" }],
      actions: [{ type: "create_issue", projectId: null }],
    }),
  },
  {
    id: "important-customer",
    title: "Hear at once when an important customer writes",
    about: "Choose the plan that matters to you.",
    rule: (me) => ({
      trigger: "feedback.created",
      conditions: [{ field: "customer.plan", op: "is", value: "" }],
      actions: [{ type: "notify", userIds: [me], message: "" }],
    }),
  },
  {
    id: "ready-for-review",
    title: "Move an issue to review when an agent is done",
    about: "The status follows the work. A person still reviews it.",
    rule: (me) => ({
      trigger: "execution.ready",
      conditions: [],
      actions: [
        { type: "set_status", status: "in_review" },
        { type: "notify", userIds: [me], message: "Ready for your review." },
      ],
    }),
  },
  {
    id: "merged-resolved",
    title: "Resolve an issue when its fix is merged",
    about: "Only if merging also puts it live for you.",
    rule: () => ({
      trigger: "pull_request.merged",
      conditions: [],
      actions: [{ type: "set_status", status: "resolved" }],
    }),
  },
  {
    id: "agent-small-bugs",
    title: "Let an agent try small bugs",
    about: "Choose a label for what an agent may take. This spends money.",
    rule: () => ({
      trigger: "issue.created",
      conditions: [
        { field: "issue.type", op: "is", value: "bug" },
        { field: "issue.priority", op: "in", value: ["medium", "low"] },
        { field: "issue.labelIds", op: "contains", value: "" },
      ],
      actions: [{ type: "dispatch_agent", agentId: "", environment: "local" }],
    }),
  },
];
export function draftFromExample(id: string, me: string): Draft | null {
  const example = EXAMPLES.find((item) => item.id === id);
  return example ? draftOf({ ...example.rule(me), name: example.title, projectId: null }) : null;
}
