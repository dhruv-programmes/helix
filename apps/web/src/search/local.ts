import {
  AGENT_KIND_LABEL,
  isActiveExecution,
  isOpenStatus,
  type ObjectType,
  type SyncCollection,
  type SyncEntity,
} from "@helix/contracts";
import { type SearchDoc, SearchIndex } from "@helix/search";
import { COLLECTION_OF, type StoredType } from "@/data/objects.ts";
import { store } from "@/data/store.ts";

/**
 * The search index over everything in memory. It is filled when the workspace loads, then follows single changes, so
 * a search never waits for indexing and never misses what is already on screen.
 */
export const index = new SearchIndex();

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
const words = (...values: (string | null | undefined)[]) => values.filter((value): value is string => Boolean(value));
const project = (id: string | null) => store.get("projects", id);

type Describe = {
  [C in SyncCollection]?: {
    type: StoredType;
    doc: (row: SyncEntity<C>) => Omit<SearchDoc, "key" | "type" | "id"> | null;
  };
};
const DESCRIBE: Describe = {
  issues: {
    type: "issue",
    doc: (issue) => ({
      title: issue.title,
      text: issue.excerpt,
      keywords: words(
        issue.identifier,
        project(issue.projectId)?.name,
        ...issue.labelIds.map((id) => store.get("labels", id)?.name),
      ),
      projectId: issue.projectId,
      updatedAt: time(issue.updatedAt),
      weight: isOpenStatus(issue.status)
        ? issue.priority === "urgent"
          ? 1
          : issue.priority === "high"
            ? 0.85
            : 0.7
        : 0.25,
    }),
  },
  projects: {
    type: "project",
    doc: (row) => ({
      title: row.name,
      text: row.description,
      keywords: [row.key],
      projectId: row.id,
      updatedAt: time(row.updatedAt),
      weight: row.archivedAt ? 0.2 : 1,
    }),
  },
  users: { type: "user", doc: (row) => ({ title: row.name, keywords: [row.email], weight: row.active ? 0.8 : 0.1 }) },
  customers: {
    type: "customer",
    doc: (row) => ({
      title: row.name,
      keywords: words(row.company, row.email, row.plan, row.externalId),
      updatedAt: time(row.lastSeenAt),
      weight: 0.6,
    }),
  },
  feedback: {
    type: "feedback",
    doc: (row) => ({
      title: row.title,
      text: row.excerpt,
      keywords: words(store.get("customers", row.customerId)?.name),
      projectId: row.projectId,
      updatedAt: time(row.createdAt),
      weight: row.status === "new" ? 0.6 : 0.3,
    }),
  },
  agents: {
    type: "agent",
    doc: (row) => ({
      title: row.name,
      keywords: words(AGENT_KIND_LABEL[row.kind], row.model),
      weight: row.enabled ? 0.8 : 0.2,
    }),
  },
  runners: {
    type: "runner",
    doc: (row) => ({ title: row.name, keywords: words(row.platform, row.environment), weight: 0.4 }),
  },
  executions: {
    type: "execution",
    doc: (run) => {
      const issue = store.get("issues", run.issueId);
      return {
        title: `Run ${run.number} ${issue?.title ?? ""}`.trim(),
        keywords: words(issue?.identifier, store.get("agents", run.agentId)?.name, run.headBranch),
        projectId: run.projectId,
        updatedAt: time(run.updatedAt),
        weight: isActiveExecution(run.state) || run.state === "ready" ? 0.8 : 0.3,
      };
    },
  },
  pullRequests: {
    type: "pull_request",
    doc: (pr) => ({
      title: pr.title,
      keywords: words(`#${pr.number}`, pr.headBranch, store.get("repositories", pr.repositoryId)?.name),
      projectId: pr.projectId,
      updatedAt: time(pr.updatedAt),
      weight: pr.state === "open" ? 0.8 : 0.3,
    }),
  },
  documents: {
    type: "document",
    doc: (row) =>
      row.archivedAt
        ? null
        : {
            title: row.title || "Untitled",
            text: row.excerpt,
            projectId: row.projectId,
            updatedAt: time(row.updatedAt),
            weight: 0.6,
          },
  },
  integrations: { type: "integration", doc: (row) => ({ title: row.name, keywords: [row.kind], weight: 0.5 }) },
  automations: {
    type: "automation",
    doc: (row) => ({ title: row.name, projectId: row.projectId, weight: row.enabled ? 0.6 : 0.3 }),
  },
  applications: {
    type: "application",
    doc: (row) => ({ title: row.name, keywords: [row.environment], projectId: row.projectId, weight: 0.5 }),
  },
  repositories: {
    type: "repository",
    doc: (row) => ({ title: row.name, keywords: words(row.location), projectId: row.projectId, weight: 0.6 }),
  },
  labels: { type: "label", doc: (row) => ({ title: row.name, weight: 0.3 }) },
  views: { type: "view", doc: (row) => ({ title: row.name, text: row.query, weight: 0.7 }) },
  errorGroups: {
    type: "error_group",
    doc: (row) => ({
      title: row.title,
      text: row.culprit ?? "",
      projectId: row.projectId,
      updatedAt: time(row.lastSeenAt),
      weight: row.ignoredAt ? 0.1 : 0.5,
    }),
  },
};

function put(collection: SyncCollection, id: string): void {
  const entry = DESCRIBE[collection];
  if (!entry) return;
  const key = `${entry.type}:${id}`;
  const row = store.get(collection, id);
  const doc = row && (entry.doc as (row: unknown) => Omit<SearchDoc, "key" | "type" | "id"> | null)(row);
  if (doc) index.upsert({ ...doc, key, type: entry.type, id });
  else index.remove(key);
}

/** Builds in slices of a few milliseconds, so a large workspace does not block the first interaction. */
let building: ReturnType<typeof setTimeout> | undefined;
let pending: [SyncCollection, string][] = [];
export const isIndexing = () => pending.length > 0;
function work(budget: number): void {
  const until = performance.now() + budget;
  let next = pending.pop();
  while (next) {
    put(next[0], next[1]);
    if (performance.now() > until) break;
    next = pending.pop();
  }
  building = pending.length > 0 ? setTimeout(() => work(8), 0) : undefined;
}
/** Someone is searching before the index is complete: finish it now. */
export function finishIndexing(): void {
  clearTimeout(building);
  work(Number.POSITIVE_INFINITY);
}
export function startIndexing(): () => void {
  const rebuild = () => {
    index.clear();
    clearTimeout(building);
    // Popped from the end, so what people search for most is ready first.
    pending = (Object.keys(DESCRIBE) as SyncCollection[])
      .reverse()
      .flatMap((collection) => store.all(collection).map((row) => [collection, row.id] as [SyncCollection, string]));
    work(8);
  };
  rebuild();
  const stop = store.onChange((collection, ids) => {
    if (ids.length > 500) return rebuild();
    for (const id of ids) put(collection, id);
  });
  return () => {
    stop();
    clearTimeout(building);
    pending = [];
    index.clear();
  };
}
export const SEARCHABLE = Object.keys(COLLECTION_OF) as ObjectType[];
