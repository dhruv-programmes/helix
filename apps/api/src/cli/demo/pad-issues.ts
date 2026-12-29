import type { Priority } from "@helix/contracts";
import { ago, type World } from "./world.ts";

const WHAT = [
  "Order export",
  "Password reset email",
  "Delivery estimate",
  "Product filter",
  "Invoice download",
  "Stock counter",
  "Address form",
  "Gift card balance",
  "Search suggestions",
  "Returns page",
  "Currency switch",
  "Session timeout",
];
const HOW = [
  "fails without a message",
  "shows yesterday's value",
  "is slow with many rows",
  "loses input on a phone",
  "ignores the selected language",
  "sends the same request twice",
  "breaks after going back",
  "rounds the wrong way",
];
const WHERE = [
  "in Safari",
  "for guest accounts",
  "after midnight",
  "on the staging site",
  "with a long name",
  "at checkout",
];
const PRIORITIES: Priority[] = ["urgent", "high", "medium", "medium", "low", "low", "none"];

/** Older, plain issues without a story behind them. Speed is measured in a workspace that has thousands. */
export function padIssues(world: World, count: number): void {
  const { rows, random, workspaceId, people } = world;
  const team = Object.values(people);
  const numbers = new Map(rows.projects.map((project) => [project.id, 0]));
  for (const issue of rows.issues)
    numbers.set(issue.projectId, Math.max(numbers.get(issue.projectId) ?? 0, issue.number));
  for (let i = 0; i < count; i++) {
    const project = random.pick(rows.projects);
    const number = (numbers.get(project.id) ?? 0) + 1;
    numbers.set(project.id, number);
    const createdAt = ago(world, random.between(100, 700));
    const done = random.next() < 0.8;
    const resolvedAt = done ? new Date(createdAt.getTime() + random.between(1, 90) * 24 * 3600_000) : null;
    const status = done ? "resolved" : random.pick(["backlog", "backlog", "todo"] as const);
    const id = random.id("issue", createdAt);
    const title = `${random.pick(WHAT)} ${random.pick(HOW)} ${random.pick(WHERE)}`;
    rows.issues.push({
      id,
      workspaceId,
      projectId: project.id,
      number,
      identifier: `${project.key}-${number}`,
      title,
      description: `${title}. Seen more than once.`,
      excerpt: `${title}. Seen more than once.`,
      type: "bug",
      status,
      priority: random.pick(PRIORITIES),
      reporter: random.pick(team),
      assigneeId: random.next() < 0.6 ? random.pick(team).id : null,
      labelIds: random.sample(Object.values(world.labelIds), random.int(0, 2)),
      sortOrder: number,
      createdAt,
      updatedAt: resolvedAt ?? createdAt,
      resolvedAt,
    });
    const move = { workspaceId, issueId: id, projectId: project.id };
    rows.issueTransitions.push({ ...move, fromStatus: null, toStatus: done ? "todo" : status, at: createdAt });
    if (resolvedAt) rows.issueTransitions.push({ ...move, fromStatus: "todo", toStatus: "resolved", at: resolvedAt });
  }
}
