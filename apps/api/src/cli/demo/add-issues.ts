import {
  excerpt,
  ISSUE_STATUS_LABEL,
  type IssueStatus,
  type ObjectRef,
  parseReferences,
  plainText,
} from "@helix/contracts";
import { DOCUMENT_COMMENTS, ISSUE_COMMENTS } from "./conversations.ts";
import { ISSUES } from "./issues.ts";
import { PROJECTS } from "./people.ts";
import {
  addActivity,
  addComment,
  addNotification,
  addToSearch,
  ago,
  type DemoIssue,
  issueOf,
  later,
  MINUTE,
  type Person,
  render,
  touch,
  type World,
} from "./world.ts";

const HOUR = 60 * MINUTE;

/** Gives every issue its id and number, so that everything else can refer to it. Texts are filled in afterwards. */
export function prepareIssues(world: World): void {
  const { random, workspaceId, people, projects, labelIds } = world;
  const numbers = new Map<string, number>();
  for (const seed of [...ISSUES].sort((a, b) => b.age - a.age)) {
    const number = (numbers.get(seed.project) ?? 0) + 1;
    numbers.set(seed.project, number);
    const createdAt = ago(world, seed.age);
    const settled = seed.status === "resolved" || seed.status === "closed";
    const settledAt = [...(seed.reopened ?? []).map(([fixed]) => fixed), ...(settled ? [seed.done ?? 0] : [])];
    const due = seed.due === undefined ? null : ago(world, -seed.due);
    due?.setUTCHours(0, 0, 0, 0);
    world.issues.set(seed.slug, {
      seed,
      projectId: projects[seed.project].id,
      settledAt: settledAt.map((days) => ago(world, days)),
      runs: [],
      row: {
        id: random.id("issue", createdAt),
        workspaceId,
        projectId: projects[seed.project].id,
        number,
        identifier: `${seed.project}-${number}`,
        title: seed.title,
        type: seed.type ?? "bug",
        status: seed.status,
        closedReason: seed.reason ?? null,
        priority: seed.priority,
        severity: seed.severity ?? null,
        reporter: seed.by === "customer" ? { type: "customer", id: null, name: "Anonymous customer" } : people[seed.by],
        assigneeId: seed.to ? people[seed.to].id : null,
        labelIds: (seed.labels ?? []).map((name) => labelIds[name]),
        environment: seed.environment ?? null,
        dueDate: due,
        sortOrder: -createdAt.getTime(),
        reopenedCount: seed.reopened?.length ?? 0,
        createdAt,
        updatedAt: createdAt,
        resolvedAt: settled ? ago(world, seed.done ?? 0) : null,
      },
    });
  }
  for (const { seed, row } of world.issues.values()) {
    row.description = render(world, seed.body);
    row.excerpt = excerpt(row.description);
    if (seed.parent) row.parentId = issueOf(world, seed.parent).row.id;
    if (seed.duplicateOf) row.duplicateOfId = issueOf(world, seed.duplicateOf).row.id;
  }
}

interface Move {
  to: IssueStatus;
  at: Date;
  by: Person;
}

/** Writes how each issue got to its status. Runs come first, because they explain when work started and was reviewed. */
export function addHistory(world: World): void {
  const { rows, workspaceId, people } = world;
  for (const issue of world.issues.values()) {
    const { seed, row, projectId } = issue;
    const subject = { type: "issue", id: row.id } as const;
    addToSearch(world, row.createdAt, {
      type: "issue",
      id: row.id,
      title: `${row.identifier} ${row.title}`,
      body: plainText(row.description ?? ""),
    });
    const creator = seed.by === "customer" ? people.hana : people[seed.by];
    addActivity(world, row.createdAt, creator, subject, projectId, "issue.created", { title: row.title });

    let status: IssueStatus | null = null;
    for (const { to, at, by } of movesOf(world, issue)) {
      rows.issueTransitions.push({ workspaceId, issueId: row.id, projectId, fromStatus: status, toStatus: to, at });
      if (status !== null) {
        const reason = to === "closed" ? row.closedReason : null;
        addActivity(world, at, by, subject, projectId, "issue.status_changed", { from: status, to, reason });
        addNotification(world, at, by, [row.assigneeId, row.reporter.type === "user" ? row.reporter.id : null], {
          kind: "status",
          title: `${row.identifier} moved to ${ISSUE_STATUS_LABEL[to]}`,
          body: row.title,
          subject,
        });
      }
      // What a customer sends in has no priority and nobody's name on it until it leaves triage.
      if (status === "triage" && seed.by === "customer") {
        const changes = {
          priority: { from: "none", to: row.priority },
          ...(row.assigneeId ? { assigneeId: { from: null, to: row.assigneeId } } : {}),
        };
        addActivity(world, at, by, subject, projectId, "issue.updated", { changes });
        assign(world, issue, at, by);
      } else if (status === null && seed.by !== "customer") assign(world, issue, at, by);
      status = to;
      touch(issue, at);
    }
    rows.issues.push(row);
  }
}

