import type { Diagnostic, EnvironmentInfo, ErrorGroup, Issue, ObjectRef } from "@helix/contracts";
import { ISSUE_STATUS_LABEL, isOpenStatus } from "@helix/contracts";
import {
  ChevronRight,
  CircleDot,
  CirclePlus,
  EyeOff,
  Link2,
  MoreHorizontal,
  OctagonAlert,
  Play,
  RotateCcw,
  Unlink,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { openResolve } from "@/app/dialogs.ts";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { issueOptions } from "@/commands/core.tsx";
import { type Command, type CommandContext, runCommand, useCommands } from "@/commands/registry.ts";
import { ActorMark, useActivity } from "@/components/activity.tsx";
import { ActivityText } from "@/components/activity-text.tsx";
import { bucketsOf } from "@/components/charts/time.ts";
import { clock, Diagnostics, EnvironmentFacts } from "@/components/evidence.tsx";
import { ActivityChart, Parts } from "@/components/obsidian/analytics/parts.tsx";
import { Page } from "@/components/page.tsx";
import { Button, EmptyState, IconButton, LoadError, ProjectMark, Skeleton, Time } from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, compactNumber, dateTime, plural, shortDate } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { createIssueFrom, ignoreError, linkError, reopenIssue, stopIgnoring, useCreating } from "./error-actions.ts";
import { type ReportWithError, useReportsWithError } from "./error-reports.ts";
import { splitTitle } from "./error-stack.ts";
import { backSince, type Day, resolvedBefore, type Standing, standingOf, type Tally, tally } from "./error-state.ts";
import { TraceView } from "./error-trace.tsx";
import { Part, Property, Rows, rowClass, Side } from "./feedback-parts.tsx";
import { decidingIssue } from "./feedback-state.ts";
import { momentHash, pathOf } from "./replay/timeline.ts";

export function ErrorPage({ params }: { params: Record<string, string> }) {
  const id = params.id ?? "";
  const row = useRow("errorGroups", id);
  // Errors that have not been seen for a long time are not kept in memory. The answer holds the same facts.
  const detail = useApi("errorGroups.get", { params: { id } }, { enabled: id !== "" });
  const error = row ?? detail.data?.group;
  if (error) return <Found key={error.id} error={error} detail={detail} />;
  const gone = id === "" || (detail.error instanceof ApiError && detail.error.status === 404);
  return (
    <Page title="Error">
      {gone ? (
        <EmptyState
          title="This error does not exist"
          action={
            <Button asChild>
              <Link href="/feedback?tab=errors">Show errors</Link>
            </Button>
          }
        >
          It was deleted with its application, or the address is wrong.
        </EmptyState>
      ) : detail.error ? (
        <LoadError what="this error" error={detail.error} retry={() => void detail.refetch()} />
      ) : (
        <Skeleton lines={8} className="mx-auto max-w-3xl p-8" />
      )}
    </Page>
  );
}

type Detail = ReturnType<typeof useApi<"errorGroups.get">>;
const dataOf = (item: Diagnostic) =>
  (item.data ?? {}) as {
    stack?: string | null;
    handled?: boolean;
    environment?: EnvironmentInfo | null;
    extra?: Record<string, unknown>;
  };

/** The issue an error is on. Old closed issues are not in memory, so the server is asked for those. */
function useIssueOf(error: ErrorGroup): Issue | undefined {
  const row = useDerived(
    ["issues"],
    () => decidingIssue(store.get("issues", error.issueId), (id) => store.get("issues", id)),
    [error.issueId],
  );
  const missing = error.issueId !== null && !row;
  const { data } = useApi("issues.get", { params: { id: error.issueId ?? "" } }, { enabled: missing });
  return row ?? (missing ? data : undefined);
}

