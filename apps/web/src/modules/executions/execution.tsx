import {
  EXECUTION_FLAG_LABEL,
  type Execution,
  FAILURE_REASON_LABEL,
  hasUnfinishedWork,
  isActiveExecution,
  needsAnswer,
  type ObjectRef,
} from "@helix/contracts";
import * as Tabs from "@radix-ui/react-tabs";
import {
  Ban,
  ChevronDown,
  ChevronUp,
  Flag,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCcw,
  ShieldCheck,
  Star,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { canCancel, canPause, canResume } from "@/actions/other.ts";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { type Command, runCommand, useCommands } from "@/commands/registry.ts";
import { Timeline } from "@/components/activity.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Button, EmptyState, IconButton, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { ExecutionState } from "@/components/ui/icons.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { Strand } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { prefetchApi, useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { ApiError } from "@/lib/api.ts";
import { money, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { useReadReviewRequests } from "@/modules/inbox/read-on-open.ts";
import { Part } from "@/modules/issues/issue.tsx";
import { Link } from "@/nav/link.tsx";
import { getLocation, navigate, setQuery, useScrollMemory } from "@/nav/router.ts";
import { provenLine } from "@/preview/cards.tsx";
import { ActivityPanel } from "./activity-panel.tsx";
import { canGoOn, continueTitle } from "./answer.ts";
import { AnswerPanel } from "./answer-panel.tsx";
import { BriefPanel } from "./brief-panel.tsx";
import { ChangesPanel } from "./changes-panel.tsx";
import { EvidenceList } from "./evidence-panel.tsx";
import { firstTab, RUN_TABS, type RunTab } from "./proof.ts";
import { NextStep } from "./review-bar.tsx";
import { RunFacts } from "./run-facts.tsx";
import { RunnerNotice } from "./runner-notice.tsx";
import { neighbourRun, placeAmongRuns } from "./trail.ts";
import { useChoice } from "./use-address.ts";
import { useRunTime } from "./use-run-time.ts";

export function ExecutionPage({ params }: { params: Record<string, string> }) {
  const run = useRow("executions", params.id);
  return run ? <Found run={run} /> : <NotInMemory id={params.id ?? ""} />;
}

/** Old finished runs are not kept in memory. Ask the server before saying it does not exist. */
function NotInMemory({ id }: { id: string }) {
  const { isPending, data, error, refetch } = useApi("executions.get", { params: { id } }, { enabled: id !== "" });
  if (data) return <Found run={data.execution} />;
  return (
    <Page title="Run">
      {isPending ? (
        <Skeleton lines={8} className="mx-auto max-w-3xl p-8" />
      ) : error && !(error instanceof ApiError && error.status === 404) ? (
        <LoadError what="this run" error={error} retry={() => void refetch()} />
      ) : (
        <EmptyState
          title="This run does not exist"
          action={
            <Button asChild>
              <Link href="/executions">Show all runs</Link>
            </Button>
          }
        >
          It was removed with its issue, or the address is wrong.
        </EmptyState>
      )}
    </Page>
  );
}

function Found({ run }: { run: Execution }) {
  const target: ObjectRef = { type: "execution", id: run.id };
  const issue = useRow("issues", run.issueId);
  const starred = isFavorite(usePreference("favorites"), target);
  const place = placeAmongRuns(run.id);
  const commands = useMemo((): Command[] => {
    const go = (step: 1 | -1) => () => {
      const next = neighbourRun(run.id, step);
      if (!next) return;
      // The tab stays, so a reviewer can go through the changes of one run after the other.
      const tab = getLocation().query.get("tab");
      navigate(`/executions/${next}${tab ? `?tab=${tab}` : ""}`, { replace: true });
    };
    return [
      {
        id: "run.next",
        title: "Next run",
        group: "Go to",
        shortcut: "j",
        when: () => Boolean(neighbourRun(run.id, 1)),
        run: go(1),
      },
      {
        id: "run.previous",
        title: "Previous run",
        group: "Go to",
        shortcut: "k",
        when: () => Boolean(neighbourRun(run.id, -1)),
        run: go(-1),
      },
    ];
  }, [run.id]);
  useCommands(commands);
  const name = `Run ${run.number}`;
  return (
    <Page
      target={target}
      documentTitle={issue ? `${name}, ${issue.identifier}` : name}
      label={name}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          {issue && (
            <>
              <Link
                href={hrefFor({ type: "issue", id: issue.id })}
                data-obj={refKey({ type: "issue", id: issue.id })}
                className="hidden tabular-nums text-muted hover:text-ink @lg/dashboard-shell:inline"
              >
                {issue.identifier}
              </Link>
              <span className="hidden text-faint @lg/dashboard-shell:inline">/</span>
            </>
          )}
          {/* Never cut: "Run 2" is another run than "Run 27". */}
          <span className="shrink-0 font-semibold tabular-nums">{name}</span>
        </span>
      }
      status={
        place && (
          <span className="hidden items-center gap-0.5 @lg/dashboard-shell:flex">
            <TitleNote>
              {place.position} of {place.total}
            </TitleNote>
            <IconButton
              label="Previous run"
              shortcut="k"
              className="size-6"
              disabled={place.position === 1}
              onClick={() => commands[1]?.run?.({ targets: [], path: "" })}
            >
              <ChevronUp />
            </IconButton>
            <IconButton
              label="Next run"
              shortcut="j"
              className="size-6"
              disabled={place.position === place.total}
              onClick={() => commands[0]?.run?.({ targets: [], path: "" })}
            >
              <ChevronDown />
            </IconButton>
          </span>
        )
      }
      headerActions={
        <>
          <IconButton
            label={starred ? "Remove from favorites" : "Add to favorites"}
            shortcut="shift+f"
            // The menu beside it has the same command, and the number of the run needs the room.
            className="hidden @sm/dashboard-shell:inline-grid"
            onClick={() => toggleFavorite(target)}
          >
            <Star className={cn(starred && "fill-current")} />
          </IconButton>
          <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
            <MoreHorizontal />
          </IconButton>
          <Controls run={run} />
        </>
      }
      scroll={false}
    >
      <Body key={run.id} run={run} page />
    </Page>
  );
}

export function ExecutionDetail({ id }: { id: string }) {
  const run = useRow("executions", id);
  if (!run) return <EmptyState title="This run is not available" />;
  return <Body key={id} run={run} page={false} />;
}

/** The controls that make sense right now. Everything else is in the menu and the command bar. */
function Controls({ run }: { run: Execution }) {
  const can = useCan("executions.dispatch");
  const goesOn = useDerived(
    ["executions", "agents", "runners", "pullRequests"],
    () => (canGoOn(run) ? continueTitle(run) : null),
    [run],
  );
  const context = { targets: [{ type: "execution" as const, id: run.id }], path: "" };
  if (!can) return null;
  return (
    <>
      {canCancel(run) && (
        <Button onClick={() => runCommand("execution.cancel", context)}>
          <Ban /> {run.state === "verifying" ? "Stop the checks" : "Cancel"}
        </Button>
      )}
      {canPause(run) && (
        <Button onClick={() => runCommand("execution.pause", context)}>
          <Pause /> Pause
        </Button>
      )}
      {canResume(run) && (
        <Button variant="agent" onClick={() => runCommand("execution.resume", context)}>
          <Play /> Resume
        </Button>
      )}
      {run.state === "ready" && run.filesChanged > 0 && (
        <Button onClick={() => runCommand("run.verify", context)}>
          <ShieldCheck /> Verify again
        </Button>
      )}
      {goesOn && (
        <Button variant="agent" onClick={() => runCommand("execution.continue", context)}>
          <Play /> {goesOn}
        </Button>
      )}
      {["failed", "canceled", "completed"].includes(run.state) && (
        <Button onClick={() => runCommand("execution.retry", context)}>
          <RefreshCcw /> {hasUnfinishedWork(run) ? "Start over" : "Run again"}
        </Button>
      )}
    </>
  );
}

const TAB_LABEL: Record<RunTab, string> = {
  evidence: "Evidence",
  changes: "Changes",
  log: "Work log",
  brief: "Brief",
};

/** The same content as a page and beside one. Each tab scrolls by itself, so the decision stays in reach. */
function Body({ run, page }: { run: Execution; page: boolean }) {
  useReadReviewRequests(run.id);
  const detail = useApi("executions.get", { params: { id: run.id } });
  const [chosen, choose] = useChoice("tab", page);
  // Decided on arrival. A run that finishes while someone reads its log does not take the log away. After a reload the
  // copy on this device comes first, which can still say that a finished run is working, so that does not decide it.
  const isCopy = useSession((session) => session.connection === "connecting");
  const [decided, decide] = useState<RunTab | null>(null);
  const initial = decided ?? firstTab(run);
  if (decided === null && !isCopy) decide(initial);
  const tab = RUN_TABS.find((each) => each === chosen) ?? initial;
  const setTab = useCallback((next: RunTab) => choose(next === initial ? null : next), [choose, initial]);
  const openFile = useCallback(
    (path: string) => {
      if (page) setQuery({ tab: "changes", file: path }, {});
      else navigate(`/executions/${run.id}?tab=changes&file=${encodeURIComponent(path)}`);
    },
    [page, run.id],
  );
  useEffect(() => {
    if (run.state === "ready" && run.filesChanged > 0) prefetchApi("executions.files", { params: { id: run.id } });
  }, [run.id, run.state, run.filesChanged]);

  const canDispatch = useCan("executions.dispatch");
  const verifiable = canDispatch && run.state === "ready" && run.filesChanged > 0;
  const commands = useMemo(
    (): Command[] => [
      ...RUN_TABS.map(
        (each, i): Command => ({
          id: `run.tab.${each}`,
          title: `Show the ${TAB_LABEL[each].toLowerCase()}`,
          group: "View",
          shortcut: `${i + 1}`,
          run: () => setTab(each),
        }),
      ),
      {
        id: "run.verify",
        title: "Verify again",
        group: "Execution",
        icon: ShieldCheck,
        keywords: "check independent clean checkout",
        when: () => verifiable,
        run: () => verifyAgain(run.id),
      },
    ],
    [run.id, setTab, verifiable],
  );
  useCommands(commands);

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => setTab(value as RunTab)}
      className="@container/run flex min-h-0 flex-1 flex-col"
    >
      <Summary run={run} page={page} />
      {needsAnswer(run) && <AnswerPanel run={run} />}
      {run.state === "queued" && (
        <div className="mb-3 shrink-0 empty:hidden">
          <RunnerNotice run={run} />
        </div>
      )}
      <Tabs.List
        aria-label="Parts of this run"
        // The padding above leaves room for the focus ring, which would be cut off otherwise.
        className="hx-no-scrollbar -mt-1 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-3 pt-1 pb-2"
      >
        {RUN_TABS.map((each, i) => (
          <Tabs.Trigger
            key={each}
            value={each}
            data-tip={TAB_LABEL[each]}
            data-shortcut={`${i + 1}`}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-subtle transition-colors hover:bg-hover hover:text-ink data-[state=active]:bg-active data-[state=active]:font-medium data-[state=active]:text-ink pointer-coarse:h-10"
          >
            {TAB_LABEL[each]}
            {each === "changes" && run.filesChanged > 0 && (
              <span className="text-2xs font-normal tabular-nums text-subtle">{run.filesChanged}</span>
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content key={tab} value={tab} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        {tab === "evidence" ? (
          <Scroller name={`evidence:${run.id}`}>
            <EvidenceTab run={run} detail={detail} />
          </Scroller>
        ) : tab === "changes" ? (
          <ChangesPanel run={run} commits={detail.data?.commits ?? []} />
        ) : tab === "log" ? (
          <ActivityPanel run={run} inAddress={page} openFile={openFile} />
        ) : (
          <Scroller name={`brief:${run.id}`}>
            <BriefPanel run={run} detail={detail.data?.execution} />
          </Scroller>
        )}
      </Tabs.Content>
      <NextStep run={run} detail={detail.data?.execution} records={detail.data?.verifications} />
    </Tabs.Root>
  );
}

function verifyAgain(id: string): void {
  mutate(
    "executions.reverify",
    { params: { id } },
    { failure: `verify run ${store.get("executions", id)?.number ?? ""} again`.replace("  ", " ") },
  ).catch(() => {});
}

function Scroller({ name, children }: { name: string; children: ReactNode }) {
  const ref = useScrollMemory(name);
  return (
    <div ref={ref} className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto">
      {children}
    </div>
  );
}

/** Stays above every tab: what this is about, who works on it, how it stands. */
function Summary({ run, page }: { run: Execution; page: boolean }) {
  const issue = useRow("issues", run.issueId);
  const agent = useRow("agents", run.agentId);
  const active = isActiveExecution(run.state);
  const took = useRunTime(run);
  return (
    <div className="shrink-0 px-5 pt-4 pb-3">
      <div className="flex items-start gap-3">
        <h2 className="min-w-0 flex-1 text-lg leading-snug font-semibold tracking-[-0.01em] text-pretty">
          {issue ? (
            <Link
              href={hrefFor({ type: "issue", id: issue.id })}
              data-obj={refKey({ type: "issue", id: issue.id })}
              className="hover:underline hover:decoration-line-strong hover:underline-offset-4"
            >
              {issue.title}
            </Link>
          ) : (
            <span className="text-muted">Its issue is not available</span>
          )}
        </h2>
        {!page && (
          <span className="flex shrink-0 items-center gap-1.5">
            <Controls run={run} />
          </span>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
        <ExecutionState run={run} className="text-sm" />
        <span className="flex items-center gap-1.5">
          {agent && <AgentMark kind={agent.kind} />}
          {agent?.name ?? "A removed agent"}
        </span>
        {took !== null && <span className="tabular-nums">{active ? `${took} since it started` : took}</span>}
        {run.usage.costUsd !== null && <span className="tabular-nums">{money(run.usage.costUsd)}</span>}
        {run.filesChanged > 0 && (
          <span className="tabular-nums">
            {plural(run.filesChanged, "file")} <span className="text-good">+{run.additions}</span>{" "}
            <span className="text-bad">−{run.deletions}</span>
            {hasUnfinishedWork(run) && ", unfinished"}
          </span>
        )}
        <span className="flex items-center gap-2">
          <Strand evidence={run.evidence} />
          {/* The reviewer's decision is already said on the left. Next to it stands what HELIX found. */}
          {provenLine(run.review ? { review: null, evidence: { ...run.evidence, human_approval: null } } : run)}
        </span>
        {run.pullRequestId && <ObjectLink target={{ type: "pull_request", id: run.pullRequestId }} />}
      </div>
      {active && run.currentActivity && (
        <p
          role="status"
          className={cn(
            "mt-2 truncate text-sm",
            run.state === "queued" || run.state === "paused" ? "text-warn" : "text-agent",
          )}
          title={run.currentActivity}
        >
          {run.currentActivity}
        </p>
      )}
      {run.failureReason && !needsAnswer(run) && (
        <p className="mt-2 max-w-[90ch] text-sm">
          <span className="font-medium text-bad">{FAILURE_REASON_LABEL[run.failureReason]}.</span>{" "}
          {run.failureDetail && (
            <span className="whitespace-pre-line text-muted [overflow-wrap:anywhere]">{run.failureDetail}</span>
          )}
        </p>
      )}
    </div>
  );
}

function EvidenceTab({ run, detail }: { run: Execution; detail: ReturnType<typeof useApi<"executions.get">> }) {
  return (
    <div className="grid w-full grid-cols-1 content-start @3xl/run:min-h-full @3xl/run:grid-cols-[minmax(0,1fr)_280px]">
      <div className="flex min-w-0 max-w-[880px] flex-col gap-7 px-5 pt-5 pb-10">
        {run.flags.length > 0 && (
          <Part title="Look at these first">
            <ul className="flex flex-col gap-1.5 text-sm">
              {run.flags.map((flag) => (
                <li key={flag} className="flex items-start gap-2">
                  <Flag className="mt-[3px] size-3.5 shrink-0 text-warn" aria-hidden />
                  {EXECUTION_FLAG_LABEL[flag]}
                </li>
              ))}
            </ul>
          </Part>
        )}
        <Part title="What is proven" note="From the agent's word to a confirmed fix">
          {detail.data ? (
            <EvidenceList run={run} detail={detail.data.execution} verifications={detail.data.verifications} />
          ) : detail.error ? (
            <p role="alert" className="text-sm text-bad">
              Could not load the evidence. {detail.error.message}{" "}
              <button type="button" onClick={() => void detail.refetch()} className="font-medium underline">
                Try again
              </button>
            </p>
          ) : (
            <Skeleton lines={9} />
          )}
        </Part>
        <div className="@3xl/run:hidden">
          <RunFacts run={run} />
        </div>
        <Timeline
          subject={{ type: "execution", id: run.id }}
          note={
            isActiveExecution(run.state)
              ? "The agent does not read this while it works. The next run that follows this one is told what you write."
              : undefined
          }
        />
      </div>
      <aside aria-label="Facts about this run" className="hidden border-l border-line px-5 pt-5 pb-10 @3xl/run:block">
        <RunFacts run={run} />
      </aside>
    </div>
  );
}
