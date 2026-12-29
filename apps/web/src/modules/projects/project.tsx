import { DEFAULT_VIEW_DISPLAY, type Project } from "@helix/contracts";
import { FolderKanban, Plus, Star } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { openCreateIssue } from "@/app/dialogs.ts";
import { type Command, useCommands } from "@/commands/registry.ts";
import { FilterBar } from "@/components/filter-bar.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Badge, Button, EmptyState, IconButton, ProjectMark } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { findProject } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { DisplayMenu, IssueCollection, useDisplay } from "@/modules/issues/collection.tsx";
import { openNewDocument } from "@/modules/knowledge/documents.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, useQueryParam } from "@/nav/router.ts";
import { archiveProject } from "./actions.ts";
import { ApplicationsTab } from "./applications.tsx";
import { CodeTab } from "./code.tsx";
import { ActivityTab, DocumentsTab, FeedbackTab, RunsTab } from "./lists.tsx";
import { OverviewTab } from "./overview.tsx";
import { useProjectFacts } from "./parts.tsx";
import { SettingsTab } from "./settings.tsx";

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "issues", label: "Issues" },
  { value: "feedback", label: "Feedback" },
  { value: "runs", label: "Runs" },
  { value: "code", label: "Code" },
  { value: "applications", label: "Applications" },
  { value: "documents", label: "Documents" },
  { value: "activity", label: "Activity" },
  { value: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["value"];
/** Links to a repository were made before its tab was called Code. */
const readTab = (value: string | null): Tab =>
  value === "repositories" ? "code" : (TABS.find((tab) => tab.value === value)?.value ?? "overview");
const OPEN_ISSUES = "is:open";

export function ProjectPage({ params }: { params: Record<string, string> }) {
  const project = useDerived(["projects"], () => findProject(params.key), [params.key]);
  if (!project)
    return (
      <Page title="Project">
        <EmptyState
          icon={<FolderKanban />}
          title={`There is no project called ${params.key}`}
          action={
            <Button asChild>
              <Link href="/projects">Show all projects</Link>
            </Button>
          }
        >
          The address may be misspelled, or the project belongs to another workspace.
        </EmptyState>
      </Page>
    );
  return <Loaded key={project.id} project={project} />;
}

function Loaded({ project }: { project: Project }) {
  const tab = readTab(useQueryParam("tab"));
  const typed = useQueryParam("q");
  const query = typed ?? (tab === "issues" ? OPEN_ISSUES : "");
  const facts = useProjectFacts(project.id);
  const place = `project:${project.id}`;
  const { display, setDisplay } = useDisplay(place, IN_PROJECT);
  const starred = isFavorite(usePreference("favorites"), { type: "project", id: project.id });
  const canWrite = useCan("issues.write") && project.archivedAt === null;
  const canWriteDocuments = useCan("documents.write") && project.archivedAt === null;
  const canManage = useCan("projects.manage");
  const base = `/projects/${project.key}`;
  // An empty query is written out, because leaving it away means the usual one.
  const setFilter = (next: string) =>
    navigate(
      `${base}?tab=${tab}${tab === "issues" && next === OPEN_ISSUES ? "" : tab === "issues" || next ? `&q=${encodeURIComponent(next)}` : ""}`,
      { replace: true },
    );

  const { id, name, archivedAt } = project;
  const commands = useMemo(
    (): Command[] => [
      ...TABS.map(
        (each): Command => ({
          id: `project.tab.${each.value}`,
          title: `${name}: ${each.label.toLowerCase()}`,
          group: "Project",
          icon: FolderKanban,
          run: () => navigate(each.value === "overview" ? base : `${base}?tab=${each.value}`),
        }),
      ),
      ...(canManage
        ? [
            {
              id: "project.archive",
              title: archivedAt ? `Restore ${name}` : `Archive ${name}`,
              group: "Project",
              run: () => archiveProject(id, archivedAt === null),
            } satisfies Command,
          ]
        : []),
    ],
    [id, name, base, archivedAt, canManage],
  );
  useCommands(commands);

  // What is open and what is new. Runs have no such number: the list shows all of them.
  const counts: Partial<Record<Tab, number>> = { issues: facts.open, feedback: facts.feedback };
  const newDocument = () => openNewDocument({ projectId: project.id });
  const filters: Partial<Record<Tab, ReactNode>> = {
    issues: <FilterBar type="issue" value={query} onChange={setFilter} noun="issues" />,
    feedback: <FilterBar type="feedback" value={query} onChange={setFilter} noun="feedback" />,
    runs: <FilterBar type="execution" value={query} onChange={setFilter} noun="runs" />,
  };
  return (
    <Page
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ProjectMark project={project} size={18} />
          <span className="truncate">{project.name}</span>
        </span>
      }
      label={project.name}
      madeOf={["issues", "feedback", "executions", "pullRequests"]}
      documentTitle={
        tab === "overview" ? project.name : `${TABS.find((each) => each.value === tab)?.label}, ${project.name}`
      }
      target={{ type: "project", id: project.id }}
      status={
        <>
          <TitleNote>{project.key}</TitleNote>
          {project.archivedAt && <Badge>Archived</Badge>}
        </>
      }
      tabs={TABS.map((each) => ({ ...each, ...(counts[each.value] ? { count: counts[each.value] as number } : {}) }))}
      tab={tab}
      onTabChange={(value) => navigate(value === "overview" ? base : `${base}?tab=${value}`)}
      headerActions={
        <>
          <IconButton
            label={starred ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={starred}
            onClick={() => toggleFavorite({ type: "project", id: project.id })}
          >
            <Star className={starred ? "fill-current text-warn" : undefined} />
          </IconButton>
          {tab === "documents" && canWriteDocuments ? (
            <Button variant="primary" onClick={newDocument}>
              <Plus /> New document
            </Button>
          ) : (
            canWrite && (
              <Button variant="primary" onClick={() => openCreateIssue({ projectId: project.id })}>
                <Plus /> New issue
              </Button>
            )
          )}
        </>
      }
      filters={filters[tab]}
      toolbarActions={tab === "issues" ? <DisplayMenu display={display} onChange={setDisplay} /> : undefined}
      scroll={!["issues", "feedback", "runs", "documents"].includes(tab)}
    >
      {tab === "overview" && <OverviewTab project={project} />}
      {tab === "issues" && (
        <IssueCollection
          id={place}
          query={`project:${project.key} ${query}`}
          display={display}
          empty={
            query === OPEN_ISSUES || query === "" ? (
              <EmptyState
                title={query === "" ? "No issues yet" : "No open issues"}
                action={
                  canWrite && (
                    <Button variant="primary" onClick={() => openCreateIssue({ projectId: project.id })}>
                      New issue
                    </Button>
                  )
                }
              >
                Bugs, features and tasks for {project.name} appear here.
              </EmptyState>
            ) : (
              <EmptyState
                title="No issues match"
                action={<Button onClick={() => setFilter("")}>Show all issues</Button>}
              >
                Remove a filter, or look at everything in {project.name}.
              </EmptyState>
            )
          }
        />
      )}
      {tab === "feedback" && <FeedbackTab project={project} query={query} clear={() => setFilter("")} />}
      {tab === "runs" && <RunsTab project={project} query={query} clear={() => setFilter("")} />}
      {tab === "code" && <CodeTab project={project} />}
      {tab === "applications" && <ApplicationsTab project={project} />}
      {tab === "documents" && <DocumentsTab project={project} create={canWriteDocuments ? newDocument : null} />}
      {tab === "activity" && <ActivityTab project={project} />}
      {tab === "settings" && <SettingsTab project={project} />}
    </Page>
  );
}
/** Every row would show the same project. */
const IN_PROJECT = {
  ...DEFAULT_VIEW_DISPLAY,
  columns: DEFAULT_VIEW_DISPLAY.columns.filter((column) => column !== "project"),
};
