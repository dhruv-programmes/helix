import {
  type AutomationAction,
  type AutomationCondition,
  DEFAULT_VIEW_DISPLAY,
  excerpt,
  plainText,
} from "@helix/contracts";
import { mentionedUsers } from "../../services/references.ts";
import { DOCUMENTS } from "./documents.ts";
import type { Row } from "./rows.ts";
import { addActivity, addNotification, addToSearch, ago, later, render, type World } from "./world.ts";

export function addDocuments(world: World): void {
  const { rows, workspaceId, people, projects } = world;
  for (const seed of DOCUMENTS) {
    const id = world.documentIds.get(seed.slug) as string;
    const projectId = seed.project ? projects[seed.project].id : null;
    const subject = { type: "document", id } as const;
    const { title } = seed;
    const versions = [...(seed.earlier ?? []), { by: seed.by, age: seed.updated ?? seed.age, body: seed.body }].map(
      ({ by, age, body }) => ({ actor: people[by], at: ago(world, age), body: render(world, body) }),
    );
    versions.forEach(({ actor, at, body }, i) => {
      addActivity(world, at, actor, subject, projectId, i === 0 ? "document.created" : "document.updated", { title });
      const known = mentionedUsers(versions[i - 1]?.body ?? "");
      const mentioned = mentionedUsers(body).filter((userId) => !known.includes(userId));
      const notice = {
        kind: "mention",
        title: `${actor.name} mentioned you in ${title}`,
        body: excerpt(body),
        subject,
      } as const;
      addNotification(world, at, actor, mentioned, notice);
      // The history holds the versions before the current one.
      if (i < versions.length - 1)
        rows.documentVersions.push({ documentId: id, version: i + 1, workspaceId, title, body, actor, createdAt: at });
    });

    const current = versions.at(-1) as (typeof versions)[number];
    const createdAt = ago(world, seed.age);
    rows.documents.push({
      id,
      workspaceId,
      projectId,
      parentId: seed.parent ? world.documentIds.get(seed.parent) : null,
      title,
      excerpt: excerpt(current.body),
      body: current.body,
      version: versions.length,
      sortOrder: createdAt.getTime(),
      updatedBy: current.actor,
      createdAt,
      updatedAt: current.at,
    });
    addToSearch(world, current.at, { type: "document", id, title, body: plainText(current.body) });
  }
}

type View = Pick<Row<"savedViews">, "name" | "query" | "shared"> & { display?: Partial<Row<"savedViews">["display"]> };
const VIEWS: View[] = [
  { name: "Needs triage", query: "status:triage", shared: true, display: { groupBy: "project", sortBy: "created" } },
  { name: "Ready for review", query: "status:in_review", shared: true, display: { groupBy: "project" } },
  { name: "Customers are waiting", query: "is:open feedback:>=3", shared: true, display: { groupBy: "priority" } },
  { name: "Checkout board", query: "label:checkout -status:closed", shared: true, display: { layout: "board" } },
  {
    name: "Urgent and high",
    query: "is:open priority:urgent,high",
    shared: false,
    display: { groupBy: "assignee", sortBy: "updated" },
  },
  { name: "Came back", query: "is:reopened", shared: false, display: { groupBy: "status", sortBy: "updated" } },
];

export function addViews(world: World): void {
  const { rows, random, workspaceId, people } = world;
  VIEWS.forEach(({ display, ...view }, i) => {
    const createdAt = ago(world, 84 - i * 3);
    rows.savedViews.push({
      ...view,
      id: random.id("view", createdAt),
      workspaceId,
      ownerId: people.owner.id,
      display: { ...DEFAULT_VIEW_DISPLAY, ...display },
      createdAt,
      updatedAt: createdAt,
    });
  });
}

