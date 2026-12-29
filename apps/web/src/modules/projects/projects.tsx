import type { Project } from "@helix/contracts";
import { FolderKanban, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { peopleOptions } from "@/commands/core.tsx";
import { runCommand } from "@/commands/registry.ts";
import { ObjectList } from "@/components/list.tsx";
import { DashboardFilterMenu } from "@/components/obsidian/dashboard-shell.tsx";
import { Page } from "@/components/page.tsx";
import { Avatar, Button, EmptyState, ProjectMark, Time } from "@/components/ui/basics.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { updateProject } from "./actions.ts";
import { CreateProject } from "./create-project.tsx";
import { projectFacts } from "./facts.ts";
import { HealthLine, useProjectFacts } from "./parts.tsx";

const SORTS = [
  { value: "name", label: "Name" },
  { value: "critical", label: "Critical issues" },
  { value: "changed", label: "Last change" },
];
const renderRow = (project: Project) => <ProjectRow project={project} />;

export function ProjectsPage(_props: { params: Record<string, string> }) {
  const projects = useTable("projects");
  const showsArchived = useQueryParam("show") === "archived";
  const sort = useQueryParam("sort") ?? "name";
  const isCreating = useQueryParam("new") === "1";
  const canManage = useCan("projects.manage");
  const archived = projects.filter((project) => project.archivedAt !== null).length;
  const shown = useDerived([
    "projects",
    ...(sort === "name" ? [] : (["issues", "feedback", "executions", "pullRequests", "documents"] as const)),
  ], () => {
    const rows = store.all("projects").filter((project) => (project.archivedAt !== null) === showsArchived);
    const facts = new Map(sort === "name" ? [] : rows.map((project) => [project.id, factsOf(project.id)]));
    const byName = (a: Project, b: Project) => a.name.localeCompare(b.name);
    return rows.sort((a, b) => {
      const [one, two] = [facts.get(a.id), facts.get(b.id)];
      if (!one || !two) return byName(a, b);
      return sort === "critical"
        ? two.critical - one.critical || two.open - one.open || byName(a, b)
        : (two.lastChange ?? "").localeCompare(one.lastChange ?? "") || byName(a, b);
    });
  }, [showsArchived, sort]);
  return (
    <Page
      title="Projects"
      madeOf={["issues", "feedback", "executions", "pullRequests"]}
      scroll={false}
      {...(archived > 0 || showsArchived
        ? {
            tabs: [
              { value: "active", label: "Active" },
              { value: "archived", label: "Archived", ...(archived > 0 ? { count: archived } : {}) },
            ],
          }
        : {})}
      tab={showsArchived ? "archived" : "active"}
      onTabChange={(value) => setQuery({ show: value === "archived" ? value : null }, {})}
      headerActions={
        canManage && (
          <Button variant="primary" onClick={() => runCommand("project.create")}>
            <Plus /> New project
          </Button>
        )
      }
      toolbarActions={
        shown.length > 1 ? (
          <DashboardFilterMenu
            label="Sort by"
            align="end"
            value={sort}
            options={SORTS}
            onValueChange={(value) => setQuery({ sort: value === "name" ? null : value })}
          />
        ) : undefined
      }
    >
      {shown.length > 0 && (
        <div
          aria-hidden="true"
          className="hidden h-8 shrink-0 items-center gap-2.5 border-b border-line px-4 text-xs text-subtle @4xl/dashboard-shell:flex"
        >
          <span className="flex-1">Project, with its health over the last 30 days</span>
          {COLUMNS.map(({ label, width }) => (
            <span key={label} className={cn("shrink-0 text-right", width)}>
              {label}
            </span>
          ))}
          <span className="w-8 shrink-0 text-right">Lead</span>
        </div>
      )}
      <ObjectList
        id={showsArchived ? "projects-archived" : "projects"}
        type="project"
        label="Projects"
        groups={[{ key: "all", items: shown }]}
        renderRow={renderRow}
        selectable={false}
        lines={2}
        empty={
          showsArchived ? (
            <EmptyState
              icon={<FolderKanban />}
              title="No project is archived"
              action={<Button onClick={() => setQuery({ show: null })}>Show active projects</Button>}
            >
              Archive a project in its settings when work on it has ended. Its issues and history stay here.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<FolderKanban />}
              title="No projects yet"
              action={
                canManage && (
                  <Button variant="primary" onClick={() => runCommand("project.create")}>
                    Create project
                  </Button>
                )
              }
            >
              {canManage
                ? "A project holds the issues, feedback, code and documents of one product."
                : "Someone with the admin role can create the first one."}
            </EmptyState>
          )
        }
      />
      {isCreating && canManage && <CreateProject onClose={() => setQuery({ new: null })} />}
    </Page>
  );
}

