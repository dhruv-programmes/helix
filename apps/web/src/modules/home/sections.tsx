import {
  type Execution,
  type Issue,
  isOpenStatus,
  isWorkingExecution,
  type Notification,
  type Project,
  type Repository,
} from "@helix/contracts";
import { type ReactNode, useEffect, useState } from "react";
import { updateNotifications } from "@/actions/other.ts";
import { ActivityFeed, ActorMark, useActivity } from "@/components/activity.tsx";
import { isEcho } from "@/components/activity-text.tsx";
import { changeOf, type Metric, metricOf } from "@/components/charts/change.ts";
import { FLOW_SERIES, FlowBars } from "@/components/charts/flow-bars.tsx";
import { HealthBadge } from "@/components/charts/health.tsx";
import { bucketsOf, periodFilter } from "@/components/charts/time.ts";
import { KpiCard, Legend, RepoCard, ReviewRow, Segmented, StatGrid } from "@/components/obsidian/analytics/parts.tsx";
import { FeedbackRow, IssueRow } from "@/components/rows.tsx";
import { LoadError, ProjectMark, Skeleton, Time } from "@/components/ui/basics.tsx";
import { AgentMark, RepositoryMark } from "@/components/ui/brands.tsx";
import { ExecutionState } from "@/components/ui/icons.tsx";
import { Strand } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { ago, plural } from "@/lib/format.ts";
import { navigate } from "@/nav/router.ts";
import { provenLine, whyItEnded } from "@/preview/cards.tsx";
import type { SectionId } from "./layout.ts";
import { Entries, Entry, Nothing, Section, TextLink, useSelection } from "./pieces.tsx";
import {
  activeRuns,
  newFeedback,
  personalNotifications,
  pressingIssues,
  type QueueItem,
  recentResolutions,
  reviewQueue,
  runsPerDay,
  unsettledFailures,
} from "./queue.ts";

const issueOf = (id: string | null) => store.get("issues", id);
const search = (path: string, query: string) => `${path}?q=${encodeURIComponent(query)}`;

/* ── The numbers behind the page, for its heading and its panels ── */

export function useReviewQueue(): QueueItem[] {
  return useDerived(["executions", "pullRequests", "issues"], () =>
    reviewQueue(store.all("executions"), store.all("pullRequests"), issueOf),
  );
}
export const usePressing = () => useDerived(["issues"], () => pressingIssues(store.all("issues")));
export const useActiveRuns = () => useDerived(["executions"], () => activeRuns(store.all("executions")));
export const useFailures = () =>
  useDerived(["executions", "issues"], () => unsettledFailures(store.all("executions"), issueOf));
const useNewFeedback = () => useDerived(["feedback"], () => newFeedback(store.all("feedback")));

/** Refreshed now and then: these are totals over a month, and the lists beside them are live. */
const useMonth = () =>
  useApi("analytics.get", { query: { range: "30d" } }, { staleTime: 60_000, refetchInterval: 5 * 60_000 });

/* ── Work for a person ── */