function Found({ error, detail }: { error: ErrorGroup; detail: Detail }) {
  const target: ObjectRef = { type: "error_group", id: error.id };
  const project = useRow("projects", error.projectId);
  const issue = useIssueOf(error);
  const standing = standingOf(error, issue);
  const canWrite = useCan("issues.write");
  const canDispatch = useCan("executions.dispatch");
  const creating = useCreating((state) => state.ids.has(error.id));
  useErrorCommands(error, issue, standing);
  return (
    <Page
      target={target}
      documentTitle={error.title}
      label={error.title}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          {project && (
            <Link
              href={`/projects/${project.key}`}
              data-obj={refKey({ type: "project", id: project.id })}
              className="hidden min-w-0 items-center gap-1.5 text-muted hover:text-ink @lg/dashboard-shell:flex"
            >
              <ProjectMark project={project} />
              <span className="truncate">{project.name}</span>
            </Link>
          )}
          <span className="hidden text-faint @lg/dashboard-shell:inline">/</span>
          <Link href="/feedback?tab=errors" className="font-semibold hover:underline hover:underline-offset-3">
            Error
          </Link>
        </span>
      }
      headerActions={
        <>
          <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
            <MoreHorizontal />
          </IconButton>
          {canWrite &&
            (error.ignoredAt ? (
              <Button onClick={() => stopIgnoring(error.id)}>Stop ignoring</Button>
            ) : (
              standing === "new" && (
                <>
                  <Button variant="ghost" data-shortcut="backspace" onClick={() => ignoreError(error.id)}>
                    Ignore
                  </Button>
                  <Button
                    variant="ghost"
                    data-shortcut="l"
                    onClick={() => runCommand("error.link")}
                    className="hidden @lg/dashboard-shell:inline-flex"
                  >
                    Link to issue
                  </Button>
                  <Button
                    variant="primary"
                    data-shortcut="c"
                    disabled={creating}
                    onClick={() => createIssueFrom(error.id)}
                  >
                    {creating ? "Creating the issue" : "Create issue"}
                  </Button>
                </>
              )
            ))}
          {canWrite && standing === "again" && issue && (
            <Button variant="primary" onClick={() => reopenIssue(issue.id)}>
              Reopen {issue.identifier}
            </Button>
          )}
          {canDispatch && issue && !error.ignoredAt && isOpenStatus(issue.status) && (
            <Button variant="agent" data-shortcut="r" onClick={() => openResolve(issue.id)}>
              Resolve now
            </Button>
          )}
        </>
      }
    >
      <Body error={error} detail={detail} issue={issue} standing={standing} />
    </Page>
  );
}

/** The same commands and keys as in the list of errors, for the error this page is about. */
function useErrorCommands(error: ErrorGroup, issue: Issue | undefined, standing: Standing): void {
  const canWrite = useCan("issues.write");
  const canDispatch = useCan("executions.dispatch");
  const { id, issueId } = error;
  const ignored = error.ignoredAt !== null;
  const openIssueId = issue && isOpenStatus(issue.status) ? issue.id : null;
  const resolvedId = standing === "again" && issue ? issue.id : null;
  const resolvedName = issue?.identifier ?? "";
  const commands = useMemo((): Command[] => {
    // Other objects on the page have menus of their own.
    const when = ({ targets }: CommandContext) => targets.length === 1 && targets[0]?.id === id;
    const list: (Command | false)[] = [
      canWrite &&
        !issueId && {
          id: "error.issue",
          title: "Create issue from error",
          group: "Feedback",
          icon: CirclePlus,
          shortcut: "c",
          menu: true,
          when,
          run: () => createIssueFrom(id),
        },
      canWrite && {
        id: "error.link",
        title: issueId ? "Link to another issue" : "Link to issue",
        group: "Feedback",
        icon: Link2,
        shortcut: "l",
        menu: true,
        when,
        options: () => issueOptions((next) => linkError(id, next), issueId ? [issueId] : []),
      },
      canWrite &&
        issueId !== null && {
          id: "error.unlink",
          title: "Unlink issue",
          group: "Feedback",
          icon: Unlink,
          shortcut: "u",
          menu: true,
          when,
          run: () => linkError(id, null),
        },
      canWrite && {
        id: ignored ? "error.restore" : "error.ignore",
        title: ignored ? "Stop ignoring" : "Ignore error",
        group: "Feedback",
        icon: ignored ? OctagonAlert : EyeOff,
        shortcut: "backspace",
        menu: true,
        when,
        run: () => (ignored ? stopIgnoring(id) : ignoreError(id)),
      },
      canWrite &&
        resolvedId !== null && {
          id: "error.reopen",
          title: `Reopen ${resolvedName}`,
          group: "Feedback",
          icon: RotateCcw,
          menu: true,
          when,
          run: () => reopenIssue(resolvedId),
        },
      canDispatch &&
        openIssueId !== null &&
        !ignored && {
          id: "error.resolve",
          title: "Resolve now",
          group: "Feedback",
          icon: CircleDot,
          shortcut: "r",
          menu: true,
          when,
          run: () => openResolve(openIssueId),
        },
    ];
    return list.filter((command) => command !== false);
  }, [id, issueId, ignored, openIssueId, resolvedId, resolvedName, canWrite, canDispatch]);
  useCommands(commands);
}