const assign = (world: World, { row }: DemoIssue, at: Date, by: Person) =>
  addNotification(world, at, by, [row.assigneeId], {
    kind: "assigned",
    title: `${row.identifier} was assigned to you`,
    body: row.title,
    subject: { type: "issue", id: row.id },
  });

function movesOf(world: World, issue: DemoIssue): Move[] {
  const { seed, row } = issue;
  const { people } = world;
  const owner = people[seed.to ?? PROJECTS[seed.project].lead];
  const creator = seed.by === "customer" ? people.hana : people[seed.by];
  const reopened = (seed.reopened ?? []).map(([, back]) => ago(world, back));
  const moves: Move[] = [];
  const starts = [row.createdAt, ...reopened];
  starts.forEach((start, i) => {
    const last = i === starts.length - 1;
    const target = last ? seed.status : "resolved";
    const first = i > 0 ? "todo" : firstStatus(seed.by === "customer", target);
    moves.push({ to: first, at: start, by: i > 0 ? people.hana : creator });
    const path = PATHS[target].slice(PATHS[target].indexOf(first) + 1);
    const times = timesOf(world, issue, path, start, issue.settledAt[i] ?? null);
    path.forEach((to, step) => {
      const triaged = first === "triage" && step === 0 && seed.by === "customer";
      moves.push({ to, at: times[step] as Date, by: triaged ? people.hana : owner });
    });
  });
  return moves;
}

/** Everything on the way to a status, after triage. */
const PATHS: Record<IssueStatus, IssueStatus[]> = {
  triage: ["triage"],
  backlog: ["backlog"],
  todo: ["todo"],
  in_progress: ["todo", "in_progress"],
  in_review: ["todo", "in_progress", "in_review"],
  resolved: ["todo", "in_progress", "in_review", "resolved"],
  closed: ["closed"],
};

function firstStatus(fromCustomer: boolean, target: IssueStatus): IssueStatus {
  if (fromCustomer || target === "closed") return "triage";
  return target === "triage" || target === "backlog" ? target : "todo";
}

/** When an issue took each step between `start` and its resolution, or now. Always in order. */
function timesOf(world: World, issue: DemoIssue, path: IssueStatus[], start: Date, settledAt: Date | null): Date[] {
  const { random, now } = world;
  const from = start.getTime();
  const until = (settledAt ?? later(now, -5 * MINUTE)).getTime();
  const span = until - from;
  const runs = issue.runs.filter(({ row }) => row.createdAt > start && row.createdAt.getTime() < until);
  const started = runs[0]?.row.createdAt.getTime();
  const ready = runs.findLast((run) => run.readyAt)?.readyAt?.getTime();
  const wished = path.map((to) => {
    switch (to) {
      case "in_progress":
        return started
          ? started - 3 * MINUTE
          : until - Math.min(span * random.between(0.35, 0.7), random.between(8, 90) * HOUR);
      case "in_review":
        return ready
          ? ready + random.between(5, 40) * MINUTE
          : until - Math.min(span * 0.2, random.between(2, 20) * HOUR);
      case "resolved":
      case "closed":
        return until;
      default:
        return from + Math.min(span * 0.3, random.between(0.5, 26) * HOUR);
    }
  });
  // Later steps win: an earlier one moves forward when it would come after them.
  for (let i = wished.length - 2; i >= 0; i--)
    wished[i] = Math.min(wished[i] as number, (wished[i + 1] as number) - MINUTE);
  let previous = from;
  return wished.map((time) => {
    previous = Math.max(time, previous + 1000);
    return new Date(previous);
  });
}

