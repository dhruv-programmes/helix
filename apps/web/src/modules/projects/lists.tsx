import type { Document, Execution, Feedback, Project } from "@helix/contracts";
import { isActiveExecution } from "@helix/contracts";
import { FileText, History, MessageSquareText, Zap } from "lucide-react";
import { useMemo } from "react";
import { runCommand } from "@/commands/registry.ts";
import { ActivityFeed, useActivity } from "@/components/activity.tsx";
import { isEcho } from "@/components/activity-text.tsx";
import { ObjectList, SelectionBar } from "@/components/list.tsx";
import { ExecutionRow, FeedbackRow } from "@/components/rows.tsx";
import { Button, EmptyState, LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { Link } from "@/nav/link.tsx";
import { compileFilter } from "@/search/filters.ts";

/* The feedback, runs, documents and history of one project. */

const renderFeedback = (item: Feedback) => <FeedbackRow item={item} />;
export function FeedbackTab({ project, query, clear }: { project: Project; query: string; clear: () => void }) {
  const canWrite = useCan("feedback.write");
  const items = useDerived(
    ["feedback", "customers", "issues", "projects"],
    () =>
      store
        .by("feedback", "projectId", project.id)
        .filter(compileFilter("feedback", query))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [project.id, query],
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ObjectList
        id={`project-feedback:${project.id}`}
        type="feedback"
        label={`Feedback about ${project.name}`}
        groups={[{ key: "all", items }]}
        renderRow={renderFeedback}
        empty={
          query ? (
            <EmptyState title="No feedback matches" action={<Button onClick={clear}>Show all feedback</Button>}>
              Remove a filter, or look at everything people wrote about {project.name}.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<MessageSquareText />}
              title="No feedback yet"
              action={
                <Button asChild>
                  <Link href={`/projects/${project.key}?tab=applications`}>Show applications</Link>
                </Button>
              }
            >
              What people send from a connected application appears here, with the errors and requests that led to it.
            </EmptyState>
          )
        }
      />
      <SelectionBar noun="report">
        {canWrite && (
          <Button variant="ghost" onClick={() => runCommand("feedback.dismiss")}>
            Dismiss
          </Button>
        )}
        <Button variant="ghost" onClick={() => runCommand("actions.open")}>
          More
        </Button>
      </SelectionBar>
    </div>
  );
}

const renderRun = (run: Execution) => <ExecutionRow run={run} />;
export function RunsTab({ project, query, clear }: { project: Project; query: string; clear: () => void }) {
  const runs = useDerived(
    ["executions", "issues", "agents", "projects", "users"],
    () =>
      store
        .by("executions", "projectId", project.id)
        .filter(compileFilter("execution", query))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [project.id, query],
  );
  const groups = useMemo(
    () =>
      [
        { key: "ready", header: "Waiting for a review", items: runs.filter((run) => run.state === "ready") },
        { key: "active", header: "Active", items: runs.filter((run) => isActiveExecution(run.state)) },
        {
          key: "finished",
          header: "Finished",
          items: runs.filter((run) => run.state !== "ready" && !isActiveExecution(run.state)),
        },
      ].filter((group) => group.items.length > 0),
    [runs],
  );
  return (
    <ObjectList
      id={`project-runs:${project.id}`}
      type="execution"
      label={`Agent runs in ${project.name}`}
      groups={groups}
      renderRow={renderRun}
      selectable={false}
      empty={
        query ? (
          <EmptyState title="No runs match" action={<Button onClick={clear}>Show all runs</Button>}>
            Remove a filter, or look at every run in {project.name}.
          </EmptyState>
        ) : (
          <EmptyState
            icon={<Zap />}
            title="No agent has worked here yet"
            action={
              <Button asChild>
                <Link href={`/projects/${project.key}?tab=issues`}>Choose an issue</Link>
              </Button>
            }
          >
            Open an issue and choose Resolve now. The agent's work, HELIX's checks and your review are kept here.
          </EmptyState>
        )
      }
    />
  );
}

const renderDocument = (document: Document) => <DocumentRow document={document} />;
function DocumentRow({ document }: { document: Document }) {
  const parent = useRow("documents", document.parentId);
  return (
    <>
      <FileText className="size-3.5 shrink-0 text-subtle" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {document.title || "Untitled"}
        {parent && <span className="ml-2 text-xs text-subtle">in {parent.title || "Untitled"}</span>}
      </span>
      <span className="hidden max-w-48 shrink-0 truncate text-xs text-muted @xl/dashboard-shell:block">
        Changed by {document.updatedBy.name}
      </span>
      <Time iso={document.updatedAt} className="relative z-[1] w-10 shrink-0 text-right text-xs text-subtle" />
    </>
  );
}
export function DocumentsTab({ project, create }: { project: Project; create: (() => void) | null }) {
  const documents = useDerived(
    ["documents"],
    () =>
      store
        .by("documents", "projectId", project.id)
        .filter((document) => document.archivedAt === null)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [project.id],
  );
  return (
    <ObjectList
      id={`project-documents:${project.id}`}
      type="document"
      label={`Documents of ${project.name}`}
      groups={[{ key: "all", items: documents }]}
      renderRow={renderDocument}
      selectable={false}
      empty={
        <EmptyState
          icon={<FileText />}
          title="No documents yet"
          action={
            create && (
              <Button variant="primary" onClick={create}>
                New document
              </Button>
            )
          }
        >
          Specifications, decisions and instructions for {project.name} belong here. Agents can read them too.
        </EmptyState>
      }
    />
  );
}

export function ActivityTab({ project }: { project: Project }) {
  const { items, error, isPending, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useActivity({
    projectId: project.id,
  });
  const shown = items.filter((activity) => !isEcho(activity));
  return (
    <div className="w-full max-w-3xl px-5 py-4">
      {error && <LoadError what="the activity" error={error} retry={() => void refetch()} />}
      {isPending && !error ? <Skeleton lines={8} /> : shown.length > 0 && <ActivityFeed items={shown} />}
      {!isPending && !error && shown.length === 0 && !hasNextPage && (
        <EmptyState icon={<History />} title="Nothing has happened yet">
          Changes to issues, feedback, code and settings of {project.name} are listed here.
        </EmptyState>
      )}
      {hasNextPage && (
        <Button className="mt-3" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? "Loading" : "Show earlier activity"}
        </Button>
      )}
    </div>
  );
}