function Body({
  error,
  detail,
  issue,
  standing,
}: {
  error: ErrorGroup;
  detail: Detail;
  issue: Issue | undefined;
  standing: Standing;
}) {
  const { type, message } = splitTitle(error.title);
  const reports = useReportsWithError(error);
  const daily = detail.data?.daily;
  const occurrences = detail.data?.occurrences ?? [];
  const latest = occurrences.find((each) => dataOf(each).stack) ?? occurrences[0];
  const stack = latest && dataOf(latest).stack;
  return (
    <div className="@container/error flex min-h-full flex-col">
      <div className="mx-auto grid w-full max-w-[1176px] flex-1 grid-cols-1 content-start @3xl/error:grid-cols-[minmax(0,1fr)_var(--hx-side)] @3xl/error:grid-rows-[auto_1fr] @3xl/error:content-stretch">
        <div className="min-w-0 px-5 pt-6 @3xl/error:px-8">
          {type && <p className="mb-0.5 font-mono text-sm font-semibold text-bad">{type}</p>}
          <h1 className="text-xl font-semibold leading-snug tracking-[-0.01em] [overflow-wrap:anywhere]">{message}</h1>
          <p className="mt-1.5 font-mono text-xs text-muted [overflow-wrap:anywhere]">
            {error.culprit ? `in ${error.culprit}` : "The application did not say where it happened"}
          </p>
          <Notice error={error} issue={issue} standing={standing} daily={daily} />
        </div>
        <aside
          aria-label="Facts"
          className="px-5 pt-4 @3xl/error:col-start-2 @3xl/error:row-span-2 @3xl/error:row-start-1 @3xl/error:border-l @3xl/error:border-line @3xl/error:px-4 @3xl/error:pt-6 @3xl/error:pb-16"
        >
          <FactList error={error} occurrences={occurrences} reports={reports} ready={detail.isSuccess} />
        </aside>
        <div className="flex min-w-0 flex-col gap-7 px-5 pt-6 pb-16 @3xl/error:px-8">
          {detail.error && (
            <LoadError what="the occurrences of this error" error={detail.error} retry={() => void detail.refetch()} />
          )}
          {daily ? <Frequency error={error} daily={daily} issue={issue} /> : detail.isPending && <ChartSkeleton />}
          {detail.isPending ? (
            <Part title="Stack trace">
              <Skeleton lines={4} />
            </Part>
          ) : (
            latest && (
              <Part
                title="Stack trace"
                note={
                  <>
                    Latest, <Time iso={latest.at} />
                  </>
                }
              >
                {stack ? (
                  <TraceView stack={stack} />
                ) : (
                  <p className="text-sm text-muted">
                    The application sent this error without a stack trace. Send errors as Error objects, not as text, to
                    see where they come from.
                  </p>
                )}
              </Part>
            )
          )}
          {reports.found.length > 0 && <Reports reports={reports.found} partial={reports.partial} />}
          {occurrences.length > 0 && (
            <Occurrences
              error={error}
              items={occurrences}
              reports={reports.found}
              shownStack={typeof stack === "string" ? stack : null}
            />
          )}
          <History id={error.id} />
        </div>
      </div>
    </div>
  );
}

