import { type Analytics, FAILURE_REASON_LABEL, type FailureReason } from "@helix/contracts";
import type { ReactNode } from "react";
import { ChartCard, NotEnough } from "@/components/charts/chart-card.tsx";
import { FILL } from "@/components/charts/colors.ts";
import { bucketsOf, foldSum, groupSize, periodFilter } from "@/components/charts/time.ts";
import { useWidth } from "@/components/charts/use-width.ts";
import { ActivityChart, Card, Leaderboard, Legend } from "@/components/obsidian/analytics/parts.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { useRow } from "@/data/hooks.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { compactNumber, duration, money } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import { inProject, listLink } from "./figures.ts";
import { Figures, Group, Pair, type PartProps, Waiting } from "./frame.tsx";

export function Runs({ data, project }: PartProps) {
  return (
    <Group
      title="Agent runs"
      note="Success means a person approved it, or the checks passed in a clean checkout. What an agent says about itself does not count."
    >
      <Figures data={data} project={project} group="runs" />
      <Pair>
        <Outcomes data={data} project={project} />
        <Reasons data={data} project={project} />
      </Pair>
      <Agents data={data} project={project} />
    </Group>
  );
}

/**
 * The colours these outcomes have everywhere else. Undecided sits between good and bad, so the two never touch: they
 * are the pair that is hardest to tell apart.
 */
const OUTCOMES = [
  { id: "approved", label: "Approved", color: FILL.good },
  { id: "waiting", label: "Not decided", color: FILL.review },
  { id: "rejected", label: "Sent back", color: FILL.warn },
  { id: "failed", label: "Failed", color: FILL.bad },
  { id: "canceled", label: "Canceled", color: FILL.faint },
] as const;

function Outcomes({ data, project }: PartProps) {
  const [measure, width] = useWidth();
  const size = data ? groupSize(data.labels.length, width - 26, 12) : 1;
  const buckets = data ? bucketsOf(data.labels, data.range.bucket, size) : [];
  const series = OUTCOMES.map((outcome) => ({
    ...outcome,
    values: foldSum(data?.executions.map((each) => each[outcome.id]) ?? [], size),
  }));
  const present = series.filter((each) => each.values.some((value) => value > 0));
  const link = (i: number) =>
    listLink("/executions", [
      inProject(project),
      buckets[i] && periodFilter("created", buckets[i].from, buckets[i].to),
    ]);
  return (
    <ChartCard
      title="How runs ended"
      height={252}
      className="[&_.chart]:h-[252px]!"
      note="By the day they were started."
      hint="A bar opens those runs."
      legend={<Legend series={present} />}
      table={{
        columns: ["Period", ...OUTCOMES.map((outcome) => outcome.label)],
        rows: buckets.map((bucket, i) => ({
          id: bucket.from,
          href: link(i),
          cells: [bucket.name, ...series.map((each) => each.values[i])],
        })),
      }}
    >
      <div ref={measure}>
        {!data || width === 0 ? (
          <Waiting />
        ) : present.length === 0 ? (
          <NotEnough>No agent was started in this period.</NotEnough>
        ) : (
          <ActivityChart
            unit="Runs"
            labels={buckets.map((bucket) => bucket.label)}
            series={present}
            onSelect={(i) => navigate(link(i))}
          />
        )}
      </div>
    </ChartCard>
  );
}

function Reasons({ data, project }: PartProps) {
  return (
    <Card title="Why runs failed" className="min-w-0 pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7">
      <p className="mb-3 text-xs text-subtle">The reason recorded when a run stopped.</p>
      {!data ? (
        <Waiting />
      ) : data.failureReasons.length === 0 ? (
        <NotEnough>No run failed in this period.</NotEnough>
      ) : (
        <Leaderboard
          rows={data.failureReasons.map(({ reason, count }) => ({
            id: reason,
            name: (
              <Link
                href={listLink("/executions", [
                  inProject(project),
                  "state:failed",
                  `reason:${reason}`,
                  periodFilter("created", data.range.from),
                ])}
                className="hover:underline hover:underline-offset-3"
              >
                {FAILURE_REASON_LABEL[reason as FailureReason] ?? reason}
              </Link>
            ),
            value: count,
            valueLabel: count,
            color: FILL.quiet,
          }))}
        />
      )}
    </Card>
  );
}