const factsOf = (projectId: string) =>
  projectFacts({
    issues: store.by("issues", "projectId", projectId),
    feedback: store.by("feedback", "projectId", projectId),
    executions: store.by("executions", "projectId", projectId),
    pullRequests: store.by("pullRequests", "projectId", projectId),
    documents: store.by("documents", "projectId", projectId),
  });

const COLUMNS = [
  { label: "Open", width: "w-12" },
  { label: "Critical", width: "w-14" },
  { label: "New feedback", width: "w-24" },
  { label: "Active runs", width: "w-20" },
  { label: "Last change", width: "w-20" },
];
/** A number that leads to what it counts. Zero is quiet, because it asks for nothing. */
function Count({ value, href, what, className }: { value: number; href: string; what: string; className?: string }) {
  if (value === 0)
    return (
      <span className={cn("shrink-0 text-right tabular-nums text-subtle", className)}>
        0<span className="sr-only"> {what}</span>
      </span>
    );
  return (
    <Link
      href={href}
      tabIndex={-1}
      className={cn(
        "relative z-[1] shrink-0 text-right tabular-nums hover:underline hover:underline-offset-3",
        className,
      )}
    >
      {value}
      <span className="sr-only"> {what}</span>
    </Link>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const facts = useProjectFacts(project.id);
  const now = useNow();
  const base = `/projects/${project.key}`;
  const summary: ReactNode = project.archivedAt ? (
    <span className="block truncate text-xs text-subtle">Archived {agoLong(project.archivedAt, now)}</span>
  ) : facts.lastChange === null ? (
    // Without anything in it there is no health to judge.
    <span className="block truncate text-xs text-subtle">Nothing in it yet</span>
  ) : (
    <HealthLine projectId={project.id} />
  );
  return (
    <>
      <ProjectMark project={project} size={22} className="rounded-[5px]" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium">
          {project.name} <span className="ml-1 text-xs font-normal text-subtle">{project.key}</span>
        </span>
        {summary}
      </span>
      <span className="shrink-0 text-right text-xs text-muted @4xl/dashboard-shell:hidden">
        {plural(facts.open, "open issue")}
      </span>
      <span className="hidden shrink-0 items-center gap-2.5 @4xl/dashboard-shell:flex">
        <Count value={facts.open} what="open issues" href={`${base}?tab=issues`} className="w-12" />
        <Count
          value={facts.critical}
          what="critical issues"
          href={`${base}?tab=issues&q=${encodeURIComponent("is:open severity:critical")}`}
          className={cn("w-14", facts.critical > 0 && "font-medium text-bad")}
        />
        <Count
          value={facts.feedback}
          what="new reports from customers"
          href={`${base}?tab=feedback&q=${encodeURIComponent("status:new")}`}
          className="w-24"
        />
        <Count
          value={facts.active}
          what="active agent runs"
          href={`${base}?tab=runs`}
          className={cn("w-20", facts.working > 0 && "font-medium text-agent")}
        />
        <span className="relative z-[1] w-20 shrink-0 text-right text-xs text-subtle">
          {facts.lastChange ? <Time iso={facts.lastChange} /> : "None"}
        </span>
        <Lead project={project} />
      </span>
    </>
  );
}
function Lead({ project }: { project: Project }) {
  const lead = useRow("users", project.leadId);
  const canManage = useCan("projects.manage");
  const name = lead ? `Led by ${lead.name}` : "Nobody leads this project";
  if (!canManage)
    return (
      <span className="relative z-[1] flex w-8 shrink-0 justify-end" data-tip={name}>
        <Avatar user={lead} size={20} />
      </span>
    );
  return (
    <Picker
      label={name}
      align="end"
      options={() => peopleOptions((leadId) => void updateProject(project.id, { leadId }), project.leadId)}
      className="relative z-[1] w-8 shrink-0 justify-end"
    >
      <Avatar user={lead} size={20} />
    </Picker>
  );
}