/* ── What a person should know first ── */

const NOTICE = "mt-4 flex items-start gap-2.5 rounded-[10px] px-3 py-2.5 text-sm";

function Notice({
  error,
  issue,
  standing,
  daily,
}: {
  error: ErrorGroup;
  issue: Issue | undefined;
  standing: Standing;
  daily: readonly Day[] | undefined;
}) {
  if (standing === "ignored")
    return (
      <p className={cn(NOTICE, "bg-sunken text-muted")}>
        <EyeOff className="mt-0.5 size-4 shrink-0" />
        <span>
          Ignored since {shortDate(error.ignoredAt ?? "")}. HELIX still counts it, but does not say when it spikes or
          comes back.
        </span>
      </p>
    );
  if (!issue) return null;
  if (standing === "again")
    return (
      <CameBack>
        <ObjectLink target={{ type: "issue", id: issue.id }} mark={false} className="font-medium">
          {issue.identifier}
        </ObjectLink>{" "}
        was resolved <Since daily={daily} resolvedAt={issue.resolvedAt ?? ""} />, and is still marked as resolved.
      </CameBack>
    );
  if (standing === "quiet")
    return (
      <p className={cn(NOTICE, "bg-sunken text-muted")}>
        <StatusIcon status="resolved" className="mt-0.5" />
        <span>
          Not seen since{" "}
          <ObjectLink target={{ type: "issue", id: issue.id }} mark={false} className="font-medium text-ink">
            {issue.identifier}
          </ObjectLink>{" "}
          was resolved on {shortDate(issue.resolvedAt ?? issue.updatedAt)}.
        </span>
      </p>
    );
  // Whether it came back shows in the history of the issue. It is only asked for when the issue was ever reopened.
  return standing === "open" && issue.reopenedCount > 0 ? <Reopened error={error} issue={issue} daily={daily} /> : null;
}
function Reopened({ error, issue, daily }: { error: ErrorGroup; issue: Issue; daily: readonly Day[] | undefined }) {
  const { items } = useActivity({ subjectType: "issue", subjectId: issue.id });
  const resolvedAt = resolvedBefore(items);
  if (!resolvedAt || error.lastSeenAt <= resolvedAt) return null;
  return (
    <CameBack>
      <ObjectLink target={{ type: "issue", id: issue.id }} mark={false} className="font-medium">
        {issue.identifier}
      </ObjectLink>{" "}
      was resolved <Since daily={daily} resolvedAt={resolvedAt} />, and is open again.
    </CameBack>
  );
}
const CameBack = ({ children }: { children: ReactNode }) => (
  <div className={cn(NOTICE, "bg-[color-mix(in_oklab,var(--hx-bad)_9%,transparent)]")}>
    <RotateCcw className="mt-0.5 size-4 shrink-0 text-bad" />
    <p>
      <span className="font-semibold text-bad">Came back after it was fixed.</span> {children}
    </p>
  </div>
);
function Since({ daily, resolvedAt }: { daily: readonly Day[] | undefined; resolvedAt: string }) {
  const back = daily && backSince(daily, resolvedAt);
  return (
    <>
      on {shortDate(resolvedAt)}, happened again
      {back ? ` from ${bucketsOf([back], "day")[0]?.label}` : " after that"}
    </>
  );
}

/* ── How often ── */