/** Rules, and what they did since they were made: every run below follows from something else in the seed. */
export function addAutomations(world: World): void {
  const { rows, people, agents } = world;
  const plans = new Map([...world.customers.values()].map((customer) => [customer.id, customer.plan]));

  const tradeBug = addRule(world, {
    name: "Bug report from a Trade Plus customer",
    age: 62,
    trigger: "feedback.created",
    conditions: [
      { field: "feedback.kind", op: "is", value: "bug" },
      { field: "customer.plan", op: "is", value: "Trade Plus" },
    ],
    actions: [
      { type: "notify", userIds: [people.hana.id, people.leila.id], message: "Answer first, investigate second." },
    ],
  });
  for (const item of rows.feedback)
    if (item.kind === "bug" && item.customerId && plans.get(item.customerId) === "Trade Plus")
      tradeBug(item.createdAt as Date, { type: "feedback", id: item.id });

  const failed = addRule(world, {
    name: "A run did not finish",
    age: 60,
    trigger: "execution.failed",
    conditions: [],
    actions: [
      { type: "notify", userIds: [people.owner.id], message: "Read why it stopped before you start another one." },
    ],
  });
  for (const run of rows.executions)
    if (run.state === "failed") failed(run.finishedAt as Date, { type: "execution", id: run.id }, run.issueId);

  const merged = addRule(world, {
    name: "Tell support about merged fixes",
    age: 52,
    trigger: "pull_request.merged",
    conditions: [{ field: "issue.feedbackCount", op: "gt", value: 0 }],
    actions: [
      {
        type: "notify",
        userIds: [people.hana.id],
        message: "Customers wrote about this. Let them know once it is live.",
      },
    ],
  });
  for (const pull of rows.pullRequests) {
    const reports = rows.feedback.filter((item) => item.issueId === pull.issueId && item.createdAt && pull.mergedAt);
    if (reports.some((item) => (item.createdAt as Date) < (pull.mergedAt as Date)))
      merged(pull.mergedAt as Date, { type: "pull_request", id: pull.id }, pull.issueId);
  }

  addRule(world, {
    name: "Start Claude Code on small accessibility bugs",
    age: 27,
    enabled: false,
    trigger: "issue.created",
    conditions: [
      { field: "issue.type", op: "is", value: "bug" },
      { field: "issue.labelIds", op: "contains", value: world.labelIds.accessibility },
      { field: "issue.priority", op: "in", value: ["medium", "low"] },
    ],
    actions: [{ type: "dispatch_agent", agentId: agents.claude.id, environment: "local" }],
  });
}

interface Rule {
  name: string;
  /** Days ago when it was made. */
  age: number;
  enabled?: false;
  trigger: string;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
}
type Subject = { type: "feedback" | "execution" | "pull_request"; id: string };

/** Stores a rule and returns a function that records one time it applied. */
function addRule(world: World, { age, name, ...rule }: Rule) {
  const { rows, random, workspaceId, people } = world;
  const createdAt = ago(world, age);
  const row: Row<"automations"> = {
    ...rule,
    id: random.id("automation", createdAt),
    workspaceId,
    name,
    runCount: 0,
    createdBy: people.owner.id,
    createdAt,
    updatedAt: createdAt,
  };
  rows.automations.push(row);
  return (happenedAt: Date, subject: Subject, issueId?: string | null): void => {
    const [action] = rule.actions;
    if (happenedAt < createdAt || action?.type !== "notify") return;
    const at = later(happenedAt, 1000);
    const people = action.userIds.length;
    rows.automationRuns.push({
      id: random.id("automationRun", at),
      workspaceId,
      automationId: row.id,
      status: "succeeded",
      subjectType: subject.type,
      subjectId: subject.id,
      detail: `Notified ${people === 1 ? "1 person" : `${people} people`}.`,
      createdAt: at,
    });
    row.runCount = (row.runCount ?? 0) + 1;
    if (!row.lastRunAt || at > row.lastRunAt) row.lastRunAt = at;
    addNotification(world, at, { type: "automation", id: row.id, name }, action.userIds, {
      kind: "system",
      title: name,
      body: action.message,
      subject: issueId ? { type: "issue", id: issueId } : subject,
    });
  };
}