const QUEUE_SHOWN = 6;
function Reviews() {
  const queue = useReviewQueue();
  const [filter, setFilter] = useState<"all" | QueueItem["kind"]>("all");
  const count = (kind: QueueItem["kind"]) => queue.filter((item) => item.kind === kind).length;
  const [toReview, toMerge] = [count("review"), count("merge")];
  const mixed = toReview > 0 && toMerge > 0;
  const shown = mixed && filter !== "all" ? queue.filter((item) => item.kind === filter) : queue;
  const [all, setAll] = useState(false);
  return (
    <Section
      title="Waiting for review"
      {...(mixed ? {} : { count: queue.length })}
      tools={
        mixed && (
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { id: "all", label: "All", count: queue.length },
              { id: "review", label: "To review", count: toReview },
              { id: "merge", label: "To merge", count: toMerge },
            ]}
          />
        )
      }
    >
      {shown.length === 0 ? (
        <Nothing>
          Nothing is waiting. When an agent hands in its work, it appears here with what has been proven.
        </Nothing>
      ) : (
        <Entries label="Waiting for review">
          {shown.slice(0, all ? undefined : QUEUE_SHOWN).map((item) => (
            <QueueRow key={item.ref.id} item={item} />
          ))}
          {!all && shown.length > QUEUE_SHOWN && (
            <li>
              <button
                type="button"
                onClick={() => setAll(true)}
                className="h-(--hx-row) w-full px-4 text-left text-sm text-muted transition-colors hover:bg-hover hover:text-ink"
              >
                Show {shown.length - QUEUE_SHOWN} more
              </button>
            </li>
          )}
        </Entries>
      )}
    </Section>
  );
}
function QueueRow({ item }: { item: QueueItem }) {
  const { run, pr, issue } = item;
  const { selected, via, select } = useSelection();
  const agent = useRow("agents", run?.agentId);
  return (
    <ReviewRow
      kind={item.kind === "merge" ? "open" : "review"}
      label={item.kind === "merge" ? "Approved, not merged" : "Needs review"}
      title={
        <>
          {issue && <span className="mr-1.5 tabular-nums text-subtle">{issue.identifier}</span>}
          {issue?.title ?? pr?.title ?? "The issue was deleted"}
        </>
      }
      meta={
        <>
          {agent && <AgentMark kind={agent.kind} />}
          <span>{run ? `${agent?.name ?? "Agent"}, run ${run.number}` : (pr?.author.name ?? "")}</span>
          {pr && <span className="tabular-nums">#{pr.number}</span>}
          {run && (
            <span className="inline-flex items-center gap-1.5">
              <Strand evidence={run.evidence} />
              {provenLine(run)}
            </span>
          )}
          {run && run.flags.length > 0 && <span className="text-warn">{plural(run.flags.length, "warning")}</span>}
          <Waiting since={item.since} />
        </>
      }
      additions={run?.additions ?? pr?.additions ?? 0}
      deletions={run?.deletions ?? pr?.deletions ?? 0}
      selected={selected === refKey(item.ref) && via === null}
      preview={refKey(item.ref)}
      onOpen={() => select(item.ref)}
    />
  );
}
function Waiting({ since }: { since: string }) {
  const now = useNow();
  const time = ago(since, now);
  return (
    <span className="tabular-nums">
      {time === "now" ? "Just handed in" : `Waiting ${time.includes(" ") ? "since " : ""}${time}`}
    </span>
  );
}

const ISSUE_COLUMNS = ["priority", "identifier", "status", "severity", "assignee", "updated"] as const;
const ISSUES_SHOWN = 7;
function Attention() {
  const issues = usePressing();
  const [urgent, critical] = [
    issues.filter((issue) => issue.priority === "urgent").length,
    issues.filter((issue) => issue.severity === "critical").length,
  ];
  return (
    <Section
      title="Urgent and critical issues"
      count={issues.length}
      tools={
        issues.length > 0 && (
          // Small text, with room around it for a finger.
          <span className="flex gap-3 text-xs [&>a]:relative [&>a]:after:absolute [&>a]:after:-inset-x-1.5 [&>a]:after:-inset-y-2.5">
            {urgent > 0 && (
              <TextLink href={search("/issues", "is:open priority:urgent")}>{`${urgent} urgent`}</TextLink>
            )}
            {critical > 0 && (
              <TextLink href={search("/issues", "is:open severity:critical")}>{`${critical} critical`}</TextLink>
            )}
          </span>
        )
      }
    >
      {issues.length === 0 ? (
        <Nothing>No open issue is urgent or critical.</Nothing>
      ) : (
        <Entries label="Urgent and critical issues">
          {issues.slice(0, ISSUES_SHOWN).map((issue) => (
            <Entry key={issue.id} target={{ type: "issue", id: issue.id }}>
              <IssueRow issue={issue} columns={ISSUE_COLUMNS} />
            </Entry>
          ))}
        </Entries>
      )}
    </Section>
  );
}

function Feedback() {
  const items = useNewFeedback();
  return (
    <Section title="New feedback" count={items.length} href={search("/feedback", "is:new")}>
      {items.length === 0 ? (
        <Nothing>All feedback has been looked at.</Nothing>
      ) : (
        <Entries label="New feedback">
          {items.slice(0, 6).map((item) => (
            <Entry key={item.id} target={{ type: "feedback", id: item.id }}>
              <FeedbackRow item={item} />
            </Entry>
          ))}
        </Entries>
      )}
    </Section>
  );
}

const RESOLVED_COLUMNS = ["identifier", "status", "execution", "assignee"] as const;
function Resolutions() {
  const issues = useDerived(["issues"], () => recentResolutions(store.all("issues")).slice(0, 6));
  return (
    <Section title="Recently resolved" href={search("/issues", "status:resolved")}>
      {issues.length === 0 ? (
        <Nothing>Nothing has been resolved yet.</Nothing>
      ) : (
        <Entries label="Recently resolved">
          {issues.map((issue) => (
            <Entry key={issue.id} target={{ type: "issue", id: issue.id }}>
              <IssueRow issue={issue} columns={RESOLVED_COLUMNS} />
              <Time iso={issue.resolvedAt} className="relative z-[1] w-10 shrink-0 text-right text-xs text-subtle" />
            </Entry>
          ))}
        </Entries>
      )}
    </Section>
  );
}

/* ── Things to keep an eye on ── */

function TwoLines({
  mark,
  title,
  aside,
  detail,
  end,
}: Record<"mark" | "title" | "aside" | "detail" | "end", ReactNode>) {
  return (
    <>
      <span className="self-start pt-2.5">{mark}</span>
      <span className="min-w-0 flex-1 py-2">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {aside}
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
          <span className="min-w-0 flex-1 truncate">{detail}</span>
          {end}
        </span>
      </span>
    </>
  );
}
/** "5h ago", "just now", "on 3 Dec". */
function past(iso: string, now: number): string {
  const text = ago(iso, now);
  return text === "now" ? "just now" : text.includes(" ") ? `on ${text}` : `${text} ago`;
}
function RunTitle({ issue }: { issue: Issue | undefined }) {
  return (
    <>
      {issue && <span className="mr-1.5 tabular-nums text-subtle">{issue.identifier}</span>}
      {issue?.title ?? "The issue was deleted"}
    </>
  );
}

function ActiveRuns() {
  const runs = useActiveRuns();
  const runners = useTable("runners");
  const online = runners.filter((runner) => runner.online).length;
  const mayStart = useCan("executions.dispatch");
  const mayConnect = useCan("agents.manage");
  return (
    <Section title="Active runs" count={runs.length} href="/executions">
      {online === 0 && (
        <p className="mb-3 text-sm text-pretty text-warn">
          No runner is online. Agents wait until one is.{" "}
          <TextLink href="/agents?tab=runners">
            {runners.length === 0 && mayConnect ? "Connect a runner" : "Look at the runners"}
          </TextLink>
        </p>
      )}
      {runs.length === 0 ? (
        <Nothing>
          No run is active.
          {mayStart && (
            <>
              {" "}
              Press <b className="font-medium text-ink">Resolve now</b> on an issue to start one.
            </>
          )}
        </Nothing>
      ) : (
        <Entries label="Active runs">
          {runs.slice(0, 6).map((run) => (
            <LiveRun key={run.id} run={run} />
          ))}
        </Entries>
      )}
    </Section>
  );
}
function LiveRun({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const issue = useRow("issues", run.issueId);
  const now = useNow();
  return (
    <Entry
      target={{ type: "execution", id: run.id }}
      label={`Run ${run.number}, ${issue?.identifier ?? ""} ${issue?.title ?? ""}`}
    >
      <TwoLines
        mark={agent && <AgentMark kind={agent.kind} />}
        title={<RunTitle issue={issue} />}
        aside={<ExecutionState run={run} />}
        detail={
          run.currentActivity ??
          { queued: "Waiting for a runner", paused: "Waiting to be resumed" }[run.state as string] ??
          "No activity reported yet"
        }
        end={
          run.startedAt && <span className="shrink-0 tabular-nums text-subtle">Started {past(run.startedAt, now)}</span>
        }
      />
    </Entry>
  );
}

function Failures() {
  const runs = useFailures();
  return (
    <Section title="Failed runs" count={runs.length} href={search("/executions", "state:failed")}>
      {runs.length === 0 ? (
        <Nothing>No open issue is left with a failed run.</Nothing>
      ) : (
        <Entries label="Failed runs">
          {runs.slice(0, 5).map((run) => (
            <FailedRun key={run.id} run={run} />
          ))}
        </Entries>
      )}
    </Section>
  );
}
function FailedRun({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const issue = useRow("issues", run.issueId);
  return (
    <Entry
      target={{ type: "execution", id: run.id }}
      label={`Run ${run.number}, ${issue?.identifier ?? ""} ${issue?.title ?? ""}`}
    >
      <TwoLines
        mark={agent && <AgentMark kind={agent.kind} />}
        title={<RunTitle issue={issue} />}
        aside={<Time iso={run.finishedAt ?? run.updatedAt} className="relative z-[1] text-xs text-subtle" />}
        detail={whyItEnded(run)?.text ?? "No reason was recorded"}
        end={null}
      />
    </Entry>
  );
}

function Notifications() {
  const now = useNow();
  // Opening one marks it as read. It stays in place until the page is left, so nothing moves under the pointer.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const items = useDerived(
    ["notifications"],
    () =>
      personalNotifications(
        store.all("notifications").map((item) => (opened.has(item.id) ? { ...item, readAt: null } : item)),
        now,
      ).map((item) => item.id),
    [now, opened],
  );
  const unread = useDerived(["notifications"], () => personalNotifications(store.all("notifications"), now).length, [
    now,
  ]);
  return (
    <Section title="For you" count={unread} href="/inbox" hrefLabel="Open inbox">
      {items.length === 0 ? (
        <Nothing>No unread mentions, assignments or comments.</Nothing>
      ) : (
        <Entries label="For you">
          {items.slice(0, 5).map((id) => (
            <Personal key={id} id={id} onOpen={() => setOpened(new Set([...opened, id]))} />
          ))}
        </Entries>
      )}
    </Section>
  );
}
function Personal({ id, onOpen }: { id: string; onOpen: () => void }) {
  const item = useRow("notifications", id) as Notification | undefined;
  if (!item) return null;
  return (
    <Entry
      target={{ type: item.subjectType, id: item.subjectId }}
      via={item.id}
      label={item.title}
      onOpen={() => {
        onOpen();
        if (!item.readAt) updateNotifications([item.id], { read: true });
      }}
    >
      <TwoLines
        mark={<ActorMark actor={item.actor} />}
        title={<span className={item.readAt ? "text-muted" : "font-medium"}>{item.title}</span>}
        aside={<Time iso={item.createdAt} className="relative z-[1] text-xs text-subtle" />}
        detail={item.body || "No text"}
        end={null}
      />
    </Entry>
  );
}

function Projects() {
  const month = useMonth();
  const projects = useDerived(["projects"], () =>
    store
      .all("projects")
      .filter((project) => !project.archivedAt)
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  return (
    <Section title="Project health" href="/analytics" hrefLabel="Open analytics">
      {projects.length === 0 ? (
        <Nothing>No project yet.</Nothing>
      ) : (
        <Entries label="Project health">
          {projects.slice(0, 8).map((project) => (
            <ProjectRow
              key={project.id}
              project={project}
              health={month.data?.projects.find((each) => each.projectId === project.id)}
              failed={month.error !== null}
            />
          ))}
        </Entries>
      )}
    </Section>
  );
}
function ProjectRow({
  project,
  health,
  failed,
}: {
  project: Project;
  health: { health: "good" | "watch" | "poor"; reasons: string[] } | undefined;
  failed: boolean;
}) {
  const open = useDerived(
    ["issues"],
    () => store.by("issues", "projectId", project.id).filter((issue) => isOpenStatus(issue.status)).length,
    [project.id],
  );
  return (
    <Entry target={{ type: "project", id: project.id }}>
      <span className="self-start pt-2.5">
        <ProjectMark project={project} />
      </span>
      <span className="min-w-0 flex-1 py-2">
        <span className="flex h-[18px] items-center gap-2">
          <span className="min-w-0 truncate font-medium">{project.name}</span>
          {health && <HealthBadge health={health.health} />}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-subtle">{open} open</span>
        </span>
        {/* Room for two lines from the start, so the reasons move nothing when they arrive. */}
        <span className="mt-0.5 line-clamp-2 block min-h-8 text-xs @min-[470px]/section:min-h-4 text-pretty text-muted">
          {health ? (
            `${health.reasons.join(". ")}.`
          ) : failed ? (
            "Not known. The numbers could not be loaded."
          ) : (
            <span className="hx-skeleton mt-1 block h-2.5 w-3/4" />
          )}
        </span>
      </span>
    </Entry>
  );
}

function Flow() {
  const { data, error, refetch } = useMonth();
  const buckets = data ? bucketsOf(data.labels, data.range.bucket) : [];
  const opened = data?.issueFlow.map((each) => each.opened) ?? [];
  const resolved = data?.issueFlow.map((each) => each.resolved) ?? [];
  return (
    <Section title="Opened and resolved" tools={<Legend series={FLOW_SERIES} />}>
      {error ? (
        <LoadError what="the chart" error={error} retry={() => void refetch()} />
      ) : data ? (
        <FlowBars
          buckets={buckets}
          opened={opened}
          resolved={resolved}
          open={data.issueFlow.map((each) => each.open)}
          height={160}
          onSelect={(i) => {
            const bucket = buckets[i];
            if (bucket) navigate(search("/issues", periodFilter("created", bucket.from, bucket.to)));
          }}
        />
      ) : (
        <div className="hx-skeleton h-40" />
      )}
    </Section>
  );
}

function RecentActivity() {
  const history = useActivity({});
  const { refetch } = history;
  const [shown, setShown] = useState(10);
  // History is not kept in memory. When something changes, ask again, once things have settled.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = store.onChange(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void refetch(), 1500);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [refetch]);
  const items = history.items.filter((activity) => !isEcho(activity));
  return (
    <Section title="Recent activity">
      {history.error ? (
        <LoadError what="the activity" error={history.error} retry={() => void refetch()} />
      ) : history.isPending ? (
        <Skeleton lines={10} className="pb-3" />
      ) : items.length === 0 ? (
        <Nothing>Nothing has happened yet.</Nothing>
      ) : (
        <>
          <ActivityFeed items={items.slice(0, shown)} />
          {(items.length > shown || history.hasNextPage) && (
            <button
              type="button"
              disabled={history.isFetchingNextPage}
              onClick={() => {
                setShown(shown + 20);
                if (items.length < shown + 20 && history.hasNextPage) void history.fetchNextPage();
              }}
              className="mt-1 mb-1.5 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
            >
              Show earlier activity
            </button>
          )}
        </>
      )}
    </Section>
  );
}

/* ── Across the page ── */

function Numbers() {
  const { data, error, refetch } = useMonth();
  const open = useDerived(["issues"], () => store.all("issues").filter((issue) => isOpenStatus(issue.status)).length);
  const waiting = useNewFeedback().length;
  const working = useActiveRuns().filter((run) => isWorkingExecution(run.state)).length;
  const [resolved, runs, received] = [
    metricOf(data, "resolved"),
    metricOf(data, "executions"),
    metricOf(data, "feedback"),
  ];
  const openAt = data?.issueFlow.map((each) => each.open);
  const more = openAt
    ? open - ((openAt[0] ?? 0) - (data?.issueFlow[0]?.opened ?? 0) + (data?.issueFlow[0]?.resolved ?? 0))
    : null;
  const from = data?.range.from;
  const since = (field: string) => (from ? periodFilter(field, from) : `${field}:30d`);
  const loading = !data && !error;
  return (
    <div className="@container/numbers">
      {error && <LoadError what="the numbers of the last 30 days" error={error} retry={() => void refetch()} />}
      <div className="@min-[520px]/numbers:[&>.stats]:grid-cols-4! [&>.stats]:grid-cols-2!">
        <StatGrid label="The last 30 days">
          <KpiCard
            kpi={{
              id: "open",
              label: "Open issues",
              value: open,
              spark: openAt ?? [],
              neutral: true,
              note:
                more === null
                  ? " "
                  : more === 0
                    ? "As many as 30 days ago"
                    : `${Math.abs(more)} ${more > 0 ? "more" : "fewer"} than 30 days ago`,
            }}
            href={"/issues"}
          />
          <KpiCard
            kpi={{
              id: "resolved",
              label: "Resolved",
              value: resolved?.value ?? "–",
              loading,
              ...deltaOf(resolved),
              spark: resolved?.series ?? [],
              note: resolved ? before(resolved.previous) : " ",
            }}
            href={search("/issues", `status:resolved ${since("resolved")}`)}
          />
          <KpiCard
            kpi={{
              id: "runs",
              label: "Agent runs",
              value: runs?.value ?? "–",
              loading,
              ...deltaOf(runs),
              neutral: true,
              spark: runs?.series ?? [],
              note: working > 0 ? `${working} at work now` : "None at work now",
            }}
            href={search("/executions", since("created"))}
          />
          <KpiCard
            kpi={{
              id: "feedback",
              label: "Feedback received",
              value: received?.value ?? "–",
              loading,
              ...deltaOf(received),
              neutral: true,
              spark: received?.series ?? [],
              note: waiting > 0 ? `${waiting} not looked at yet` : "All looked at",
            }}
            href={search("/feedback", since("created"))}
          />
        </StatGrid>
      </div>
    </div>
  );
}
const deltaOf = (metric: Metric | undefined) => {
  const { delta, text } = changeOf(metric?.value, metric?.previous);
  return { delta, ...(text ? { deltaText: text } : {}) };
};
const before = (previous: number | null) =>
  previous === null ? "Nothing recorded before that" : `${previous} in the 30 days before`;

const DAYS = 14;
function Repositories() {
  const repositories = useTable("repositories");
  const [text, setText] = useState("");
  const wanted = text.trim().toLowerCase();
  const shown = [...repositories]
    .filter((repository) => repository.name.toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section aria-labelledby="home-repositories" className="@container/repositories">
      <header className="mb-2 flex min-h-7 items-center gap-3 px-1">
        <h2 id="home-repositories" className="card-title">
          Repositories
        </h2>
        {repositories.length > 6 && (
          <label className="search">
            <span className="sr-only">Find a repository</span>
            <input
              type="search"
              value={text}
              placeholder="Find a repository"
              onChange={(event) => setText(event.target.value)}
              className="h-7! pl-3! pointer-coarse:h-10!"
            />
          </label>
        )}
        <span className="ml-auto text-xs text-subtle">Agent runs over {DAYS} days</span>
      </header>
      {repositories.length === 0 ? (
        <p className="px-1 text-sm text-muted">
          No repository is linked. Link one to a <TextLink href="/projects">project</TextLink>, so agents know where to
          work.
        </p>
      ) : shown.length === 0 ? (
        <p className="px-1 text-sm text-muted">No repository is called that.</p>
      ) : (
        <ul className="grid gap-2 @xl/repositories:grid-cols-2 @4xl/repositories:grid-cols-3">
          {shown.map((repository) => (
            <Repo key={repository.id} repository={repository} />
          ))}
        </ul>
      )}
    </section>
  );
}
function Repo({ repository }: { repository: Repository }) {
  const now = useNow();
  const facts = useDerived(["executions", "pullRequests"], () => {
    const pulls = store.by("pullRequests", "repositoryId", repository.id);
    return {
      open: pulls.filter((pr) => pr.state === "open" || pr.state === "draft").length,
      working: store.by("executions", "repositoryId", repository.id).filter((run) => isWorkingExecution(run.state))
        .length,
    };
  }, [repository.id]);
  const activity = useDerived(
    ["executions"],
    () => runsPerDay(store.by("executions", "repositoryId", repository.id), DAYS, now),
    [repository.id, now],
  );
  const total = activity.reduce((sum, value) => sum + value, 0);
  const target = { type: "repository", id: repository.id } as const;
  return (
    <RepoCard
      name={repository.name}
      icon={<RepositoryMark provider={repository.provider} />}
      isPrivate={false}
      description={
        repository.config.testCommand ? (
          <span className="block truncate">
            Checked with <span className="font-mono text-xs">{repository.config.testCommand}</span>
          </span>
        ) : (
          <span className="text-warn">No test command, so runs here cannot be verified.</span>
        )
      }
      activity={activity}
      activityLabel={`${plural(total, "agent run")} in the last ${DAYS} days`}
      foot={
        <>
          <span>{plural(total, "run")}</span>
          <span>{plural(facts.open, "open pull request")}</span>
          {facts.working > 0 && <span className="text-agent">{facts.working} at work</span>}
        </>
      }
      preview={refKey(target)}
      onOpen={() => navigate(hrefFor(target))}
    />
  );
}

export const SECTION_VIEW: Record<SectionId, () => ReactNode> = {
  reviews: Reviews,
  attention: Attention,
  executions: ActiveRuns,
  failures: Failures,
  notifications: Notifications,
  metrics: Numbers,
  feedback: Feedback,
  projects: Projects,
  resolutions: Resolutions,
  flow: Flow,
  activity: RecentActivity,
  repositories: Repositories,
};