function ChartSkeleton() {
  return (
    <Part title="How often">
      <div className="hx-skeleton h-[132px]" />
    </Part>
  );
}
function Frequency({ error, daily, issue }: { error: ErrorGroup; daily: readonly Day[]; issue: Issue | undefined }) {
  const total = daily.reduce((sum, day) => sum + day.count, 0);
  const labels = bucketsOf(
    daily.map((day) => day.day),
    "day",
  ).map((bucket) => bucket.label);
  const resolved = issue?.resolvedAt ? daily.findIndex((day) => day.day === issue.resolvedAt?.slice(0, 10)) : -1;
  return (
    <Part
      title="How often"
      note={total > 0 ? `${plural(total, "time")} in the last ${daily.length} days` : undefined}
      // The server counts by UTC days. Where a day starts at another time, a fix late in the evening looks a day off.
      action={
        total > 0 && new Date().getTimezoneOffset() !== 0 && <span className="text-2xs text-subtle">Days in UTC</span>
      }
    >
      {total === 0 ? (
        <p className="text-sm text-muted">
          Not in the last {daily.length} days. The last time was {shortDate(error.lastSeenAt)}.
        </p>
      ) : (
        <div className="relative">
          <Parts className="[&_.chart]:h-[132px]">
            <ActivityChart
              labels={labels}
              unit="Occurrences"
              series={[
                { id: "errors", label: "occurrences", color: "var(--hx-bad)", values: daily.map((day) => day.count) },
              ]}
            />
          </Parts>
          {resolved >= 0 && issue && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-6 border-l border-dashed border-good"
              style={{ left: `calc(26px + (100% - 26px) * ${(resolved + 0.5) / daily.length})` }}
            >
              <span
                className={cn(
                  "absolute top-0 whitespace-nowrap bg-surface px-1.5 text-2xs text-good",
                  resolved > daily.length * 0.7 ? "right-0" : "left-0",
                )}
              >
                {issue.identifier} resolved
              </span>
            </div>
          )}
        </div>
      )}
    </Part>
  );
}

/* ── Facts ── */

function FactList({
  error,
  occurrences,
  reports,
  ready,
}: {
  error: ErrorGroup;
  occurrences: readonly Diagnostic[];
  reports: ReturnType<typeof useReportsWithError>;
  ready: boolean;
}) {
  const application = useRow("applications", error.applicationId);
  const people = new Set(reports.found.flatMap(({ report }) => report.customerId ?? [])).size;
  const unknown = reports.found.filter(({ report }) => !report.customerId).length;
  // A recording knows where it was made, so its errors count too when they came without an environment of their own.
  const infos = [
    ...occurrences.flatMap((each) => dataOf(each).environment ?? []),
    ...reports.found.flatMap(({ recording }) => recording?.environmentInfo ?? []),
  ];
  const groups = [
    { title: "Releases", items: tally(infos, "release") },
    { title: "Browsers", items: tally(infos, "browser") },
    { title: "Systems", items: tally(infos, "os") },
    { title: "Environments", items: tally(infos, "environment") },
    { title: "Pages", items: tally(infos, "url") },
  ].filter((group) => group.items.length > 0);
  return (
    <>
      <IssueOf error={error} />
      <dl className="mt-4 flex flex-col gap-0.5 border-t border-line pt-3">
        <Property label="Seen">
          <span className="tabular-nums">{plural(error.count, "time")}</span>
        </Property>
        <Property label="First seen">
          <LongTime iso={error.firstSeenAt} />
        </Property>
        <Property label="Last seen">
          <LongTime iso={error.lastSeenAt} />
        </Property>
        <Property label="Reported by">
          {reports.isPending && people === 0 ? (
            <span className="hx-skeleton h-3 w-20" />
          ) : people + unknown === 0 ? (
            <span className="text-subtle">{reports.failed ? "Could not be loaded" : "Nobody so far"}</span>
          ) : (
            <span>
              {(reports.partial || reports.failed) && "At least "}
              {people > 0 && plural(people, "customer")}
              {people > 0 && unknown > 0 && " and "}
              {unknown > 0 && `${unknown} without a name`}
            </span>
          )}
        </Property>
        {application && (
          <Property label="Application">
            <ObjectLink target={{ type: "application", id: application.id }} mark={false} />
          </Property>
        )}
      </dl>
      {ready &&
        (groups.length > 0 ? (
          <Side title={`Where it happens, from ${plural(infos.length, "example")}`}>
            <div className="flex flex-col gap-3">
              {groups.map((group) => (
                <Counts key={group.title} title={group.title} items={group.items} total={infos.length} />
              ))}
            </div>
          </Side>
        ) : (
          occurrences.length > 0 &&
          !reports.isPending && (
            <Side title="Where it happens">
              <p className="text-xs text-muted">
                {application?.name ?? "The application"} does not say with which release, browser or system its errors
                happen.
              </p>
            </Side>
          )
        ))}
    </>
  );
}

