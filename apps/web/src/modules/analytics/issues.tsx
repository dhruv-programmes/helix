import { type Analytics, SEVERITY_LABEL } from "@helix/contracts";
import { ChartCard, NotEnough } from "@/components/charts/chart-card.tsx";
import { FILL } from "@/components/charts/colors.ts";
import { FLOW_SERIES, FlowBars } from "@/components/charts/flow-bars.tsx";
import { Plot, TooltipRows } from "@/components/charts/plot.tsx";
import { bucketsOf, foldSum, groupSize, periodFilter } from "@/components/charts/time.ts";
import { useWidth } from "@/components/charts/use-width.ts";
import { Card, Leaderboard, Legend, Sparkline } from "@/components/obsidian/analytics/parts.tsx";
import { SeverityIcon } from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { hours, plural } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import { hasCourse, inProject, listLink, periodOf } from "./figures.ts";
import { Figures, Group, Pair, type PartProps, Waiting } from "./frame.tsx";

export function Issues({ data, project }: PartProps) {
  return (
    <Group title="Issues">
      <Figures data={data} project={project} group="issues" />
      <Pair>
        <Flow data={data} project={project} />
        <OpenOverTime data={data} project={project} />
        <TimeToResolve data={data} project={project} />
        <Severity data={data} project={project} />
      </Pair>
      <Recurring data={data} project={project} />
    </Group>
  );
}

function Flow({ data, project }: PartProps) {
  const [measure, width] = useWidth();
  const size = data ? groupSize(data.labels.length, width - 24, 12) : 1;
  const buckets = data ? bucketsOf(data.labels, data.range.bucket, size) : [];
  const opened = foldSum(data?.issueFlow.map((each) => each.opened) ?? [], size);
  const resolved = foldSum(data?.issueFlow.map((each) => each.resolved) ?? [], size);
  const link = (i: number) =>
    listLink("/issues", [inProject(project), buckets[i] && periodFilter("created", buckets[i].from, buckets[i].to)]);
  const total = opened.concat(resolved).reduce((sum, value) => sum + value, 0);
  return (
    <ChartCard
      title="Opened and resolved"
      hint="A bar opens the issues created then."
      legend={<Legend series={FLOW_SERIES} />}
      table={{
        columns: ["Period", "Opened", "Resolved"],
        rows: buckets.map((bucket, i) => ({
          id: bucket.from,
          href: link(i),
          cells: [bucket.name, opened[i], resolved[i]],
        })),
      }}
    >
      <div ref={measure}>
        {!data || width === 0 ? (
          <Waiting />
        ) : total === 0 ? (
          <NotEnough>No issue was opened or resolved in this period.</NotEnough>
        ) : (
          <FlowBars
            buckets={buckets}
            opened={opened}
            resolved={resolved}
            height={196}
            onSelect={(i) => navigate(link(i))}
          />
        )}
      </div>
    </ChartCard>
  );
}

function OpenOverTime({ data, project }: PartProps) {
  const buckets = data ? bucketsOf(data.labels, data.range.bucket) : [];
  const open = data?.issueFlow.map((each) => each.open) ?? [];
  const describe = (i: number) => `${buckets[i]?.name}: ${plural(open[i] ?? 0, "issue")} open at the end`;
  return (
    <ChartCard
      title="Open issues"
      note={data ? `At the end of each ${data.range.bucket}.` : " "}
      table={{
        columns: ["Period", "Open at the end"],
        rows: buckets.map((bucket, i) => ({ id: bucket.from, cells: [bucket.name, open[i]] })),
      }}
    >
      {!data ? (
        <Waiting />
      ) : open.every((value) => value === 0) ? (
        <NotEnough>No issue was open in this period.</NotEnough>
      ) : (
        <Plot
          label="Open issues over time"
          shape={{ kind: "line", buckets, values: open, color: "var(--hx-ink)", format: String, labelWidth: 30 }}
          describe={describe}
          tooltip={(i) => (
            <TooltipRows
              title={buckets[i]?.name ?? ""}
              rows={[
                ["Open at the end", open[i]],
                ["Opened", data.issueFlow[i]?.opened],
                ["Resolved", data.issueFlow[i]?.resolved],
              ]}
            />
          )}
          onSelect={() => navigate(listLink("/issues", [inProject(project), "is:open"]))}
        />
      )}
    </ChartCard>
  );
}

