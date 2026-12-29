import {
  ISSUE_STATUS_LABEL,
  ISSUE_TYPES,
  type Issue,
  isOpenStatus,
  joinFiles,
  PRIORITIES,
  PRIORITY_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
} from "@helix/contracts";
import { type KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createIssue, type NewIssue } from "@/actions/issues.ts";
import { peopleOptions, projectOptions } from "@/commands/core.tsx";
import { type CommandOption, type Icon, runCommand } from "@/commands/registry.ts";
import { useSendWithFiles } from "@/components/composer.tsx";
import { AttachButton, Tray } from "@/components/files.tsx";
import { Avatar, Button, EmptyState, Kbd, LabelChip, ProjectMark } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { DropVeil } from "@/components/ui/drop-veil.tsx";
import { IssueTypeIcon, PriorityIcon, SeverityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useRow, useTable } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { attach } from "@/data/tray.ts";
import { keepUnfinished, readUnfinished } from "@/data/unfinished.ts";
import type { Incoming } from "@/lib/files.ts";
import { plural } from "@/lib/format.ts";
import { randomId } from "@/lib/random-id.ts";
import { finishIndexing, index } from "@/search/local.ts";
import { type NewIssueDefaults, openCreateIssue, useOverlays } from "./dialogs.ts";

const LAST_PROJECT = "helix:last-project";
type Draft = Required<Pick<NewIssue, "title" | "description" | "projectId">> &
  Pick<Issue, "type" | "priority" | "severity" | "assigneeId" | "labelIds" | "status">;

export function CreateIssueDialog() {
  const defaults = useOverlays((state) => state.createIssue);
  const close = () => useOverlays.setState({ createIssue: null });
  return (
    <Dialog
      open={defaults !== null}
      onOpenChange={(open) => !open && close()}
      title={defaults?.parentId ? "New sub-issue" : "New issue"}
      className="max-w-2xl overflow-visible"
    >
      {defaults && <Form key={defaults.kept ?? "new"} defaults={defaults} close={close} />}
    </Dialog>
  );
}

/**
 * What was typed and is not an issue yet, the newest last: closed by accident, or refused by the server. Creating an
 * issue starts with it. It belongs to one workspace, as its project and labels do.
 */
type Kept = { id: string; draft: Draft } & Pick<NewIssue, "parentId" | "feedbackIds">;
const keptKey = () => `helix.draft.issue.${useSession.getState().workspace?.id}`;
const readKept = (): Kept[] => safely(() => JSON.parse(readUnfinished(keptKey()) || "[]") as Kept[]) ?? [];
function keep(id: string, entry: Kept | null): void {
  const all = [...readKept().filter((other) => other.id !== id), ...(entry ? [entry] : [])];
  keepUnfinished(keptKey(), all.length > 0 ? JSON.stringify(all) : "");
}