function LongTime({ iso }: { iso: string }) {
  const now = useNow();
  return (
    <time dateTime={iso} data-tip={dateTime(iso)}>
      {agoLong(iso, now).replace(/^on /, "")}
    </time>
  );
}

function IssueOf({ error }: { error: ErrorGroup }) {
  const issue = useRow("issues", error.issueId);
  const assignee = useRow("users", issue?.assigneeId);
  const canWrite = useCan("issues.write");
  const choose = canWrite && (
    <Picker
      label={error.issueId ? "Link to another issue" : "Link to issue"}
      shortcut="l"
      width={320}
      align="end"
      placeholder="Find an issue"
      options={() => issueOptions((next) => linkError(error.id, next), error.issueId ? [error.issueId] : [])}
      className="-mr-1 text-muted"
    >
      <Link2 className="size-3.5" />
      {!error.issueId && <span className="text-xs">Link one</span>}
    </Picker>
  );
  return (
    <section aria-label="Issue" className="text-sm">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-xs text-subtle">Issue</h3>
        {choose}
      </div>
      {issue ? (
        <Link
          href={`/issues/${issue.identifier}`}
          data-obj={refKey({ type: "issue", id: issue.id })}
          className="group mt-0.5 flex items-start gap-2"
        >
          <StatusIcon status={issue.status} className="mt-0.5 shrink-0" />
          <span className="min-w-0">
            <span className="line-clamp-2 font-medium group-hover:underline group-hover:decoration-line-strong group-hover:underline-offset-3">
              {issue.title}
            </span>
            <span className="mt-0.5 block text-xs text-muted">
              {issue.identifier}, {ISSUE_STATUS_LABEL[issue.status].toLowerCase()}
              {assignee ? `, ${assignee.name}` : ", nobody assigned"}
            </span>
          </span>
        </Link>
      ) : (
        <p className="text-muted">
          {error.issueId ? (
            <ObjectLink target={{ type: "issue", id: error.issueId }}>An older issue</ObjectLink>
          ) : (
            "On no issue, so nobody is asked to fix it."
          )}
        </p>
      )}
    </section>
  );
}

const SHOWN = 4;
function Counts({ title, items, total }: { title: string; items: readonly Tally[]; total: number }) {
  const [all, setAll] = useState(false);
  return (
    <div>
      <h4 className="mb-1 text-xs text-subtle">{title}</h4>
      <ul className="flex flex-col gap-1 text-xs">
        {items.slice(0, all ? items.length : SHOWN).map((item) => (
          <li key={item.value} className="relative flex items-center gap-2 overflow-hidden rounded-[5px] px-1.5 py-1">
            <span
              aria-hidden="true"
              className="absolute inset-y-0 left-0 rounded-[5px] bg-active"
              style={{ width: `${(item.count / total) * 100}%` }}
            />
            <span className="relative min-w-0 flex-1 truncate" title={item.value}>
              {item.value}
            </span>
            <span className="relative text-muted tabular-nums">{item.count}</span>
          </li>
        ))}
      </ul>
      {items.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-1 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
        >
          {all ? "Show fewer" : `Show ${items.length - SHOWN} more`}
        </button>
      )}
    </div>
  );
}

