import {
  type Actor,
  excerpt,
  formatReference,
  type Notification,
  type ObjectRef,
  type ObjectType,
  plainText,
} from "@helix/contracts";
import { mentionedUsers } from "../../services/references.ts";
import { DOCUMENTS } from "./documents.ts";
import type { IssueSeed } from "./issues.ts";
import type { AgentKey, LabelName, PersonKey, ProjectKey } from "./people.ts";
import type { Random } from "./random.ts";
import type { Row, Rows } from "./rows.ts";
import type { RunSeed } from "./run-seed.ts";

const DAY = 24 * 60 * 60 * 1000;
export const MINUTE = 60_000;

export type Person = Actor & { id: string };

export interface DemoIssue {
  seed: IssueSeed;
  projectId: string;
  row: Row<"issues"> & { createdAt: Date; updatedAt: Date };
  /** When it was resolved or closed, oldest first. All but the last were reopened. */
  settledAt: Date[];
  runs: DemoRun[];
}

export interface DemoRun {
  seed: RunSeed;
  issue: DemoIssue;
  row: Row<"executions"> & { createdAt: Date };
  /** The run on the same issue that this one follows up. */
  previous: DemoRun | null;
  files: Row<"changedFiles">["file"][];
  readyAt: Date | null;
}

export interface World {
  now: Date;
  random: Random;
  workspaceId: string;
  publicUrl: string;
  rows: Rows;
  people: Record<PersonKey, Person>;
  projects: Record<ProjectKey, { id: string; repositoryId: string; applicationId: string }>;
  stagingId: string;
  labelIds: Record<LabelName, string>;
  agents: Record<AgentKey, Person>;
  runners: Record<"local" | "cloud", Person & { lastSeenAt: Date }>;
  /** By name. */
  customers: Map<string, Row<"customers">>;
  /** By slug. */
  issues: Map<string, DemoIssue>;
  documentIds: Map<string, string>;
}

export const ago = (world: Pick<World, "now">, days: number) => new Date(world.now.getTime() - days * DAY);
export const later = (time: Date, ms: number) => new Date(time.getTime() + ms);
/** The earliest of the times that is not before `from`, and never in the future. */
export const between = (world: World, from: Date, time: Date) =>
  new Date(Math.min(world.now.getTime(), Math.max(from.getTime(), time.getTime())));

export function issueOf(world: World, slug: string): DemoIssue {
  const issue = world.issues.get(slug);
  if (!issue) throw new Error(`There is no issue called ${slug}`);
  return issue;
}

/** Moves the issue's last change forward. */
export function touch(issue: DemoIssue, at: Date): void {
  if (at > issue.row.updatedAt) issue.row.updatedAt = at;
}

/** Replaces `{{slug}}`, `{{@person}}`, `{{doc:slug}}` and `{{run:slug}}` with the references the editor writes. */
export function render(world: World, text: string): string {
  return text.replace(/\{\{(@|doc:|run:)?([\w-]+)\}\}/g, (_mark, kind: string | undefined, name: string) => {
    if (kind === "@") {
      const person = world.people[name as PersonKey];
      return formatReference({ type: "user", id: person.id }, `@${person.name.split(" ")[0]}`);
    }
    if (kind === "doc:") {
      const document = DOCUMENTS.find(({ slug }) => slug === name);
      const id = world.documentIds.get(name);
      if (!document || !id) throw new Error(`There is no document called ${name}`);
      return formatReference({ type: "document", id }, document.title);
    }
    const issue = issueOf(world, name);
    if (kind !== "run:") return formatReference({ type: "issue", id: issue.row.id }, issue.row.identifier);
    const run = issue.runs.at(-1);
    if (!run) throw new Error(`There is no execution on ${name}`);
    return formatReference({ type: "execution", id: run.row.id }, `Run ${run.row.number}`);
  });
}

/* What Write does for the running app, at a time of our choosing. */