function Form({ defaults: given, close }: { defaults: NewIssueDefaults; close: () => void }) {
  const projects = useTable("projects");
  /** Files that were pasted or dropped somewhere else start an issue of their own. */
  const isPlain = !given.title && !given.parentId && !given.feedbackIds && !given.files;
  const [kept] = useState(() => {
    const all = isPlain ? readKept() : [];
    return all.find((entry) => entry.id === given.kept) ?? all.at(-1);
  });
  const [id, setId] = useState(() => kept?.id ?? randomId());
  /** What it will belong to, whatever is typed. */
  const [origin, setOrigin] = useState((): Pick<Kept, "parentId" | "feedbackIds"> => {
    const { parentId, feedbackIds } = kept ?? given;
    return { ...(parentId ? { parentId } : {}), ...(feedbackIds ? { feedbackIds } : {}) };
  });
  const [draft, setDraft] = useState<Draft>(() => {
    const remembered = safely(() => localStorage.getItem(`${LAST_PROJECT}:${useSession.getState().workspace?.id}`));
    const first =
      projects.find((project) => project.id === remembered) ?? projects.find((project) => !project.archivedAt);
    const fresh: Draft = {
      title: "",
      description: "",
      type: "bug",
      status: "triage",
      priority: "none",
      severity: null,
      assigneeId: null,
      labelIds: [],
      projectId: first?.id ?? "",
    };
    if (given.kept && kept) return { ...fresh, ...kept.draft };
    return { ...fresh, ...kept?.draft, ...(given as Partial<Draft>) };
  });
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const tray = trayFor(id);
  // Once for each paste, although effects run twice in development.
  useEffect(() => {
    if (!given.files || taken.has(given.files)) return;
    taken.add(given.files);
    attach(tray, given.files);
  }, [given.files, tray]);
  const project = useRow("projects", draft.projectId);
  const assignee = useRow("users", draft.assigneeId);
  const parent = useRow("issues", origin.parentId ?? null);
  const similar = useSimilar(draft.title);

  const valid = draft.title.trim() !== "" && Boolean(project);
  /** Which of the two buttons was pressed. */
  const isAnother = useRef(false);
  const { send, isWaiting, files } = useSendWithFiles(tray, (links, isOpen) => {
    keep(id, null);
    const again = () => openCreateIssue({ kept: id });
    const stored = new Promise<void>((resolve, reject) => {
      createIssue(
        { ...draft, title: draft.title.trim(), description: joinFiles(draft.description, links), ...origin },
        {
          refused: { label: "Open again", run: again },
          settled: (isStored) => {
            if (isStored) return resolve();
            keep(id, { ...origin, id, draft });
            reject(new Error("The issue was not created"));
          },
        },
      );
    });
    setId(randomId());
    safely(() => localStorage.setItem(`${LAST_PROJECT}:${useSession.getState().workspace?.id}`, draft.projectId));
    if (isAnother.current) {
      setDraft((current) => ({ ...current, title: "", description: "" }));
      // Those reports have their issue now.
      setOrigin(({ feedbackIds: _, ...rest }) => rest);
    } else if (isOpen) close();
    return stored;
  });
  const isWorthKeeping = Boolean(draft.title || draft.description || files.length > 0);
  useEffect(() => {
    if (isPlain || given.files) keep(id, isWorthKeeping ? { ...origin, id, draft } : null);
  }, [isPlain, given.files, id, origin, draft, isWorthKeeping]);
  if (projects.length === 0)
    return (
      <EmptyState
        title="Create a project first"
        action={
          <Button
            variant="primary"
            onClick={() => {
              close();
              runCommand("project.create");
            }}
          >
            Create project
          </Button>
        }
      >
        Issues live in projects. A project usually matches one product or service.
      </EmptyState>
    );
  const submit = (another: boolean) => {
    if (!valid) return;
    isAnother.current = another;
    send();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit(event.shiftKey);
    }
  };
  const chip = "h-7 rounded-md px-2 text-xs shadow-control";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches the submit shortcut from any field
    <div onKeyDown={onKeyDown} data-tray={tray} className="relative">
      <div className="px-4">
        {parent && (
          <p className="mb-2 flex items-center gap-1.5 text-xs text-muted">
            Part of <ObjectLink target={{ type: "issue", id: parent.id }} />
          </p>
        )}
        {origin.feedbackIds && (
          <p className="mb-2 text-xs text-muted">
            The full text of {plural(origin.feedbackIds.length, "customer report")} is copied below what you write here.
            The reports are linked, so the people who wrote can be told when it is fixed.
          </p>
        )}
        <input
          data-write=""
          // biome-ignore lint/a11y/noAutofocus: the dialog was opened to type a title
          autoFocus
          dir="auto"
          aria-label="Title"
          placeholder="What is wrong, or what is needed?"
          maxLength={300}
          value={draft.title}
          onChange={(event) => set({ title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            (event.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
          }}
          className="block w-full bg-transparent text-lg font-semibold outline-none placeholder:text-subtle"
        />
        <textarea
          dir="auto"
          aria-label="Description"
          placeholder={
            origin.feedbackIds
              ? "Anything to add to what they wrote. Markdown works."
              : "Steps, what you expected, what happened. Paste or drop files."
          }
          value={draft.description}
          onChange={(event) => set({ description: event.target.value })}
          className="mt-2 block max-h-[40vh] min-h-24 w-full resize-none bg-transparent leading-relaxed outline-none field-sizing-content placeholder:text-subtle"
        />
        <Tray name={tray} />
      </div>
      {similar.length > 0 && (
        <div className="mx-4 mt-2 rounded-lg bg-sunken px-3 py-2 text-xs">
          <p className="mb-1 text-muted">Already reported?</p>
          <ul className="flex flex-col gap-1">
            {similar.map((issue) => (
              <li key={issue.id} className="flex min-w-0">
                <ObjectLink target={{ type: "issue", id: issue.id }} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-3">
        <Picker
          label="Project"
          options={() => projectOptions((projectId) => set({ projectId }), draft.projectId)}
          className={chip}
        >
          <ProjectMark project={project} />
          {project?.name ?? "Project"}
        </Picker>
        <Picker
          label="Type"
          options={() =>
            simple(
              ISSUE_TYPES,
              draft.type,
              { bug: "Bug", feature: "Feature", task: "Task" },
              (type) => set({ type }),
              (type) => <IssueTypeIcon type={type} />,
            )
          }
          className={chip}
        >
          <IssueTypeIcon type={draft.type} />
          {{ bug: "Bug", feature: "Feature", task: "Task" }[draft.type]}
        </Picker>
        <Picker
          label="Status"
          options={() =>
            simple(
              ["triage", "backlog", "todo", "in_progress"] as const,
              draft.status,
              ISSUE_STATUS_LABEL,
              (status) => set({ status }),
              (status) => <StatusIcon status={status} />,
            )
          }
          className={chip}
        >
          <StatusIcon status={draft.status} />
          {ISSUE_STATUS_LABEL[draft.status]}
        </Picker>
        <Picker
          label="Priority"
          options={() =>
            simple(
              PRIORITIES,
              draft.priority,
              PRIORITY_LABEL,
              (priority) => set({ priority }),
              (priority) => <PriorityIcon priority={priority} />,
            )
          }
          className={chip}
        >
          <PriorityIcon priority={draft.priority} />
          {draft.priority === "none" ? "Priority" : PRIORITY_LABEL[draft.priority]}
        </Picker>
        {draft.type === "bug" && (
          <Picker
            label="Severity"
            options={() =>
              simple(
                SEVERITIES,
                draft.severity,
                SEVERITY_LABEL,
                (severity) => set({ severity }),
                (severity) => <SeverityIcon severity={severity} />,
              )
            }
            className={chip}
          >
            {draft.severity ? <SeverityIcon severity={draft.severity} /> : null}
            {draft.severity ? SEVERITY_LABEL[draft.severity] : "Severity"}
          </Picker>
        )}
        <Picker
          label="Assignee"
          options={() => peopleOptions((assigneeId) => set({ assigneeId }), draft.assigneeId, "Unassigned")}
          className={chip}
        >
          <Avatar user={assignee} size={16} />
          {assignee?.name ?? "Assignee"}
        </Picker>
        <Picker
          label="Labels"
          options={() =>
            store.all("labels").map((label) => ({
              id: label.id,
              title: label.name,
              selected: draft.labelIds.includes(label.id),
              keepOpen: true,
              run: () =>
                set({
                  labelIds: draft.labelIds.includes(label.id)
                    ? draft.labelIds.filter((id) => id !== label.id)
                    : [...draft.labelIds, label.id],
                }),
            }))
          }
          className={chip}
        >
          {draft.labelIds.length === 0
            ? "Labels"
            : draft.labelIds
                .flatMap((id) => store.get("labels", id) ?? [])
                .map((label) => <LabelChip key={label.id} label={label} className="border-0 px-0" />)}
        </Picker>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2.5">
        <AttachButton name={tray} className="mr-auto -ml-1.5" />
        <Button variant="ghost" disabled={!valid || isWaiting} onClick={() => submit(true)}>
          Create and add another
        </Button>
        <Button variant="primary" disabled={!valid || isWaiting} onClick={() => submit(false)}>
          {isWaiting ? "Uploading files" : "Create issue"}
          <Kbd
            keys="mod+enter"
            className="hidden opacity-70 sm:inline-flex [&_kbd]:bg-transparent [&_kbd]:text-current"
          />
        </Button>
      </div>
      <DropVeil name={tray} className="inset-x-3 top-0 bottom-3" />
    </div>
  );
}
const trayFor = (id: string) => `helix.draft.issue-files.${id}`;
const taken = new WeakSet<Incoming>();

/** Issues that read like the title being typed, found in memory while typing. */
function useSimilar(title: string): Issue[] {
  const text = useDeferredValue(title.trim());
  return useMemo(() => {
    if (text.length < 8) return [];
    finishIndexing();
    return index
      .search(text, { types: ["issue"], limit: 8 })
      .flatMap((result) => store.get("issues", result.doc.id) ?? [])
      .filter((issue) => isOpenStatus(issue.status))
      .slice(0, 3);
  }, [text]);
}
function simple<T extends string>(
  values: readonly T[],
  current: T | null,
  labels: Record<T, string>,
  choose: (value: T) => void,
  icon: (value: T) => React.ReactNode,
): CommandOption[] {
  return values.map((value) => ({
    id: value,
    title: labels[value],
    icon: (() => icon(value)) as unknown as Icon,
    selected: value === current,
    run: () => choose(value),
  }));
}
function safely<T>(run: () => T): T | null {
  try {
    return run();
  } catch {
    return null;
  }
}
