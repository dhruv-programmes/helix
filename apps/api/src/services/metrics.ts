import {
  type Analytics,
  type FailureReason,
  ISSUE_STATUSES,
  isOpenStatus,
  type QueryOf,
  SEVERITIES,
} from "@helix/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";

/**
 * Every number here is counted from stored records at the moment of asking. Definitions:
 *   opened     issues created in the period
 *   resolved   issues that reached Resolved in the period and were not reopened again within it, each counted once.
 *              Closing as a duplicate or won't fix lowers the open count but is not a resolution
 *   resolution time   from creation to that resolution, so reopening an issue lengthens it instead of restarting it
 *   reopened   times an issue went from resolved or closed back to an open status
 *   executions grouped by the day they were dispatched, whatever day they ended
 */

type AnalyticsRange = NonNullable<QueryOf<"analytics.get">["range"]>;

const DAY = 86_400_000;
const RANGES: Record<AnalyticsRange, { bucketDays: number; buckets: number }> = {
  "7d": { bucketDays: 1, buckets: 7 },
  "30d": { bucketDays: 1, buckets: 30 },
  "90d": { bucketDays: 1, buckets: 90 },
  // 52 whole weeks ending today, so no bucket covers fewer days than its neighbours.
  "365d": { bucketDays: 7, buckets: 52 },
};
const RECURRING_LIMIT = 10;

const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
const OPEN = list(ISSUE_STATUSES.filter(isOpenStatus));
const DONE = list(ISSUE_STATUSES.filter((status) => !isOpenStatus(status)));

type Project = Analytics["projects"][number];

/** Derived only from counts that are shown next to it, and always with the facts that led to it. */
export function projectHealth(
  facts: Pick<Project, "critical" | "resolved" | "reopened"> & { openChange: number; days: number },
) {
  const { critical, resolved, reopened, openChange, days } = facts;
  const then = days > 360 ? "a year ago" : `${days} days ago`;
  const reasons: string[] = [];
  let concerns = 0;
  if (critical > 0) {
    concerns += critical >= 3 ? 2 : 1;
    reasons.push(critical === 1 ? "1 critical issue is open" : `${critical} critical issues are open`);
  }
  if (openChange >= 5) {
    concerns += 1;
    reasons.push(`${openChange} more issues are open than ${then}`);
  }
  if (reopened >= 2 && reopened * 5 >= resolved) {
    concerns += 1;
    reasons.push(`${reopened} issues were reopened, against ${resolved} resolved`);
  }
  if (concerns === 0) {
    reasons.push("No critical issue is open");
    if (openChange < 0) reasons.push(`${-openChange} fewer issues are open than ${then}`);
  }
  const health: Project["health"] = concerns >= 2 ? "poor" : concerns === 1 ? "watch" : "good";
  return { health, reasons };
}