/** As tall as the list of severities beside it. */
const TALL = 252;
const HOUR_STEPS = [1, 2, 4, 6, 12, 24, 48, 96, 168, 240, 480, 720, 1440, 2160, 4320, 8760];
const axisHours = (value: number) => (value === 0 ? "0" : value < 48 ? `${value} h` : `${Math.round(value / 24)} d`);
function TimeToResolve({ data, project }: PartProps) {
  const buckets = data ? bucketsOf(data.labels, data.range.bucket) : [];
  const median = data?.resolutionHours.map((each) => each.p50) ?? [];
  const slow = data?.resolutionHours.map((each) => each.p90) ?? [];
  const count = (i: number) => data?.issueFlow[i]?.resolved ?? 0;
  const say = (value: number | null | undefined) => (typeof value === "number" ? hours(value) : "–");
  const link = (i: number) =>
    listLink("/issues", [
      inProject(project),
      "status:resolved",
      buckets[i] && periodFilter("resolved", buckets[i].from, buckets[i].to),
    ]);
  return (
    <ChartCard
      title="Time to resolve"
      height={TALL}
      note="From creation to resolution. The dot is the median; 9 in 10 were faster than the top of its line."
      table={{
        columns: ["Period", "Median", "9 in 10 within", "Issues"],
        rows: buckets.flatMap((bucket, i) =>
          typeof median[i] === "number"
            ? [{ id: bucket.from, href: link(i), cells: [bucket.name, say(median[i]), say(slow[i]), count(i)] }]
            : [],
        ),
      }}
    >
      {!data ? (
        <Waiting />
      ) : !hasCourse(median) ? (
        <NotEnough>
          {median.every((value) => value === null)
            ? "Nothing was resolved in this period."
            : `Issues were resolved on only ${plural(median.filter((value) => value !== null).length, data.range.bucket)}. Choose a longer period to see a course.`}
        </NotEnough>
      ) : (
        <Plot
          label="Time to resolve over time"
          height={TALL}
          shape={{
            kind: "range",
            buckets,
            values: median,
            upper: slow,
            color: FILL.strong,
            format: axisHours,
            labelWidth: 38,
            steps: HOUR_STEPS,
          }}
          describe={(i) =>
            count(i) === 0
              ? `${buckets[i]?.name}: nothing was resolved`
              : `${buckets[i]?.name}: median ${say(median[i])}, 9 in 10 within ${say(slow[i])}, of ${plural(count(i), "issue")}`
          }
          tooltip={(i) => (
            <TooltipRows
              title={buckets[i]?.name ?? ""}
              rows={
                count(i) === 0
                  ? [["Resolved", 0]]
                  : [
                      ["Median", say(median[i])],
                      ["9 in 10 within", say(slow[i])],
                      ["Issues", count(i)],
                    ]
              }
            />
          )}
          onSelect={(i) => navigate(link(i))}
        />
      )}
    </ChartCard>
  );
}