/* ── Reports and recordings ── */

/** Starts a little before the error, so what led to it can be seen. */
const LEAD = 3000;
const watchHref = (recordingId: string, offsetMs: number) =>
  `/recordings/${recordingId}${momentHash(Math.max(0, offsetMs - LEAD))}`;

function Reports({ reports, partial }: { reports: readonly ReportWithError[]; partial: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? reports : reports.slice(0, 5);
  return (
    <Part title="Reports with this error" note={partial ? `At least ${reports.length}` : String(reports.length)}>
      <Rows label="Reports with this error">
        {shown.map(({ report, recording, hits }) => {
          const first = hits.find((hit) => hit.offsetMs !== null && hit.offsetMs >= 0);
          return (
            <li key={report.id} className={cn(rowClass, "flex min-h-10 items-center gap-3 py-1.5")}>
              <span className="min-w-0 flex-1">
                <ObjectLink target={{ type: "feedback", id: report.id }} />
              </span>
              {report.customerId && (
                <ObjectLink
                  target={{ type: "customer", id: report.customerId }}
                  mark={false}
                  className="hidden max-w-36 shrink-0 text-xs text-muted @md/error:inline-flex"
                />
              )}
              {recording && first?.offsetMs != null && (
                <Button asChild size="sm" variant="ghost" className="shrink-0 pointer-coarse:h-9">
                  <Link
                    href={watchHref(recording.id, first.offsetMs)}
                    aria-label={`Watch it happen at ${clock(first.offsetMs)}`}
                  >
                    <Play className="size-3 fill-current" />
                    <span className="tabular-nums">{clock(first.offsetMs)}</span>
                  </Link>
                </Button>
              )}
              <Time iso={report.createdAt} className="w-9 shrink-0 text-right text-xs text-subtle" />
            </li>
          );
        })}
      </Rows>
      {reports.length > shown.length && (
        <ShowMore onClick={() => setAll(true)}>Show {reports.length - shown.length} more</ShowMore>
      )}
    </Part>
  );
}
const ShowMore = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button
    type="button"
    onClick={onClick}
    className="mt-2 text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
  >
    {children}
  </button>
);

/* ── Occurrences ── */

const PAGE = 10;
const moment = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function Occurrences({
  error,
  items,
  reports,
  shownStack,
}: {
  error: ErrorGroup;
  items: readonly Diagnostic[];
  reports: readonly ReportWithError[];
  /** The trace that is already on the page. */
  shownStack: string | null;
}) {
  const open = useQueryParam("occurrence");
  const at = items.findIndex((item) => item.id === open);
  const [limit, setLimit] = useState(PAGE);
  // A shared link can point at one further down.
  const shown = items.slice(0, Math.max(limit, at + 1));
  const byId = new Map(reports.flatMap((report) => report.hits.map((hit) => [hit.id, report] as const)));
  return (
    <Part
      title="Latest occurrences"
      note={error.count > items.length ? `${items.length} of ${compactNumber(error.count)}` : String(items.length)}
    >
      <Rows label="Latest occurrences">
        {shown.map((item) => (
          <Occurrence
            key={item.id}
            item={item}
            title={error.title}
            open={item.id === open}
            report={byId.get(item.id)}
            shownStack={shownStack}
          />
        ))}
      </Rows>
      {items.length > shown.length && (
        <ShowMore onClick={() => setLimit(shown.length + 30)}>
          Show {Math.min(30, items.length - shown.length)} more
        </ShowMore>
      )}
    </Part>
  );
}