export async function loadMetrics(
  ctx: AppContext,
  workspaceId: string,
  options: { range: AnalyticsRange; projectId?: string | undefined; now?: Date },
): Promise<Analytics> {
  const { bucketDays, buckets } = RANGES[options.range];
  const to = options.now ?? new Date();
  const today = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  const from = new Date(today - (buckets * bucketDays - 1) * DAY);
  /** As long as the period itself, including the part of today that has passed, so the two compare fairly. */
  const before = new Date(2 * from.getTime() - to.getTime());

  const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;
  const inProject = (column: SQL) => (options.projectId ? sql`and ${column} = ${options.projectId}` : sql``);
  /** Bucket number, or -1 for the previous period. Periods are half-open: a record at `from` belongs to this one. */
  const bucketOf = (column: SQL) =>
    sql`case when ${column} < ${at(from)} then -1 else floor(date_part('epoch', ${column} - ${at(from)}) / ${bucketDays * 86_400})::int end`;
  const compared = (column: SQL) => sql`${column} >= ${at(before)} and ${column} < ${at(to)}`;
  const rows = <T extends Record<string, unknown>>(query: SQL) => ctx.handle.rows<T>(query);

  const [openNow, moves, resolutions, counts, runs, agents, failures, recurring, activity, projects, history] =
    await Promise.all([
      rows<{ project_id: string; severity: string | null; n: number }>(sql`
        select project_id, severity, count(*)::int as n from issues
        where workspace_id = ${workspaceId} and status in (${OPEN}) ${inProject(sql`project_id`)}
        group by 1, 2`),
      // Unbounded above: the open count at an earlier time is today's count with every later move undone. Moves between
      // two open or two finished statuses change none of these numbers, and they are most of the table.
      rows<{ project_id: string; bucket: number; opened: number; reopened: number; net: number }>(sql`
        select i.project_id,
          case when t.at >= ${at(to)} then ${buckets}::int else ${bucketOf(sql`t.at`)} end as bucket,
          count(*) filter (where t.from_status is null)::int as opened,
          count(*) filter (where t.from_status in (${DONE}) and t.to_status in (${OPEN}))::int as reopened,
          sum((t.to_status in (${OPEN}))::int - coalesce((t.from_status in (${OPEN}))::int, 0))::int as net
        from issue_transitions t join issues i on i.id = t.issue_id and i.workspace_id = ${workspaceId}
        where t.workspace_id = ${workspaceId} and t.at >= ${at(before)}
          and (t.from_status is null or (t.from_status in (${DONE})) <> (t.to_status in (${DONE})))
          ${inProject(sql`i.project_id`)}
        group by 1, 2`),
      rows<{
        this_period: boolean;
        bucket: number | null;
        project_id: string | null;
        severity: string | null;
        by: number;
        n: number;
        p50: number;
        p90: number;
      }>(sql`
        with last as (
          select issue_id, at >= ${at(from)} as this_period,
            max(at) filter (where to_status = 'resolved' and from_status is not null) as resolved_at,
            max(at) filter (where from_status in (${DONE}) and to_status in (${OPEN})) as reopened_at
          from issue_transitions
          where workspace_id = ${workspaceId} and ${compared(sql`at`)}
            and (to_status = 'resolved' or from_status in (${DONE}))
          group by 1, 2
        ), held as (
          select l.this_period, ${bucketOf(sql`l.resolved_at`)} as bucket, i.project_id, i.severity,
            date_part('epoch', l.resolved_at - i.created_at) / 3600 as hours
          from last l join issues i on i.id = l.issue_id and i.workspace_id = ${workspaceId}
          where l.resolved_at is not null and (l.reopened_at is null or l.reopened_at < l.resolved_at)
            ${inProject(sql`i.project_id`)}
        )
        select this_period, bucket, project_id, severity,
          grouping(bucket, project_id, severity)::int as by, count(*)::int as n,
          percentile_cont(0.5) within group (order by hours) as p50,
          percentile_cont(0.9) within group (order by hours) as p90
        from held
        group by grouping sets ((this_period), (this_period, bucket), (this_period, project_id), (this_period, severity))`),
      rows<{ kind: "feedback" | "merged" | "checks"; bucket: number; n: number; failed: number }>(sql`
        select 'feedback' as kind, ${bucketOf(sql`created_at`)} as bucket, count(*)::int as n, 0 as failed
        from feedback
        where workspace_id = ${workspaceId} and ${compared(sql`created_at`)} ${inProject(sql`project_id`)}
        group by 2
        union all
        select 'merged', ${bucketOf(sql`merged_at`)}, count(*)::int, 0
        from pull_requests
        where workspace_id = ${workspaceId} and ${compared(sql`merged_at`)} ${inProject(sql`project_id`)}
        group by 2
        union all
        select 'checks', ${bucketOf(sql`coalesce(v.finished_at, v.created_at)`)}, count(*)::int,
          count(*) filter (where v.status = 'failed')::int
        from verifications v join executions x on x.id = v.execution_id and x.workspace_id = ${workspaceId}
        where v.workspace_id = ${workspaceId} and v.level in ('automated_tests', 'independent')
          -- Only a pass can become stale, when the change moves on. It still was one.
          and v.status in ('passed', 'failed', 'stale') and ${compared(sql`coalesce(v.finished_at, v.created_at)`)}
          ${inProject(sql`x.project_id`)}
        group by 2`),
      // Success is a person's approval, or passing independent checks that nobody overruled. Never the agent's word.
      rows<{
        bucket: number;
        n: number;
        approved: number;
        rejected: number;
        failed: number;
        canceled: number;
        judged: number;
        succeeded: number;
      }>(sql`
        select ${bucketOf(sql`created_at`)} as bucket, count(*)::int as n,
          count(*) filter (where review = 'approved')::int as approved,
          count(*) filter (where review in ('rejected', 'changes_requested'))::int as rejected,
          count(*) filter (where review is null and state = 'failed')::int as failed,
          count(*) filter (where review is null and state = 'canceled')::int as canceled,
          count(*) filter (where review is not null or state = 'failed'
            or (state in ('ready', 'completed') and evidence->>'independent' in ('passed', 'failed', 'stale')))::int
            as judged,
          count(*) filter (where review = 'approved'
            or (review is null and state in ('ready', 'completed')
              and evidence->>'independent' in ('passed', 'stale')))::int as succeeded
        from executions
        where workspace_id = ${workspaceId} and ${compared(sql`created_at`)} ${inProject(sql`project_id`)}
        group by 1`),
      // An agent's work ends when it hands in its result; `finished_at` can include days of waiting for a reviewer.
      rows<{
        agent_id: string;
        runs: number;
        approved: number;
        failed: number;
        unverified: number;
        minutes: number | null;
        cost: number | null;
        additions: number;
        deletions: number;
      }>(sql`
        select x.agent_id, count(*)::int as runs,
          count(*) filter (where x.review = 'approved')::int as approved,
          count(*) filter (where x.state = 'failed')::int as failed,
          count(*) filter (where x.evidence->>'agent_report' = 'passed'
            and 'failed' in (x.evidence->>'automated_tests', x.evidence->>'independent'))::int as unverified,
          percentile_cont(0.5) within group (
            order by date_part('epoch', least(r.at, x.finished_at) - x.started_at) / 60) as minutes,
          sum((x.usage->>'costUsd')::float8) as cost,
          sum(x.additions)::int as additions, sum(x.deletions)::int as deletions
        from executions x
        left join (
          select execution_id, min(created_at) as at from verifications
          where workspace_id = ${workspaceId} and level = 'agent_report' group by 1
        ) r on r.execution_id = x.id
        where x.workspace_id = ${workspaceId} and x.created_at >= ${at(from)} and x.created_at < ${at(to)}
          ${inProject(sql`x.project_id`)}
        group by 1 order by runs desc, x.agent_id`),
      rows<{ reason: FailureReason; count: number }>(sql`
        select coalesce(failure_reason, 'internal') as reason, count(*)::int as count from executions
        where workspace_id = ${workspaceId} and state = 'failed'
          and created_at >= ${at(from)} and created_at < ${at(to)} ${inProject(sql`project_id`)}
        group by 1 order by 2 desc, 1`),
      // Raw occurrences are thinned out, so this reads the hourly counts.
      rows<{ id: string; bucket: number; n: number }>(sql`
        with seen as (
          select g.id, ${bucketOf(sql`c.hour`)} as bucket, sum(c.count)::int as n
          from error_counts c
          join error_groups g on g.workspace_id = c.workspace_id and g.id = c.error_group_id
          where c.workspace_id = ${workspaceId}
            and c.hour >= ${at(from)} and c.hour < ${at(to)} and g.ignored_at is null
            ${inProject(sql`g.project_id`)}
          group by 1, 2
        ), top as (
          select id, sum(n) as total from seen group by 1 having sum(n) > 1
          order by 2 desc, 1 limit ${RECURRING_LIMIT}
        )
        select id, bucket, n from seen join top using (id) order by total desc, id`),
      rows<{ project_id: string; bucket: number; n: number }>(sql`
        select project_id, ${bucketOf(sql`created_at`)} as bucket, count(*)::int as n from activity
        where workspace_id = ${workspaceId} and project_id is not null
          and created_at >= ${at(from)} and created_at < ${at(to)} ${inProject(sql`project_id`)}
        group by 1, 2`),
      rows<{ id: string }>(sql`
        select id from projects
        where workspace_id = ${workspaceId} and ${options.projectId ? sql`id = ${options.projectId}` : sql`archived_at is null`}
        order by name, id`),
      // Whether anything was recorded before this period. Without that, "up from 0" would be made up.
      rows<{ issues: boolean; executions: boolean; pulls: boolean; feedback: boolean }>(sql`
        select
          exists(select 1 from issues where workspace_id = ${workspaceId} and created_at < ${at(from)} ${inProject(sql`project_id`)}) as issues,
          exists(select 1 from executions where workspace_id = ${workspaceId} and created_at < ${at(from)} ${inProject(sql`project_id`)}) as executions,
          exists(select 1 from pull_requests where workspace_id = ${workspaceId} and created_at < ${at(from)} ${inProject(sql`project_id`)}) as pulls,
          exists(select 1 from feedback where workspace_id = ${workspaceId} and created_at < ${at(from)} ${inProject(sql`project_id`)}) as feedback`),
    ]);

  /** One value per bucket; the previous period is read separately. */
  const series = <R extends { bucket: number | null }>(source: R[], value: (row: R) => number) => {
    const out = new Array<number>(buckets).fill(0);
    for (const row of source)
      if (row.bucket !== null && row.bucket >= 0 && row.bucket < buckets)
        out[row.bucket] = (out[row.bucket] ?? 0) + value(row);
    return out;
  };
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const earlier = <R extends { bucket: number | null }>(source: R[], value: (row: R) => number) =>
    sum(source.filter((row) => row.bucket === -1).map(value));
  const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

  const had = history[0] ?? { issues: false, executions: false, pulls: false, feedback: false };
  const counted = <R extends { bucket: number | null }>(
    id: Analytics["metrics"][number]["id"],
    source: R[],
    value: (row: R) => number,
    comparable: boolean,
  ): Analytics["metrics"][number] => {
    const values = series(source, value);
    const total = sum(values);
    const before = earlier(source, value);
    return {
      id,
      value: total,
      previous: comparable ? before : null,
      series: values,
      sample: total,
      previousSample: before,
    };
  };
  const rate = <R extends { bucket: number | null }>(
    id: Analytics["metrics"][number]["id"],
    source: R[],
    part: (row: R) => number,
    whole: (row: R) => number,
  ): Analytics["metrics"][number] => {
    const [parts, wholes] = [series(source, part), series(source, whole)];
    return {
      id,
      value: ratio(sum(parts), sum(wholes)),
      previous: ratio(earlier(source, part), earlier(source, whole)),
      series: parts.map((value, i) => ratio(value, wholes[i] ?? 0)),
      sample: sum(wholes),
      previousSample: earlier(source, whole),
    };
  };

  // `grouping` sets a bit for every column a row is not grouped by: bucket 4, project 2, severity 1.
  const [byBucket, byProject, bySeverity] = [3, 5, 6].map((by) => resolutions.filter((row) => row.by === by));
  const overall = resolutions.filter((row) => row.by === 7);
  const [median, medianBefore] = [overall.find((r) => r.this_period), overall.find((r) => !r.this_period)];
  const hours = Array.from({ length: buckets }, (_, i) => {
    const row = byBucket?.find((r) => r.this_period && r.bucket === i);
    return { p50: row?.p50 ?? null, p90: row?.p90 ?? null };
  });

  const opened = series(moves, (row) => row.opened);
  const resolved = series(byBucket ?? [], (row) => row.n);
  const net = series(moves, (row) => row.net);
  let open = sum(openNow.map((row) => row.n)) - sum(moves.filter((row) => row.bucket >= buckets).map((row) => row.net));
  const openAtEnd = new Array<number>(buckets).fill(0);
  for (let i = buckets - 1; i >= 0; i--) {
    openAtEnd[i] = open;
    open -= net[i] ?? 0;
  }

  const checks = counts.filter((row) => row.kind === "checks");
  const recurringIds = [...new Set(recurring.map((row) => row.id))];
  return {
    range: { from: from.toISOString(), to: to.toISOString(), bucket: bucketDays === 1 ? "day" : "week" },
    labels: Array.from({ length: buckets }, (_, i) =>
      new Date(from.getTime() + i * bucketDays * DAY).toISOString().slice(0, 10),
    ),
    metrics: [
      counted("opened", moves, (row) => row.opened, had.issues),
      counted("resolved", byBucket ?? [], (row) => row.n, had.issues),
      {
        id: "median_resolution_hours",
        value: median?.p50 ?? null,
        previous: medianBefore?.p50 ?? null,
        series: hours.map((row) => row.p50),
        sample: median?.n ?? 0,
        previousSample: medianBefore?.n ?? 0,
      },
      counted("reopened", moves, (row) => row.reopened, had.issues),
      counted("executions", runs, (row) => row.n, had.executions),
      rate(
        "execution_success_rate",
        runs,
        (row) => row.succeeded,
        (row) => row.judged,
      ),
      rate(
        "verification_failure_rate",
        checks,
        (row) => row.failed,
        (row) => row.n,
      ),
      counted(
        "pull_requests_merged",
        counts.filter((row) => row.kind === "merged"),
        (row) => row.n,
        had.pulls,
      ),
      counted(
        "feedback",
        counts.filter((row) => row.kind === "feedback"),
        (row) => row.n,
        had.feedback,
      ),
    ],
    issueFlow: opened.map((value, i) => ({ opened: value, resolved: resolved[i] ?? 0, open: openAtEnd[i] ?? 0 })),
    severity: [...SEVERITIES, null].map((severity) => ({
      severity,
      open: sum(openNow.filter((row) => row.severity === severity).map((row) => row.n)),
      resolved: bySeverity?.find((row) => row.this_period && row.severity === severity)?.n ?? 0,
    })),
    resolutionHours: hours,
    executions: Array.from({ length: buckets }, (_, i) => {
      const row = runs.find((r) => r.bucket === i);
      if (!row) return { approved: 0, rejected: 0, failed: 0, canceled: 0, waiting: 0 };
      const { approved, rejected, failed, canceled } = row;
      // Still being worked on, or handed in and waiting for a decision.
      return { approved, rejected, failed, canceled, waiting: row.n - approved - rejected - failed - canceled };
    }),
    agents: agents.map((row) => ({
      agentId: row.agent_id,
      runs: row.runs,
      approved: row.approved,
      failed: row.failed,
      unverifiedClaims: row.unverified,
      medianMinutes: row.minutes,
      costUsd: row.cost,
      additions: row.additions,
      deletions: row.deletions,
    })),
    recurring: recurringIds.map((errorGroupId) => {
      const values = series(
        recurring.filter((row) => row.id === errorGroupId),
        (row) => row.n,
      );
      return { errorGroupId, count: sum(values), series: values };
    }),
    failureReasons: failures,
    projects: projects.map(({ id }) => {
      const own = moves.filter((row) => row.project_id === id);
      const nowOpen = openNow.filter((row) => row.project_id === id);
      const facts = {
        open: sum(nowOpen.map((row) => row.n)),
        critical: sum(nowOpen.filter((row) => row.severity === "critical").map((row) => row.n)),
        opened: sum(series(own, (row) => row.opened)),
        resolved: byProject?.find((row) => row.this_period && row.project_id === id)?.n ?? 0,
        reopened: sum(series(own, (row) => row.reopened)),
      };
      return {
        projectId: id,
        ...facts,
        ...projectHealth({ ...facts, openChange: sum(series(own, (row) => row.net)), days: buckets * bucketDays }),
        activity: series(
          activity.filter((row) => row.project_id === id),
          (row) => row.n,
        ),
      };
    }),
  };
}
