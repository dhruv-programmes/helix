import type { ObjectRef, PullRequest } from "@helix/contracts";
import * as Tabs from "@radix-ui/react-tabs";
import { ArrowLeft, ChevronDown, ChevronUp, ExternalLink, MoreHorizontal, RefreshCw, Star } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { type Command, runCommand, useCommands } from "@/commands/registry.ts";
import { CopyButton } from "@/components/code.tsx";
import { Counts } from "@/components/diff/file-marks.tsx";
import { ChangedFiles } from "@/components/diff.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Button, EmptyState, IconButton, LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { BrandMark } from "@/components/ui/brands.tsx";
import { PullRequestIcon } from "@/components/ui/icons.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useRow } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { keyOf, queryClient, useApi } from "@/data/queries.ts";
import { useSession } from "@/data/sync.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { getLocation, navigate, setQuery, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { CommitBar } from "./commits.tsx";
import { MergeBar } from "./merge-bar.tsx";
import { Overview } from "./overview.tsx";
import { neighbourPull, placeAmongPulls } from "./trail.ts";

const TABS = ["overview", "changes"] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = { overview: "Overview", changes: "Changes" };

export function PullRequestPage({ params }: { params: Record<string, string> }) {
  const pr = useRow("pullRequests", params.id);
  const isLoaded = useSession((state) => state.phase === "ready");
  if (pr) return <Found pr={pr} />;
  return (
    <Page title="Pull request">
      {isLoaded ? (
        <EmptyState
          title="This pull request is not available"
          action={
            <Button asChild>
              <Link href="/development">Show pull requests</Link>
            </Button>
          }
        >
          It was deleted, or the address is wrong.
        </EmptyState>
      ) : (
        <Skeleton lines={6} className="p-5" />
      )}
    </Page>
  );
}

function Found({ pr }: { pr: PullRequest }) {
  const target: ObjectRef = { type: "pull_request", id: pr.id };
  const starred = isFavorite(usePreference("favorites"), target);
  const place = placeAmongPulls(pr.id);
  const commands = useMemo((): Command[] => {
    const go = (step: 1 | -1) => () => {
      const next = neighbourPull(pr.id, step);
      if (!next) return;
      // The tab stays, so a reviewer can read one change after the other.
      const tab = getLocation().query.get("tab");
      navigate(`/development/${next}${tab ? `?tab=${tab}` : ""}`, { replace: true });
    };
    return [
      {
        id: "pull.next",
        title: "Next pull request",
        group: "Go to",
        shortcut: "j",
        when: () => Boolean(neighbourPull(pr.id, 1)),
        run: go(1),
      },
      {
        id: "pull.previous",
        title: "Previous pull request",
        group: "Go to",
        shortcut: "k",
        when: () => Boolean(neighbourPull(pr.id, -1)),
        run: go(-1),
      },
    ];
  }, [pr.id]);
  useCommands(commands);
  const repository = useRow("repositories", pr.repositoryId);
  const name = `Pull request #${pr.number}`;
  return (
    <Page
      target={target}
      documentTitle={`#${pr.number} ${pr.title}`}
      label={name}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          <Link
            href="/development"
            aria-label="All pull requests"
            className="grid size-6 place-items-center rounded-md text-muted hover:bg-hover hover:text-ink @lg/dashboard-shell:hidden"
          >
            <ArrowLeft className="size-4" />
          </Link>
          {repository && (
            <>
              <Link
                href={hrefFor({ type: "repository", id: repository.id })}
                data-obj={refKey({ type: "repository", id: repository.id })}
                className="hidden truncate text-muted hover:text-ink @lg/dashboard-shell:inline"
              >
                {repository.name}
              </Link>
              <span className="hidden text-faint @lg/dashboard-shell:inline">/</span>
            </>
          )}
          <span className="font-semibold tabular-nums">#{pr.number}</span>
        </span>
      }
      status={
        place && (
          <span className="hidden items-center gap-0.5 @lg/dashboard-shell:flex">
            <TitleNote>
              {place.position} of {place.total}
            </TitleNote>
            <IconButton
              label="Previous pull request"
              shortcut="k"
              className="size-6"
              disabled={place.position === 1}
              onClick={() => runCommand("pull.previous")}
            >
              <ChevronUp />
            </IconButton>
            <IconButton
              label="Next pull request"
              shortcut="j"
              className="size-6"
              disabled={place.position === place.total}
              onClick={() => runCommand("pull.next")}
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
            onClick={() => toggleFavorite(target)}
          >
            <Star className={cn(starred && "fill-current")} />
          </IconButton>
          <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
            <MoreHorizontal />
          </IconButton>
          <Provider pr={pr} />
        </>
      }
      scroll={false}
    >
      <Body key={pr.id} pr={pr} page />
    </Page>
  );
}