/* ───────────── Conversations and links ───────────── */

export function addConversations(world: World): void {
  const { people } = world;
  const byAge = <T extends [string, string, number, string]>(comments: T[]) =>
    [...comments].sort(([, , a], [, , b]) => b - a);
  for (const [slug, by, age, text] of byAge(ISSUE_COMMENTS)) {
    const issue = issueOf(world, slug);
    const { row, projectId } = issue;
    const at = ago(world, age);
    addComment(
      world,
      at,
      people[by],
      { type: "issue", id: row.id, title: `${row.identifier} ${row.title}`, projectId },
      text,
      { watchers: [row.assigneeId, row.reporter.type === "user" ? row.reporter.id : null] },
    );
    touch(issue, at);
  }
  for (const [slug, by, age, text] of byAge(DOCUMENT_COMMENTS)) {
    const document = world.rows.documents.find((row) => row.id === world.documentIds.get(slug));
    if (!document) throw new Error(`There is no document called ${slug}`);
    addComment(
      world,
      ago(world, age),
      people[by],
      { type: "document", id: document.id, title: document.title ?? "", projectId: document.projectId ?? null },
      text,
      { watchers: [document.updatedBy.id] },
    );
  }
}

/** Object types that a text can link to, as in services/references.ts. */
const LINKABLE = new Set([
  "issue",
  "project",
  "document",
  "feedback",
  "customer",
  "execution",
  "pull_request",
  "agent",
]);

/** Links made by people, and those that follow from what texts mention. */
export function addLinks(world: World): void {
  const { rows, random, workspaceId, people } = world;
  const seen = new Set<string>();
  const link = (kind: string, source: ObjectRef, target: ObjectRef, at: Date): string | null => {
    const key = [kind, source.type, source.id, target.type, target.id].join("/");
    if (seen.has(key)) return null;
    seen.add(key);
    const id = random.id("link", at);
    rows.links.push({
      id,
      workspaceId,
      sourceType: source.type,
      sourceId: source.id,
      targetType: target.type,
      targetId: target.id,
      kind,
      createdAt: at,
    });
    return id;
  };

  for (const issue of world.issues.values())
    for (const [kind, slug] of issue.seed.links ?? []) {
      const other = issueOf(world, slug);
      // "Relates" has no direction, so it is stored one way round only.
      const flipped = kind === "relates" && issue.row.id > other.row.id;
      const [source, target] = flipped ? [other, issue] : [issue, other];
      const newer = Math.max(issue.row.createdAt.getTime(), other.row.createdAt.getTime());
      const at = new Date(Math.min(newer + random.between(5, 300) * MINUTE, world.now.getTime()));
      const linkId = link(kind, refOf(source), refOf(target), at);
      if (!linkId) continue;
      const by = people[issue.seed.to ?? "hana"];
      for (const [end, far, direction] of [
        [source, target, "outgoing"],
        [target, source, "incoming"],
      ] as const) {
        addActivity(world, at, by, refOf(end), end.projectId, "link.added", {
          linkId,
          kind,
          direction,
          other: { ...refOf(far), title: `${far.row.identifier} ${far.row.title}` },
        });
        touch(end, at);
      }
    }

  const texts: { source: ObjectRef; text: string; at: Date }[] = [
    ...rows.issues.map((row) => ({
      source: { type: "issue" as const, id: row.id },
      text: row.description ?? "",
      at: row.createdAt as Date,
    })),
    ...rows.documents.map((row) => ({
      source: { type: "document" as const, id: row.id },
      text: row.body ?? "",
      at: row.updatedAt as Date,
    })),
    ...rows.comments.map((row) => ({
      source: { type: row.subjectType as ObjectRef["type"], id: row.subjectId },
      text: row.body,
      at: row.createdAt as Date,
    })),
  ];
  for (const { source, text, at } of texts)
    for (const target of parseReferences(text).refs)
      if (LINKABLE.has(target.type) && target.id !== source.id) link("mentions", source, target, at);
}

const refOf = ({ row }: DemoIssue): ObjectRef => ({ type: "issue", id: row.id });
