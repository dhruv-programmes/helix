import type { Application, BodyOf, Project, Repository, RepositoryConfig, WidgetConfig } from "@helix/contracts";
import { toast } from "@/components/ui/toast.tsx";
import { mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";

/*
 * With `quiet`, a refusal is not shown as a message in the corner but rejects, for fields that show it themselves.
 */
type Quiet = { quiet?: boolean };
const settle = <T>(work: Promise<T>, quiet: boolean | undefined): Promise<unknown> =>
  quiet
    ? work
    : work.then(
        () => true,
        () => false,
      );

export function updateProject(
  id: string,
  patch: Partial<Pick<Project, "name" | "description" | "hue" | "leadId">>,
  { quiet }: Quiet = {},
): Promise<unknown> {
  const name = store.get("projects", id)?.name ?? "the project";
  return settle(
    mutate(
      "projects.update",
      { params: { id }, body: patch },
      { optimistic: [{ collection: "projects", id, change: patch }], failure: quiet ? null : `change ${name}` },
    ),
    quiet,
  );
}
/** Reversible, so it happens at once and offers the way back. */
export function archiveProject(id: string, archived: boolean): void {
  const name = store.get("projects", id)?.name ?? "The project";
  mutate(
    "projects.update",
    { params: { id }, body: { archived } },
    {
      optimistic: [{ collection: "projects", id, change: { archivedAt: archived ? new Date().toISOString() : null } }],
      failure: `${archived ? "archive" : "restore"} ${name}`,
      ...(archived ? { undo: { message: `${name} is archived`, run: () => archiveProject(id, false) } } : {}),
      onSuccess: () => {
        if (!archived) toast({ message: `${name} is active again` });
      },
    },
  ).catch(() => {});
}

export function updateRepository(
  id: string,
  patch: Partial<Pick<Repository, "name" | "location" | "defaultBranch">>,
): Promise<unknown> {
  return mutate(
    "repositories.update",
    { params: { id }, body: patch },
    // The server rewrites addresses into its own form, so only it can say what the row looks like.
    { optimistic: [], failure: null },
  );
}
export function updateRepositoryConfig(id: string, patch: Partial<RepositoryConfig>): Promise<unknown> {
  const config = store.get("repositories", id)?.config;
  if (!config) return Promise.reject(new Error("This repository is no longer linked"));
  const next = { ...config, ...patch };
  return mutate(
    "repositories.update",
    { params: { id }, body: { config: next } },
    { optimistic: [{ collection: "repositories", id, change: { config: next } }], failure: null },
  );
}

export function updateApplication(
  id: string,
  patch: Partial<Pick<Application, "name" | "environment">>,
): Promise<unknown> {
  return mutate(
    "applications.update",
    { params: { id }, body: patch },
    { optimistic: [{ collection: "applications", id, change: patch }], failure: null },
  );
}
/** The API takes the whole configuration. It is read when the change is made, so quick changes add up. */
export function updateWidget(id: string, patch: Partial<WidgetConfig>, { quiet }: Quiet = {}): Promise<unknown> {
  const current = store.get("applications", id);
  if (!current) return quiet ? Promise.reject(new Error("This application was disconnected")) : Promise.resolve();
  const widget = { ...current.widget, ...patch };
  const body: BodyOf<"applications.update"> = { widget };
  return settle(
    mutate(
      "applications.update",
      { params: { id }, body },
      {
        optimistic: [{ collection: "applications", id, change: { widget } }],
        failure: quiet ? null : `change the widget of ${current.name}`,
      },
    ),
    quiet,
  );
}
