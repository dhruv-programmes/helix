import { CalendarRange, FolderKanban } from "lucide-react";
import { useMemo } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { spanName } from "@/components/charts/time.ts";
import { AnalyticsSurface, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { DashboardFilterMenu } from "@/components/obsidian/dashboard-shell.tsx";
import { Page } from "@/components/page.tsx";
import { Button, LoadError } from "@/components/ui/basics.tsx";
import { useDerived } from "@/data/hooks.ts";
import { findProject } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { getLocation, setQuery, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { RANGES, toRange } from "./figures.ts";
import { Issues } from "./issues.tsx";
import { Projects } from "./projects.tsx";
import { Runs } from "./runs.tsx";

const ALL = "all";

/** Range and project live in the address, so a view can be shared, and coming back to the page finds it as it was. */
export function AnalyticsPage(_props: { params: Record<string, string> }) {
  const range = toRange(useQueryParam("range"));
  const wanted = useQueryParam("project");
  const project = useDerived(["projects"], () => findProject(wanted ?? undefined), [wanted]);
  const projects = useDerived(
    ["projects"],
    () =>
      store
        .all("projects")
        .filter((each) => !each.archivedAt || each.key === wanted)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [wanted],
  );
  const unknown = wanted !== null && !project;
  const answer = useApi(
    "analytics.get",
    { query: { range, ...(project ? { projectId: project.id } : {}) } },
    { keepPrevious: true, staleTime: 60_000, enabled: !unknown },
  );
  const { data, error, isPlaceholderData, refetch } = answer;
  const scrollRef = useScrollMemory("analytics");

  const commands = useMemo(
    (): Command[] => [
      {
        id: "analytics.range",
        title: "Choose period",
        group: "View",
        icon: CalendarRange,
        keywords: "analytics range days time",
        options: () =>
          RANGES.map(({ id, label }) => ({
            id,
            title: `Last ${label}`,
            selected: toRange(getLocation().query.get("range")) === id,
            run: () => setQuery({ range: id === "30d" ? null : id }),
          })),
      },
      {
        id: "analytics.project",
        title: "Choose project",
        group: "View",
        icon: FolderKanban,
        keywords: "analytics filter",
        options: () => [
          { id: ALL, title: "All projects", run: () => setQuery({ project: null }) },
          ...store
            .all("projects")
            .filter((each) => !each.archivedAt)
            .map((each) => ({ id: each.id, title: each.name, run: () => setQuery({ project: each.key }) })),
        ],
      },
    ],
    [],
  );
  useCommands(commands);

  const key = project?.key ?? null;
  return (
    <Page
      title="Analytics"
      scroll={false}
      filters={
        <>
          <span className="obsidian-analytics-dashboard is-inline w-auto! max-w-full">
            <Segmented
              label="Period"
              value={range}
              options={RANGES}
              onChange={(next) => setQuery({ range: next === "30d" ? null : next })}
            />
          </span>
          <DashboardFilterMenu
            label="Project"
            value={project?.key ?? ALL}
            options={[{ value: ALL, label: "All" }, ...projects.map((each) => ({ value: each.key, label: each.name }))]}
            onValueChange={(next) => setQuery({ project: next === ALL ? null : next })}
          />
          <span role="status" className="ml-1 text-xs tabular-nums text-subtle">
            {data && spanName(Date.parse(data.range.from), Date.parse(data.range.to))}
          </span>
        </>
      }
    >
      <AnalyticsSurface className="min-h-0 flex-1" scrollRef={scrollRef}>
        {unknown ? (
          <div className="flex flex-col items-start gap-3 py-6 text-sm text-muted">
            <p>There is no project with the key {wanted}. It may have been deleted.</p>
            <Button variant="secondary" size="sm" onClick={() => setQuery({ project: null })}>
              Show all projects
            </Button>
          </div>
        ) : (
          <>
            {error && (
              <div className="mb-3 rounded-lg border border-line">
                <LoadError what={data ? "newer numbers" : "the numbers"} error={error} retry={() => void refetch()} />
              </div>
            )}
            {(data || !error) && (
              // The old picture stays, dimmed, until the new one is complete.
              <div
                aria-busy={!data || isPlaceholderData}
                className={cn("flex flex-col gap-8 transition-opacity duration-150", isPlaceholderData && "opacity-55")}
              >
                <Issues data={data} project={key} />
                <Runs data={data} project={key} />
                <Projects data={data} project={key} />
              </div>
            )}
          </>
        )}
      </AnalyticsSurface>
    </Page>
  );
}