export function addActivity(
  world: World,
  at: Date,
  actor: Actor,
  subject: ObjectRef,
  projectId: string | null,
  verb: string,
  data: Record<string, unknown> = {},
): void {
  world.rows.activity.push({
    id: world.random.id("activity", at),
    workspaceId: world.workspaceId,
    subjectType: subject.type,
    subjectId: subject.id,
    projectId,
    actor,
    verb,
    data,
    createdAt: at,
  });
}

export function addAudit(
  world: World,
  at: Date,
  actor: Actor,
  action: string,
  target: { type: string; id: string },
  data: Record<string, unknown> = {},
): void {
  const { rows, random, workspaceId } = world;
  rows.auditLog.push({
    id: random.id("audit", at),
    workspaceId,
    actor,
    action,
    targetType: target.type,
    targetId: target.id,
    data,
    createdAt: at,
  });
}

/** People have read what is older than a day and a half, and put away what is older than three weeks. */
export function addNotification(
  world: World,
  at: Date,
  actor: Actor,
  to: (string | null | undefined)[],
  entry: { kind: Notification["kind"]; title: string; body: string; subject: ObjectRef },
): void {
  const { rows, random, workspaceId } = world;
  for (const userId of new Set(to)) {
    if (!userId || userId === actor.id) continue;
    const readAt = at < ago(world, 1.5) ? later(at, random.between(4, 600) * MINUTE) : null;
    rows.notifications.push({
      id: random.id("notification", at),
      workspaceId,
      userId,
      kind: entry.kind,
      title: entry.title,
      body: entry.body,
      subjectType: entry.subject.type,
      subjectId: entry.subject.id,
      actor,
      readAt,
      archivedAt: readAt && at < ago(world, 21) ? readAt : null,
      createdAt: at,
    });
  }
}

export function addToSearch(
  world: World,
  updatedAt: Date,
  entry: { type: ObjectType; id: string; title: string; body: string; parent?: ObjectRef },
): void {
  world.rows.searchDocuments.push({
    workspaceId: world.workspaceId,
    type: entry.type,
    id: entry.id,
    parentType: entry.parent?.type ?? null,
    parentId: entry.parent?.id ?? null,
    title: entry.title,
    body: entry.body,
    updatedAt,
  });
}

/** Stores a comment with everything that follows from it, except the issue's counter, which is computed at the end. */
export function addComment(
  world: World,
  at: Date,
  author: Person,
  subject: { type: "issue" | "execution" | "document"; id: string; title: string; projectId: string | null },
  text: string,
  options: { watchers: (string | null | undefined)[]; anchor?: Row<"comments">["anchor"]; resolvedAt?: Date | null },
): void {
  const { rows, random, workspaceId } = world;
  const target: ObjectRef = { type: subject.type, id: subject.id };
  const body = render(world, text);
  const id = random.id("comment", at);
  const earlier = rows.comments.filter((row) => row.subjectId === subject.id).map((row) => row.author.id);
  rows.comments.push({
    id,
    workspaceId,
    subjectType: subject.type,
    subjectId: subject.id,
    author,
    body,
    anchor: options.anchor ?? null,
    resolvedAt: options.resolvedAt ?? null,
    createdAt: at,
    updatedAt: options.resolvedAt ?? at,
  });
  const mentioned = mentionedUsers(body);
  addNotification(world, at, author, mentioned, {
    kind: "mention",
    title: `${author.name} mentioned you on ${subject.title}`,
    body: excerpt(body),
    subject: target,
  });
  const others = [...options.watchers, ...earlier].filter((userId) => !mentioned.includes(userId ?? ""));
  addNotification(world, at, author, others, {
    kind: "comment",
    title: `${author.name} commented on ${subject.title}`,
    body: excerpt(body),
    subject: target,
  });
  addActivity(world, at, author, target, subject.projectId, "comment.added", { commentId: id });
  addToSearch(world, at, { type: subject.type, id, title: author.name, body: plainText(body), parent: target });
}
