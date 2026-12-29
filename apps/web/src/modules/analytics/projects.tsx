import type { Analytics } from "@helix/contracts";
import type { ReactNode } from "react";
import { HealthBadge } from "@/components/charts/health.tsx";
import { periodFilter } from "@/components/charts/time.ts";
import { Card, Sparkline } from "@/components/obsidian/analytics/parts.tsx";
import { ProjectMark } from "@/components/ui/basics.tsx";
import { useRow } from "@/data/hooks.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { listLink } from "./figures.ts";
import { Group, type PartProps, Waiting } from "./frame.tsx";

const COLUMNS = ["Project", "Health", "Open", "Critical", "Opened", "Resolved", "Reopened", "Activity"];

export function Projects({ data }: PartProps) {
  return (
    <Group title="Projects">
      <Card
        title="Health and what led to it"
        className="min-w-0 overflow-hidden pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7"
      >
        <p className="mb-3 text-xs text-pretty text-subtle">
          Critical issues that are open, more open issues than at the start, and many reopened ones each count against a
          project.
        </p>
        {!data ? (
          <Waiting height={160} />
        ) : data.projects.length === 0 ? (
          <p className="pb-1.5 text-sm text-muted">There is no project yet.</p>
        ) : (
          <div className="-mx-4 -mb-3 overflow-x-auto border-t border-line">
            <table className="w-full border-collapse text-sm">
              <thead className="text-xs text-subtle">
                <tr>
                  {COLUMNS.map((column, i) => (
                    <th
                      key={column}
                      scope="col"
                      className={cn(
                        "h-8 px-3 font-normal whitespace-nowrap last:pr-4",
                        i === 0 && "sticky left-0 z-[1] bg-surface pl-4",
                        i < 2 ? "text-left" : "text-right",
                      )}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.projects.map((each) => (
                  <ProjectRow key={each.projectId} each={each} from={data.range.from} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </Group>
  );
}
function ProjectRow({ each, from }: { each: Analytics["projects"][number]; from: string }) {
  const project = useRow("projects", each.projectId);
  const target = { type: "project", id: each.projectId } as const;
  const list = (value: ReactNode, ...filters: string[]) => (
    <Link
      href={listLink("/issues", [`project:${project?.key ?? each.projectId}`, ...filters])}
      className="rounded-sm hover:underline hover:underline-offset-3"
    >
      {value}
    </Link>
  );
  return (
    <tr className="border-t border-line [&>td]:px-3 [&>td]:py-2 [&>td]:text-right [&>td]:whitespace-nowrap [&>td]:tabular-nums [&>td:last-child]:pr-4">
      <th scope="row" className="sticky left-0 z-[1] bg-surface py-2 pr-3 pl-4 text-left font-medium">
        <Link
          href={hrefFor(target)}
          data-obj={refKey(target)}
          className="inline-flex items-center gap-2 whitespace-nowrap"
        >
          <ProjectMark project={project} />
          {project?.name ?? "A deleted project"}
        </Link>
      </th>
      <td className="min-w-64 text-left! whitespace-normal!">
        <span className="flex items-baseline gap-2">
          <HealthBadge health={each.health} />
          <span className="text-xs text-pretty text-muted">{each.reasons.join(". ")}.</span>
        </span>
      </td>
      <td>{list(each.open, "is:open")}</td>
      <td>{list(each.critical, "is:open", "severity:critical")}</td>
      <td>{list(each.opened, periodFilter("created", from))}</td>
      <td>{list(each.resolved, "status:resolved", periodFilter("resolved", from))}</td>
      <td>{list(each.reopened, "is:reopened", periodFilter("updated", from))}</td>
      <td>
        <span
          className="ml-auto block w-28 [&_.spark]:mt-0! [&_.spark]:h-5!"
          data-tip={`${each.activity.reduce((sum, value) => sum + value, 0).toLocaleString("en-US")} recorded changes`}
        >
          <Sparkline data={each.activity} tone="neutral" />
        </span>
      </td>
    </tr>
  );
}
