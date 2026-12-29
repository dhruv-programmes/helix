import type { ObjectRef, ObjectType, SyncCollection, SyncEntity } from "@helix/contracts";
import { useDerived } from "./hooks.ts";
import { store } from "./store.ts";

/** Objects held in memory, by type. Commits, files and recordings are not: they need a request. */
export const COLLECTION_OF = {
  issue: "issues",
  project: "projects",
  user: "users",
  customer: "customers",
  feedback: "feedback",
  agent: "agents",
  runner: "runners",
  execution: "executions",
  pull_request: "pullRequests",
  document: "documents",
  integration: "integrations",
  automation: "automations",
  application: "applications",
  repository: "repositories",
  label: "labels",
  view: "views",
  error_group: "errorGroups",
} as const satisfies Partial<Record<ObjectType, SyncCollection>>;
export type StoredType = keyof typeof COLLECTION_OF;
export type EntityOf<T extends StoredType> = SyncEntity<(typeof COLLECTION_OF)[T]>;

export const isStored = (type: ObjectType): type is StoredType => type in COLLECTION_OF;
export const collectionOf = (type: ObjectType): SyncCollection | null => (isStored(type) ? COLLECTION_OF[type] : null);

export const refKey = (ref: ObjectRef) => `${ref.type}:${ref.id}`;
export function parseRef(value: string | null | undefined): ObjectRef | null {
  const at = value?.indexOf(":") ?? -1;
  return value && at > 0 ? { type: value.slice(0, at) as ObjectType, id: value.slice(at + 1) } : null;
}

export const OBJECT_LABEL: Record<ObjectType, { one: string; many: string }> = {
  issue: { one: "Issue", many: "Issues" },
  project: { one: "Project", many: "Projects" },
  user: { one: "Person", many: "People" },
  customer: { one: "Customer", many: "Customers" },
  feedback: { one: "Feedback", many: "Feedback" },
  agent: { one: "Agent", many: "Agents" },
  runner: { one: "Runner", many: "Runners" },
  execution: { one: "Run", many: "Runs" },
  pull_request: { one: "Pull request", many: "Pull requests" },
  commit: { one: "Commit", many: "Commits" },
  file: { one: "File", many: "Files" },
  document: { one: "Document", many: "Documents" },
  integration: { one: "Integration", many: "Integrations" },
  automation: { one: "Automation", many: "Automations" },
  application: { one: "Application", many: "Applications" },
  repository: { one: "Repository", many: "Repositories" },
  label: { one: "Label", many: "Labels" },
  view: { one: "View", many: "Views" },
  recording: { one: "Recording", many: "Recordings" },
  error_group: { one: "Error", many: "Errors" },
};

const row = <T extends StoredType>(type: T, id: string) =>
  store.get(COLLECTION_OF[type], id) as EntityOf<T> | undefined;

/** Where an object lives. Issues and projects use their readable keys, so addresses can be read and typed. */
export function hrefFor(ref: ObjectRef): string {
  switch (ref.type) {
    case "issue":
      return `/issues/${row("issue", ref.id)?.identifier ?? ref.id}`;
    case "project":
      return `/projects/${row("project", ref.id)?.key ?? ref.id}`;
    case "user":
      return `/issues?q=${encodeURIComponent(`is:open assignee:${mention(row("user", ref.id)?.name ?? ref.id)}`)}`;
    case "customer":
      return `/customers/${ref.id}`;
    case "feedback":
      return `/feedback/${ref.id}`;
    case "agent":
      return `/agents/${ref.id}`;
    case "runner":
      return "/agents?tab=runners";
    case "execution":
      return `/executions/${ref.id}`;
    case "pull_request":
      return `/development/${ref.id}`;
    // "<execution or pull request id>/<sha or path>"
    case "commit":
    case "file": {
      const [owner = "", ...rest] = ref.id.split("/");
      const base = owner.startsWith("pul_") ? `/development/${owner}` : `/executions/${owner}`;
      return `${base}?tab=changes&${ref.type}=${encodeURIComponent(rest.join("/"))}`;
    }
    case "document":
      return `/knowledge/${ref.id}`;
    case "integration":
      return `/integrations?show=${row("integration", ref.id)?.kind ?? ""}`;
    case "automation":
      return `/automations/${ref.id}`;
    case "application": {
      const app = row("application", ref.id);
      return app ? `${hrefFor({ type: "project", id: app.projectId })}?tab=applications` : "/projects";
    }
    case "repository": {
      const repo = row("repository", ref.id);
      return repo ? `${hrefFor({ type: "project", id: repo.projectId })}?tab=repositories` : "/development";
    }
    case "label":
      return `/issues?q=${encodeURIComponent(`is:open label:${mention(row("label", ref.id)?.name ?? "")}`)}`;
    case "view":
      return `/views/${ref.id}`;
    case "recording":
      return `/recordings/${ref.id}`;
    case "error_group":
      return `/errors/${ref.id}`;
  }
}
const mention = (value: string) => (/\s/.test(value) ? `"${value}"` : value);

/** A name for any object, from memory. */
export function titleOf(ref: ObjectRef): string | null {
  switch (ref.type) {
    case "issue":
    case "feedback":
    case "document":
    case "error_group":
      return row(ref.type, ref.id)?.title ?? null;
    case "pull_request": {
      const pr = row("pull_request", ref.id);
      return pr ? `#${pr.number} ${pr.title}` : null;
    }
    case "execution": {
      const execution = row("execution", ref.id);
      return execution ? `Run ${execution.number}` : null;
    }
    case "commit":
    case "file":
      return ref.id.split("/").slice(1).join("/") || null;
    case "recording":
      return "Session recording";
    default:
      return row(ref.type, ref.id)?.name ?? null;
  }
}
/** The same, for rendering: follows renames. */
export function useTitle(ref: ObjectRef): string | null {
  const collection = collectionOf(ref.type);
  const { type, id } = ref;
  return useDerived(collection ? [collection] : [], () => titleOf({ type, id }), [type, id]);
}
export const findIssue = (key: string | undefined) =>
  key ? (store.get("issues", key) ?? store.by("issues", "identifier", key.toUpperCase())[0]) : undefined;
export const findProject = (key: string | undefined) =>
  key ? (store.get("projects", key) ?? store.by("projects", "key", key.toUpperCase())[0]) : undefined;