const COLUMNS = [
  "Agent",
  "Runs",
  "Approved",
  "Failed",
  "Claims that did not hold",
  "Median time",
  "Reported cost",
  "Lines changed",
];
function Agents({ data, project }: PartProps) {
  return (
    <Card title="Agents compared" className="min-w-0 overflow-hidden pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7">
      <p className="mb-3 text-xs text-pretty text-subtle">
        A claim did not hold when the agent reported success and HELIX's own checks failed. Time runs until the result
        was handed in. Cost is what the agent reported, never an estimate.
      </p>
      {!data ? (
        <Waiting height={120} />
      ) : data.agents.length === 0 ? (
        <p className="pb-1.5 text-sm text-muted">No agent was started in this period.</p>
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
                      "h-8 px-3 font-normal whitespace-nowrap",
                      i === 0 ? "sticky left-0 z-[1] bg-surface pl-4 text-left" : "text-right last:pr-4",
                    )}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.agents.map((agent) => (
                <AgentRow key={agent.agentId} row={agent} from={data.range.from} project={project} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
function AgentRow({ row, from, project }: { row: Analytics["agents"][number]; from: string; project: string | null }) {
  const agent = useRow("agents", row.agentId);
  const target = { type: "agent", id: row.agentId } as const;
  const list = (filter: string | null, value: ReactNode, tone?: string) => (
    <Link
      href={listLink("/executions", [
        inProject(project),
        `agent:${row.agentId}`,
        filter,
        periodFilter("created", from),
      ])}
      className={cn("rounded-sm hover:underline hover:underline-offset-3", tone)}
    >
      {value}
    </Link>
  );
  const share = (part: number) => (
    <>
      {part}
      <span className="ml-1.5 inline-block w-8 text-xs text-subtle">{Math.round((part / row.runs) * 100)}%</span>
    </>
  );
  return (
    <tr className="border-t border-line [&>td]:h-(--hx-row) [&>td]:px-3 [&>td]:text-right [&>td]:whitespace-nowrap [&>td]:tabular-nums [&>td:last-child]:pr-4">
      <th scope="row" className="sticky left-0 z-[1] bg-surface pr-3 pl-4 text-left font-medium">
        <Link
          href={hrefFor(target)}
          data-obj={refKey(target)}
          className="inline-flex items-center gap-2 whitespace-nowrap"
        >
          {agent && <AgentMark kind={agent.kind} />}
          {agent?.name ?? "A deleted agent"}
        </Link>
      </th>
      <td>{list(null, row.runs)}</td>
      <td>{list("review:approved", share(row.approved))}</td>
      <td>{list("state:failed", share(row.failed))}</td>
      <td>
        {row.unverifiedClaims > 0 ? (
          list("flag:claims_unverified", row.unverifiedClaims, "font-medium text-warn")
        ) : (
          <span className="text-subtle">None</span>
        )}
      </td>
      <td>{row.medianMinutes === null ? <Unknown>Not known</Unknown> : duration(row.medianMinutes * 60_000)}</td>
      <td>{row.costUsd === null ? <Unknown>Not reported</Unknown> : money(row.costUsd)}</td>
      <td>
        <span className="text-good">+{compactNumber(row.additions)}</span>{" "}
        <span className="text-bad">−{compactNumber(row.deletions)}</span>
      </td>
    </tr>
  );
}
const Unknown = ({ children }: { children: ReactNode }) => <span className="text-subtle">{children}</span>;