function Severity({ data, project }: PartProps) {
  const total = data?.severity.reduce((sum, each) => sum + each.open + each.resolved, 0) ?? 0;
  return (
    <Card title="Severity" className="min-w-0 pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7">
      <p className="mb-3 text-xs text-subtle">{data ? `Open now, and resolved in ${periodOf(data)}.` : " "}</p>
      {!data ? (
        <Waiting />
      ) : total === 0 ? (
        <NotEnough>No issue is open, and none was resolved in this period.</NotEnough>
      ) : (
        <Leaderboard
          rows={data.severity
            .filter((each) => each.severity !== null || each.open + each.resolved > 0)
            .map(({ severity, open, resolved }) => {
              const filter = severity ? `severity:${severity}` : "no:severity";
              return {
                id: severity ?? "none",
                mark: severity ? (
                  <SeverityIcon severity={severity} />
                ) : (
                  <span
                    aria-hidden="true"
                    className="size-3.5 shrink-0 rounded-full border border-dashed border-line-strong"
                  />
                ),
                name: (
                  <Link
                    href={listLink("/issues", [inProject(project), "is:open", filter])}
                    className="hover:underline hover:underline-offset-3"
                  >
                    {severity ? SEVERITY_LABEL[severity] : "Not set"}
                  </Link>
                ),
                value: open,
                valueLabel: (
                  <>
                    {open} open,{" "}
                    <Link
                      href={listLink("/issues", [
                        inProject(project),
                        "status:resolved",
                        filter,
                        periodFilter("resolved", data.range.from),
                      ])}
                      className="hover:text-ink hover:underline hover:underline-offset-3"
                    >
                      {resolved} resolved
                    </Link>
                  </>
                ),
                color: severity === "critical" ? FILL.bad : FILL.quiet,
              };
            })}
        />
      )}
    </Card>
  );
}

function Recurring({ data, project }: PartProps) {
  return (
    <Card
      title="Errors that keep coming back"
      className="min-w-0 overflow-hidden pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7"
      action={
        <Link href={`/feedback?${new URLSearchParams({ tab: "errors" })}`} className="link-more shrink-0">
          All errors
        </Link>
      }
    >
      <p className="mb-3 text-xs text-subtle">
        {data
          ? `${data.recurring.length > 1 ? `The ${data.recurring.length} most frequent` : "The most frequent"} in ${periodOf(data)}, without ignored ones.`
          : " "}
      </p>
      {!data ? (
        <Waiting height={240} />
      ) : data.recurring.length === 0 ? (
        <p className="pb-1.5 text-sm text-muted">
          No error came in more than once{project ? " in this project" : ""}. Errors arrive from applications that use
          the widget or the SDK.
        </p>
      ) : (
        <ul className="-mx-4 -mb-3 border-t border-line">
          {data.recurring.map((each) => (
            <ErrorRow key={each.errorGroupId} each={each} />
          ))}
        </ul>
      )}
    </Card>
  );
}
function ErrorRow({ each }: { each: Analytics["recurring"][number] }) {
  const group = useRow("errorGroups", each.errorGroupId);
  const target = { type: "error_group", id: each.errorGroupId } as const;
  return (
    <li className="relative flex min-h-(--hx-row) items-center gap-3 border-b border-line px-4 text-sm transition-colors last:border-b-0 hover:bg-hover">
      <Link
        href={`/errors/${each.errorGroupId}`}
        data-obj={refKey(target)}
        className="absolute inset-0 -outline-offset-2!"
      >
        <span className="sr-only">
          {group?.title ?? "An error that was deleted"}, {plural(each.count, "time")}
        </span>
      </Link>
      <span className="min-w-0 flex-1 truncate font-mono text-xs">{group?.title ?? "An error that was deleted"}</span>
      <span className="relative z-[1] flex w-20 shrink-0 justify-end text-xs">
        {group?.issueId ? <LinkedIssue id={group.issueId} /> : <span className="text-subtle">No issue yet</span>}
      </span>
      <span className="hidden w-28 shrink-0 [&_.spark]:mt-0! [&_.spark]:h-5! @[620px]/page:block">
        <Sparkline data={each.series} tone="neutral" />
      </span>
      <span className="w-12 shrink-0 text-right tabular-nums">{each.count.toLocaleString("en-US")}</span>
    </li>
  );
}
/** Only its key: the error's own title is beside it and says the same. */
function LinkedIssue({ id }: { id: string }) {
  const issue = useRow("issues", id);
  return <ObjectLink target={{ type: "issue", id }}>{issue?.identifier ?? "Deleted"}</ObjectLink>;
}
