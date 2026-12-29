import { isWorkingExecution, type Repository } from "@helix/contracts";
import { FolderGit2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Parts, RepoCard } from "@/components/obsidian/analytics/parts.tsx";
import { Button, EmptyState, Input, ProjectMark } from "@/components/ui/basics.tsx";
import { RepositoryMark } from "@/components/ui/brands.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { plural } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import { repositoryProblems, weeklyActivity } from "./pulls.ts";

const WEEKS = 12;
const MANY = 9;

export function Repositories() {
  const repositories = useTable("repositories");
  const canManage = useCan("projects.manage");
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const shown = [...repositories]
    .filter((repository) => `${repository.name} ${repository.location}`.toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (repositories.length === 0)
    return (
      <EmptyState
        icon={<FolderGit2 />}
        title="No repository is linked"
        action={
          canManage && (
            <Button asChild variant="primary">
              <Link href="/projects">Choose a project</Link>
            </Button>
          )
        }
      >
        {canManage
          ? "Link a repository in a project, so agents can work in it and HELIX can check what they change."
          : "Someone who manages projects can link one, so agents can work in it."}
      </EmptyState>
    );
  return (
    <div className="@container/repositories flex flex-col gap-3 p-4">
      <div className="flex min-h-7 flex-wrap items-center gap-3">
        {repositories.length > MANY && (
          <Input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find a repository"
            aria-label="Find a repository"
            className="w-60"
          />
        )}
        <p className="text-xs text-subtle">
          The bars show agent runs and pull requests per week, over the last {WEEKS} weeks.
        </p>
      </div>
      <Parts>
        <ul className="grid grid-cols-1 gap-2 @2xl/repositories:grid-cols-2 @5xl/repositories:grid-cols-3">
          {shown.map((repository) => (
            <Repo key={repository.id} repository={repository} />
          ))}
        </ul>
        {shown.length === 0 && <p className="text-sm text-muted">No repository has this name.</p>}
      </Parts>
    </div>
  );
}

function Repo({ repository }: { repository: Repository }) {
  const { id, provider } = repository;
  const project = useRow("projects", repository.projectId);
  // A week is long enough that the minute does not matter, so the bars are not redrawn with the clock.
  const today = Math.floor(useNow() / 3_600_000) * 3_600_000;
  const facts = useDerived(["executions", "pullRequests"], () => {
    const pulls = store.by("pullRequests", "repositoryId", id);
    const runs = store.by("executions", "repositoryId", id);
    return {
      open: pulls.filter((pr) => pr.state === "open" || pr.state === "draft").length,
      waiting: pulls.filter((pr) => pr.state === "open" && pr.review === null).length,
      working: runs.filter((run) => isWorkingExecution(run.state)).length,
      activity: weeklyActivity(runs, pulls, WEEKS, today + 3_600_000),
    };
  }, [id, today]);
  const gitHub = useDerived(
    ["integrations"],
    () => store.all("integrations").find((integration) => integration.kind === "github"),
    [],
  );
  const problems = repositoryProblems(repository, gitHub);
  const total = facts.activity.reduce((sum, value) => sum + value, 0);
  const target = { type: "repository", id } as const;
  const settings = project ? `${hrefFor(target)}&repository=${id}` : null;
  return (
    <RepoCard
      name={repository.name}
      icon={<RepositoryMark provider={repository.provider} />}
      isPrivate={false}
      description={
        <>
          <span className="flex min-w-0 items-center gap-1.5">
            {project && <ProjectMark project={project} size={14} />}
            <span className="truncate">{project?.name ?? "A deleted project"}</span>
          </span>
          <span className="mt-0.5 block truncate font-mono text-2xs text-subtle" data-tip={repository.location}>
            {repository.location}
          </span>
          {problems.map((problem) => (
            <span key={problem.text} className="mt-1.5 flex items-start gap-1.5 text-xs text-warn">
              <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
              {problem.at === "integrations" || settings ? (
                <Link
                  href={problem.at === "integrations" ? "/integrations" : (settings ?? "")}
                  className="relative z-1 underline decoration-current/40 underline-offset-2 hover:decoration-current"
                >
                  {problem.text}
                </Link>
              ) : (
                problem.text
              )}
            </span>
          ))}
        </>
      }
      activity={facts.activity}
      activityLabel={`${total} agent runs and pull requests in the last ${WEEKS} weeks`}
      foot={
        <>
          <span>{provider === "github" ? "GitHub" : "Local"}</span>
          <span className="truncate font-mono text-2xs" data-tip="Default branch">
            {repository.defaultBranch}
          </span>
          <span>{facts.open === 0 ? "No open pull requests" : plural(facts.open, "open pull request")}</span>
          {facts.waiting > 0 && <span className="text-review">{facts.waiting} to review</span>}
          {facts.working > 0 && <span className="text-agent">{plural(facts.working, "agent")} at work</span>}
        </>
      }
      preview={refKey(target)}
      onOpen={() => navigate(settings ?? "/projects")}
    />
  );
}