function Occurrence({
  item,
  title,
  open,
  report,
  shownStack,
}: {
  item: Diagnostic;
  title: string;
  open: boolean;
  report: ReportWithError | undefined;
  shownStack: string | null;
}) {
  const { environment, stack, handled, extra } = dataOf(item);
  const info = environment ?? report?.recording?.environmentInfo ?? null;
  const line = item.message.split("\n", 1)[0] ?? "";
  const place = [info?.url && pathOf(info.url), info?.browser, info?.os, info?.release].filter(Boolean).join(", ");
  const differs = line !== title && !title.endsWith("…");
  const more = extra && Object.keys(extra).length > 0 ? JSON.stringify(extra, null, 2) : null;
  const panel = `${item.id}-details`;
  return (
    <li className="border-b border-line text-sm last:border-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setQuery({ occurrence: open ? null : item.id })}
        className="flex min-h-9 w-full cursor-pointer items-center gap-2 px-3 text-left transition-colors hover:bg-hover"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-subtle transition-transform", open && "rotate-90")} />
        <span className="shrink-0 text-xs tabular-nums">{moment.format(Date.parse(item.at))}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {differs && <span className="mr-2 font-mono text-ink">{line}</span>}
          {place}
        </span>
        {handled && (
          <span data-tip="The application caught it and reported it itself" className="shrink-0 text-xs text-subtle">
            Handled
          </span>
        )}
        {report?.recording && item.offsetMs !== null && (
          <Play aria-label="In a recording" className="size-3 shrink-0 fill-current text-subtle" />
        )}
        <Time iso={item.at} className="w-9 shrink-0 text-right text-xs text-subtle" />
      </button>
      {open && (
        <div id={panel} className="flex flex-col gap-3 px-3 pt-1 pb-3.5 pl-[34px]">
          {report && (
            <p className="flex min-w-0 items-center gap-1 text-xs text-muted">
              <span className="shrink-0">In the report</span>
              <ObjectLink target={{ type: "feedback", id: report.report.id }} mark={false} className="text-ink" />
            </p>
          )}
          {report?.recording && item.offsetMs !== null && (
            <div>
              <Button asChild>
                <Link href={watchHref(report.recording.id, item.offsetMs)}>
                  <Play className="size-3 fill-current" />
                  Watch it happen
                </Link>
              </Button>
            </div>
          )}
          {info && (
            <div className="max-w-md">
              <EnvironmentFacts info={info} />
            </div>
          )}
          {stack &&
            (stack === shownStack ? (
              <p className="text-xs text-subtle">The stack trace is the one above.</p>
            ) : (
              <TraceView stack={stack} className="bg-sunken" />
            ))}
          {!stack && <p className="text-xs text-subtle">It came without a stack trace.</p>}
          {more && (
            <div>
              <h4 className="mb-1 text-xs text-subtle">Sent along by the application</h4>
              <pre className="hx-scroll max-h-60 overflow-auto rounded-lg bg-sunken p-2.5 font-mono text-xs">
                {more}
              </pre>
            </div>
          )}
          {report && <Diagnostics items={report.diagnostics} />}
          {!info && !report && !more && (
            <p className="text-xs text-subtle">
              The application sent nothing about the browser, the release or what happened before.
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/* ── History ── */

function History({ id }: { id: string }) {
  const history = useActivity({ subjectType: "error_group", subjectId: id });
  if (history.error) return <LoadError what="the history" error={history.error} retry={() => void history.refetch()} />;
  if (history.items.length === 0) return null;
  return (
    <Part title="History">
      <ol className="flex flex-col">
        {history.items.map((activity) => (
          <li key={activity.id} className="flex items-start gap-[9px] py-1 text-xs leading-[18px] text-muted">
            <ActorMark actor={activity.actor} />
            <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <ActorName actor={activity.actor} className="text-ink" /> <ActivityText activity={activity} />
              <Time iso={activity.createdAt} className="ml-2 text-subtle" />
            </p>
          </li>
        ))}
      </ol>
      {history.hasNextPage && <ShowMore onClick={() => void history.fetchNextPage()}>Show earlier changes</ShowMore>}
    </Part>
  );
}