export function PullRequestDetail({ id }: { id: string }) {
  const pr = useRow("pullRequests", id);
  if (!pr) return <EmptyState title="This pull request is not available" />;
  return <Body key={id} pr={pr} page={false} />;
}

/** What only exists for a pull request that lives on GitHub. */
function Provider({ pr }: { pr: PullRequest }) {
  const [busy, setBusy] = useState(false);
  if (pr.provider !== "github") return null;
  return (
    <>
      <IconButton
        label="Refresh from GitHub"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          mutate("pullRequests.sync", { params: { id: pr.id } }, { failure: "refresh from GitHub" })
            .then(() => {
              // The files and the commits are not part of what is kept in step by itself.
              void queryClient.invalidateQueries({ queryKey: keyOf("pullRequests.get", { params: { id: pr.id } }) });
              toast({ message: `Pull request #${pr.number} is up to date with GitHub` });
            })
            .catch(() => {})
            .finally(() => setBusy(false));
        }}
      >
        <RefreshCw className={cn(busy && "hx-live")} />
      </IconButton>
      {pr.url && (
        <Button asChild>
          <a href={pr.url} target="_blank" rel="noreferrer">
            <BrandMark brand="github" /> Open on GitHub <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </Button>
      )}
    </>
  );
}

/** The same content as a page and beside one. Only on its own page is the tab part of the address. */
function Body({ pr, page }: { pr: PullRequest; page: boolean }) {
  const run = useRow("executions", pr.executionId);
  const detail = useApi("pullRequests.get", { params: { id: pr.id } });
  const comments = useApi("comments.list", { query: { subjectType: "pull_request", subjectId: pr.id } });
  const asked = useQueryParam("tab");
  const file = useQueryParam("file");
  const commit = useQueryParam("commit");
  const [kept, setKept] = useState<Tab>("overview");
  // A link to a file or a commit means the changes, whether or not it says so.
  const inAddress: Tab = asked === "changes" || (asked === null && (file || commit)) ? "changes" : "overview";
  const tab = page ? inAddress : kept;
  const setTab = (next: Tab) => {
    if (page)
      setQuery({
        tab: next === "overview" ? null : next,
        ...(next === "overview" ? { file: null, commit: null } : {}),
      });
    else setKept(next);
  };

  // A copied link to a comment on a line leads to that line.
  const followed = useRef(false);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!page || followed.current || !comments.data || !id.startsWith("cmt_")) return;
    followed.current = true;
    if (!comments.data.some((comment) => comment.id === id && comment.anchor)) return;
    const { path, query } = getLocation();
    if (query.get("tab") !== "changes") navigate(`${path}?tab=changes#${id}`, { replace: true });
  }, [page, comments.data]);

  const latest = useRef(setTab);
  useEffect(() => {
    latest.current = setTab;
  });
  useCommands(
    useMemo(
      (): Command[] =>
        TABS.map((each, i) => ({
          id: `pull.tab.${each}`,
          title: `Show ${LABEL[each].toLowerCase()}`,
          group: "Pull request",
          shortcut: `${i + 1}`,
          when: ({ targets }) => targets.some(({ id }) => id === pr.id),
          run: () => latest.current(each),
        })),
      [pr.id],
    ),
  );

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => setTab(value as Tab)}
      className="@container/pull flex min-h-0 flex-1 flex-col"
    >
      <Summary pr={pr} page={page} />
      <Tabs.List
        aria-label="Parts of this pull request"
        // The padding above leaves room for the focus ring, which would be cut off otherwise.
        className="hx-no-scrollbar -mt-1 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-3 pt-1 pb-2"
      >
        {TABS.map((each, i) => (
          <Tabs.Trigger
            key={each}
            value={each}
            data-tip={LABEL[each]}
            data-shortcut={`${i + 1}`}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-subtle transition-colors hover:bg-hover hover:text-ink data-[state=active]:bg-active data-[state=active]:font-medium data-[state=active]:text-ink pointer-coarse:h-10"
          >
            {LABEL[each]}
            {each === "changes" && pr.filesChanged > 0 && (
              <span className="text-2xs font-normal tabular-nums text-subtle">{pr.filesChanged}</span>
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content key={tab} value={tab} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        {tab === "overview" ? (
          <Scroller name={`overview:${pr.id}`}>
            <Overview
              pr={pr}
              run={run}
              detail={detail.data}
              error={detail.error}
              retry={() => void detail.refetch()}
              onOpenChanges={() => setTab("changes")}
            />
          </Scroller>
        ) : (
          <Changes pr={pr} detail={detail} wanted={page ? commit : null} />
        )}
      </Tabs.Content>
      <MergeBar pr={pr} run={run} />
    </Tabs.Root>
  );
}

function Changes({
  pr,
  detail,
  wanted,
}: {
  pr: PullRequest;
  detail: ReturnType<typeof useApi<"pullRequests.get">>;
  wanted: string | null;
}) {
  const subject = useMemo(() => ({ type: "pull_request" as const, id: pr.id }), [pr.id]);
  if (detail.error)
    return <LoadError what="the changed files" error={detail.error} retry={() => void detail.refetch()} />;
  if (!detail.data) return <Skeleton lines={10} className="p-5" />;
  return (
    <>
      <CommitBar key={wanted} pr={pr} commits={detail.data.commits} wanted={wanted} />
      <ChangedFiles files={detail.data.files} subject={subject} />
    </>
  );
}

function Scroller({ name, children }: { name: string; children: ReactNode }) {
  const ref = useScrollMemory(name);
  return (
    <div ref={ref} className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto">
      {children}
    </div>
  );
}

const STATE: Record<PullRequest["state"], { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "text-muted" },
  open: { label: "Open", tone: "text-good" },
  merged: { label: "Merged", tone: "text-review" },
  closed: { label: "Closed", tone: "text-bad" },
};
/** Stays above both tabs: what it is, how it stands, and from where to where. */
function Summary({ pr, page }: { pr: PullRequest; page: boolean }) {
  const { label, tone } = STATE[pr.state];
  return (
    <div className="shrink-0 px-5 pt-4 pb-3">
      <div className="flex items-start gap-3">
        <h2 className="min-w-0 flex-1 text-lg leading-snug font-semibold tracking-[-0.01em] text-pretty [overflow-wrap:anywhere]">
          {pr.title}
        </h2>
        {!page && (
          <span className="flex shrink-0 items-center gap-1">
            <Provider pr={pr} />
          </span>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
        <span className={cn("flex items-center gap-1.5", tone)}>
          <PullRequestIcon state={pr.state} /> {label}
          <Time iso={pr.mergedAt ?? pr.createdAt} className="text-subtle" />
        </span>
        <span className="flex min-w-0 max-w-full items-center gap-1.5 font-mono text-xs">
          <span className="truncate" data-tip={pr.headBranch}>
            {pr.headBranch}
          </span>
          <CopyButton text={pr.headBranch} label="Copy the branch name" className="size-5" />
          <span className="font-sans text-subtle">into</span>
          <span className="shrink-0">{pr.baseBranch}</span>
        </span>
        <Counts additions={pr.additions} deletions={pr.deletions} />
      </div>
    </div>
  );
}
