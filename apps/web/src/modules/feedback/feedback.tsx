import type { Feedback, FeedbackKind } from "@helix/contracts";
import {
  ArrowDownUp,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FolderKanban,
  Inbox,
  Mail,
  MessageSquarePlus,
  RotateCcw,
  SearchX,
  Tag,
  Unlink,
  UserRound,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { announceLink, linkFeedback, wasAnnounced } from "@/actions/other.ts";
import { projectOptions } from "@/commands/core.tsx";
import {
  type Command,
  type CommandContext,
  getCommand,
  getContext,
  onlyType,
  registerCommands,
  runCommand,
  targetsOf,
  useTargets,
} from "@/commands/registry.ts";
import { FilterBar } from "@/components/filter-bar.tsx";
import { ObjectList, SelectionBar } from "@/components/list.tsx";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuRadioGroup,
  DashboardMenuRadioItem,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Button, EmptyState, IconButton, Input } from "@/components/ui/basics.tsx";
import { iCan, useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { prefetchApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { goBack, navigate, setQuery, useQueryParam } from "@/nav/router.ts";
import { customerOptions } from "./customer-options.tsx";
import {
  foldAll,
  putBack,
  reasonOptions,
  setCustomer,
  setProject,
  unfold,
  unlinkFeedback,
  wasHandled,
} from "./feedback-actions.ts";
import { kindOptions, Report } from "./feedback-detail.tsx";
import { ErrorList } from "./feedback-errors.tsx";
import { isSort, placeOf, SORTS, type Sort, TriageRow, useFeedbackGroups } from "./feedback-list.tsx";
import { linkOptions } from "./feedback-matches.tsx";
import { RecordDialog } from "./feedback-record.tsx";
import { isTab, nextAfter, type Tab } from "./feedback-state.ts";

export { FeedbackDetail } from "./feedback-detail.tsx";

const TAB_LABEL: Record<Tab, string> = {
  new: "New",
  linked: "Linked",
  fixed: "Fixed, not told",
  closed: "Closed",
  all: "All",
  errors: "Errors",
};
/** Room for the list and a readable report. Measured on the page, because the sidebar and the side panel take some. */
const WIDE = 760;

interface Where {
  tab: Tab;
  query: string;
  sort: Sort;
}
/** Everything needed to see the same list and report again is in the address. */
function address(id: string | null, { tab, query, sort }: Where): string {
  const search = new URLSearchParams();
  if (id || query || tab !== "new") search.set("tab", tab);
  if (query) search.set("q", query);
  if (sort !== "newest") search.set("sort", sort);
  return `/feedback${id ? `/${id}` : ""}${search.size > 0 ? `?${search}` : ""}`;
}

export function FeedbackPage({ params }: { params: Record<string, string> }) {
  const query = useQueryParam("q") ?? "";
  const asked = useQueryParam("tab");
  const sorted = useQueryParam("sort");
  const isAdding = useQueryParam("new") !== null;
  const forCustomer = useQueryParam("customer");
  const showIgnored = useQueryParam("ignored") !== null;
  const canWrite = useCan("feedback.write");
  const [frame, wide] = useWide();
  const paramId = params.id ?? null;
  // A link to one report opens the list it belongs to.
  const home = useDerived(["feedback", "issues"], () => {
    const item = store.get("feedback", paramId);
    return item ? placeOf(item) : null;
  }, [paramId]);
  const tab: Tab = isTab(asked) ? asked : query || (paramId && !home) ? "all" : (home ?? "new");
  const sort: Sort = isSort(sorted) ? sorted : "newest";
  const isErrors = tab === "errors";

  const { groups, scope } = useFeedbackGroups(tab, query, sort);
  const order = useMemo(() => groups.flatMap((group) => group.items.map((item) => item.id)), [groups]);
  const openId = isErrors ? null : (paramId ?? (wide ? (order[0] ?? null) : null));
  const at = openId ? order.indexOf(openId) : -1;
  const counts = useDerived(["feedback", "issues", "errorGroups"], () => {
    const found = { new: 0, fixed: 0, errors: 0 };
    for (const item of store.all("feedback")) {
      const place = placeOf(item);
      if (place === "new" || place === "fixed") found[place]++;
    }
    for (const each of store.all("errorGroups")) if (!each.issueId && !each.ignoredAt) found.errors++;
    return found;
  });

  const state = { where: { tab, query, sort }, order, openId, paramId, wide };
  const live = useRef(state);
  useLayoutEffect(() => {
    live.current = state;
  });
  const open = useCallback((id: string) => {
    const now = live.current;
    // A form that is still unfolded would take the keyboard when its report is opened again.
    foldAll();
    // Beside the list, or stepping from one report to the next, Back should leave the queue and not replay it.
    navigate(address(id, now.where), { replace: now.wide || now.paramId !== null });
  }, []);
  const openItem = useCallback((item: Feedback) => open(item.id), [open]);
  const go = useCallback(
    (step: 1 | -1) => {
      const { order: ids, openId: current, wide: beside } = live.current;
      const list = getCommand(step === 1 ? "list.next" : "list.previous");
      if (beside && list?.run && current && ids.includes(current)) {
        // The list knows which groups are folded, and scrolls. It moves its cursor, and the report follows.
        useTargets.setState({ cursor: { type: "feedback", id: current } });
        list.run(getContext());
        const { cursor } = useTargets.getState();
        if (cursor && cursor.id !== current) open(cursor.id);
        return;
      }
      const next = current && ids.includes(current) ? ids[ids.indexOf(current) + step] : ids[0];
      if (next) open(next);
    },
    [open],
  );

  // The address always names the open report and its list, so it can be shared and survives a reload.
  useEffect(() => {
    if (isAdding || isErrors) return;
    if (paramId ? !isTab(asked) : wide && openId) navigate(address(openId, live.current.where), { replace: true });
  }, [isAdding, isErrors, paramId, asked, wide, openId]);

  useNextAfterHandling({
    order,
    scope,
    paramId,
    wide,
    open,
    close: () => navigate(address(null, state.where), { replace: true }),
  });

  // Commands act on the report being read, unless the pointer or the selection says otherwise.
  const listId = `feedback:${tab}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list sets its own cursor when it appears
  useEffect(() => {
    if (wide && openId) useTargets.setState({ cursor: { type: "feedback", id: openId } });
  }, [wide, openId, listId]);
  const pointAtOpen = () => {
    const { openId: current, wide: beside } = live.current;
    if (beside && current) useTargets.setState({ cursor: { type: "feedback", id: current } });
  };

  // The next one is read before it is asked for, so moving on is immediate.
  const upcoming = at >= 0 ? order[at + 1] : undefined;
  useEffect(() => {
    if (!upcoming) return;
    const timer = setTimeout(() => {
      for (const name of ["feedback.get", "feedback.similar", "feedback.context"] as const)
        prefetchApi(name, { params: { id: upcoming } });
    }, 250);
    return () => clearTimeout(timer);
  }, [upcoming]);

  // The list brings its own j and k, and the newest registration of a key wins. So these are registered again after every
  // new list, and only once it is settled: in development React mounts, unmounts and mounts it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (isErrors) return;
    let stop = () => {};
    const timer = setTimeout(() => {
      stop = registerCommands(triageCommands(go, open, live));
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [go, open, isErrors, listId, wide, canWrite]);

  const closeDialog = () => setQuery({ new: null, customer: null });
  const isReading = !wide && openId !== null;
  const place = { position: at + 1, total: order.length, go };
  const hasNone = order.length === 0 && !paramId;
  return (
    <Page
      title={
        isReading ? (
          <span className="flex items-center gap-1">
            <IconButton label="Back" className="-ml-1.5" onClick={() => goBack(address(null, live.current.where))}>
              <ChevronLeft />
            </IconButton>
            Feedback
          </span>
        ) : (
          "Feedback"
        )
      }
      label="Feedback"
      documentTitle="Feedback"
      madeOf={["feedback", "errorGroups"]}
      target={openId ? { type: "feedback", id: openId } : null}
      scroll={false}
      status={
        isReading && at >= 0 ? (
          <span className="flex items-center">
            <TitleNote>
              {at + 1} of {order.length}
            </TitleNote>
            <IconButton label="Previous report" shortcut="k" disabled={at === 0} onClick={() => go(-1)}>
              <ChevronUp />
            </IconButton>
            <IconButton label="Next report" shortcut="j" disabled={at === order.length - 1} onClick={() => go(1)}>
              <ChevronDown />
            </IconButton>
          </span>
        ) : undefined
      }
      headerActions={
        isReading ? undefined : (
          <>
            <Button asChild variant="ghost">
              <Link href="/customers">
                <Building2 /> Customers
              </Link>
            </Button>
            {canWrite && (
              <Button onClick={() => setQuery({ new: "1" })}>
                <MessageSquarePlus /> Record feedback
              </Button>
            )}
          </>
        )
      }
      {...(isReading
        ? {}
        : {
            tabs: (Object.keys(TAB_LABEL) as Tab[]).map((value) => ({
              value,
              label: TAB_LABEL[value],
              ...(value in counts && counts[value as keyof typeof counts] > 0
                ? { count: counts[value as keyof typeof counts] }
                : {}),
            })),
            tab,
            onTabChange: (value: string) => {
              const next = value as Tab;
              const keeps = next !== "errors" && !isErrors;
              navigate(address(null, { tab: next, query: keeps ? query : "", sort }));
            },
            filters: isErrors ? (
              <Input
                type="search"
                aria-label="Search errors"
                placeholder="Search errors by message, place or project"
                value={query}
                onChange={(event) => setQuery({ q: event.target.value })}
                className="h-(--hx-control) max-w-md bg-transparent text-sm shadow-none"
              />
            ) : (
              <FilterBar
                type="feedback"
                value={query}
                onChange={(next) => navigate(address(paramId, { tab, query: next, sort }), { replace: true })}
                noun="feedback"
              />
            ),
            toolbarActions: isErrors ? (
              <Button
                variant={showIgnored ? "muted" : "secondary"}
                aria-pressed={showIgnored}
                onClick={() => setQuery({ ignored: showIgnored ? null : "1" })}
              >
                Show ignored
              </Button>
            ) : (
              <SortMenu value={sort} onChange={(next) => setQuery({ sort: next === "newest" ? null : next })} />
            ),
          })}
    >
      <div ref={frame} className="flex min-h-0 flex-1">
        {isErrors ? (
          <ErrorList query={query} showIgnored={showIgnored} />
        ) : hasNone ? (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <NothingHere tab={tab} query={query} canWrite={canWrite} />
          </div>
        ) : (
          <>
            {!isReading && (
              <div
                onPointerLeave={pointAtOpen}
                className={cn(
                  "relative flex min-h-0 min-w-0 flex-col",
                  wide ? "w-[min(400px,38%)] shrink-0 border-r border-line" : "flex-1",
                )}
              >
                <ObjectList
                  key={listId}
                  id={listId}
                  type="feedback"
                  label="Feedback"
                  lines={2}
                  groups={groups}
                  renderRow={tab === "all" || tab === "closed" ? renderWithIssue : renderPlain}
                  onOpen={openItem}
                  openId={wide ? openId : null}
                  selectable={canWrite}
                  empty={<NothingHere tab={tab} query={query} canWrite={canWrite} />}
                />
                <TriageSelection />
              </div>
            )}
            {openId && (
              <div
                key={openId}
                className="obsidian-dashboard-shell-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
              >
                <Report id={openId} {...(wide ? { place } : { place: { ...place, position: 0 } })} />
              </div>
            )}
          </>
        )}
      </div>
      <RecordDialog
        open={isAdding && canWrite}
        customerId={forCustomer}
        onClose={closeDialog}
        onRecorded={(id) => navigate(address(id, { tab: "new", query: "", sort }), { replace: true })}
      />
    </Page>
  );
}
const renderPlain = (item: Feedback) => <TriageRow item={item} showIssue={false} />;
const renderWithIssue = (item: Feedback) => <TriageRow item={item} showIssue />;

function useWide(): [(element: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.innerWidth >= WIDE + 220);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setWide(element.clientWidth >= WIDE);
    const observer = new ResizeObserver(() => setWide(element.clientWidth >= WIDE));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [measure, wide];
}

/**
 * Goes on to the next report when the open one left the list because this person dealt with it. When a colleague did,
 * or it was only filtered out by an edit elsewhere, it stays: nothing should disappear from under a reader.
 */
function useNextAfterHandling({
  order,
  scope,
  paramId,
  wide,
  open,
  close,
}: {
  order: readonly string[];
  scope: string;
  paramId: string | null;
  wide: boolean;
  open: (id: string) => void;
  close: () => void;
}): void {
  const last = useRef<{ order: readonly string[]; scope: string; item: Feedback | undefined } | null>(null);
  useEffect(() => {
    const before = last.current;
    const item = store.get("feedback", paramId);
    last.current = { order, scope, item };
    if (!before || !paramId || !before.order.includes(paramId) || order.includes(paramId)) return;
    if (before.scope !== scope) {
      // Another filter, not another report: show the first of what it found.
      if (wide && order[0]) open(order[0]);
      return;
    }
    if (!store.isPending("feedback", paramId) && !wasHandled(paramId)) return;
    if (item?.issueId && before.item?.id === item.id && before.item.issueId !== item.issueId) {
      // Linked from the command bar, which says nothing. An issue without a number is new and has its own message.
      const issue = store.get("issues", item.issueId);
      if (!wasAnnounced(paramId) && issue && issue.number > 0) announceLink([before.item], issue.id);
    }
    const next = nextAfter(before.order, order, paramId);
    if (next) open(next);
    else close();
  });
}

function SortMenu({ value, onChange }: { value: Sort; onChange: (value: Sort) => void }) {
  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <Button>
          <ArrowDownUp /> <span className="hidden sm:inline">{SORTS[value]}</span>
        </Button>
      </DashboardMenuTrigger>
      <DashboardMenuContent align="end">
        <DashboardMenuRadioGroup value={value} onValueChange={(next) => isSort(next) && onChange(next)}>
          {Object.entries(SORTS).map(([id, label]) => (
            <DashboardMenuRadioItem key={id} value={id}>
              {label}
            </DashboardMenuRadioItem>
          ))}
        </DashboardMenuRadioGroup>
      </DashboardMenuContent>
    </DashboardMenu>
  );
}

function TriageSelection() {
  const canCreate = useCan("issues.write");
  return (
    <SelectionBar noun="report">
      <Button variant="ghost" onClick={() => runCommand("feedback.link")}>
        Link
      </Button>
      {canCreate && (
        <Button variant="ghost" onClick={() => runCommand("feedback.issue")}>
          Create issue
        </Button>
      )}
      <Button variant="ghost" onClick={() => runCommand("feedback.dismiss")}>
        Dismiss
      </Button>
    </SelectionBar>
  );
}

const EMPTY: Record<Exclude<Tab, "errors">, { title: string; text: string }> = {
  new: {
    title: "Nothing new",
    text: "Every report is on an issue or dismissed. New ones appear here as people write.",
  },
  linked: {
    title: "No reports on open issues",
    text: "Reports appear here while the issue they are on is being worked on.",
  },
  fixed: {
    title: "Everyone knows",
    text: "When an issue is fixed, the people who reported it appear here until they are told.",
  },
  closed: { title: "Nothing closed yet", text: "Reports end up here when they are dismissed, or fixed and answered." },
  all: { title: "No feedback yet", text: "" },
};
function NothingHere({ tab, query, canWrite }: { tab: Tab; query: string; canWrite: boolean }) {
  const isEmpty = useDerived(["feedback"], () => store.all("feedback").length === 0);
  const record: ReactNode = canWrite && (
    <Button variant="primary" onClick={() => setQuery({ new: "1" })}>
      <MessageSquarePlus /> Record feedback
    </Button>
  );
  if (isEmpty)
    return (
      <EmptyState icon={<Inbox />} title="No feedback yet" action={record}>
        What your customers write appears here. To put the feedback widget on your site, open{" "}
        <Link href="/projects" className="text-ink underline underline-offset-2">
          a project
        </Link>{" "}
        and connect an application. You can also record what someone told you.
      </EmptyState>
    );
  if (query)
    return (
      <EmptyState
        icon={<SearchX />}
        title="No reports match"
        action={
          <Button onClick={() => navigate(address(null, { tab: "all", query, sort: "newest" }), { replace: true })}>
            Search all feedback
          </Button>
        }
      >
        Remove a filter, or look in every tab.
      </EmptyState>
    );
  const { title, text } = EMPTY[tab === "errors" ? "all" : tab];
  return (
    <EmptyState icon={<Inbox />} title={title}>
      {text}
    </EmptyState>
  );
}

/* ── Keys ── */

const isFeedback = onlyType("feedback");
const idsIn = (context: CommandContext) => targetsOf(context, "feedback");
const every = (context: CommandContext, test: (item: Feedback) => boolean) =>
  isFeedback(context) &&
  idsIn(context).every((id) => {
    const item = store.get("feedback", id);
    return item !== undefined && test(item);
  });

/**
 * Only while this page is open. The general feedback commands (link, create an issue, dismiss) are always there; these
 * add single keys for them, and the smaller corrections.
 */
function triageCommands(
  go: (step: 1 | -1) => void,
  open: (id: string) => void,
  live: { readonly current: { openId: string | null; wide: boolean } },
): Command[] {
  const canStep = () => live.current.wide || live.current.openId !== null;
  const canWrite = () => iCan("feedback.write");
  const single = (context: CommandContext) => idsIn(context).length === 1;
  const step = (id: string, title: string, shortcut: string, by: 1 | -1, hidden = false): Command => ({
    id,
    title,
    group: "Go to",
    shortcut,
    repeat: true,
    hidden,
    when: canStep,
    run: () => go(by),
  });
  return [
    step("triage.next", "Next report", "j", 1),
    step("triage.previous", "Previous report", "k", -1),
    step("triage.down", "Next report", "down", 1, true),
    step("triage.up", "Previous report", "up", -1, true),
    {
      id: "triage.create",
      title: "Create issue from this",
      group: "Feedback",
      shortcut: "c",
      hidden: true,
      when: (context) => iCan("issues.write") && every(context, (item) => item.status !== "linked"),
      run: (context) => {
        const [id] = idsIn(context);
        if (!id) return;
        if (!single(context)) return void runCommand("feedback.issue", context);
        if (id !== live.current.openId) open(id);
        unfold(id, "create");
      },
    },
    {
      id: "triage.link",
      title: "Link to issue",
      group: "Feedback",
      shortcut: "l",
      hidden: true,
      when: (context) => isFeedback(context) && canWrite(),
      options: (context) => linkOptions(idsIn(context), (issueId) => linkFeedback(idsIn(context), issueId)),
    },
    {
      id: "feedback.dismissReason",
      title: "Dismiss with reason",
      group: "Feedback",
      shortcut: "shift+backspace",
      when: (context) => canWrite() && every(context, (item) => item.status === "new"),
      options: (context) => reasonOptions(idsIn(context)),
    },
    {
      id: "feedback.tell",
      title: "Write to customer",
      group: "Feedback",
      icon: Mail,
      shortcut: "t",
      menu: true,
      keywords: "tell notify email answer reply",
      when: (context) =>
        canWrite() && single(context) && every(context, (item) => item.issueId !== null && item.customerId !== null),
      run: (context) => {
        const [id] = idsIn(context);
        if (!id) return;
        if (id !== live.current.openId) open(id);
        unfold(id, "tell");
      },
    },
    {
      id: "feedback.unlink",
      title: "Unlink issue",
      group: "Feedback",
      icon: Unlink,
      shortcut: "u",
      menu: true,
      when: (context) => canWrite() && every(context, (item) => item.issueId !== null),
      run: (context) => unlinkFeedback(idsIn(context)),
    },
    {
      id: "feedback.restore",
      title: "Put back to new",
      group: "Feedback",
      icon: RotateCcw,
      shortcut: "u",
      menu: true,
      keywords: "undo dismiss reopen",
      when: (context) => canWrite() && every(context, (item) => item.status === "dismissed"),
      run: (context) => putBack(idsIn(context)),
    },
    {
      id: "feedback.kind",
      title: "Change the kind",
      group: "Feedback",
      icon: Tag,
      menu: true,
      keywords: KIND_WORDS,
      when: (context) => isFeedback(context) && canWrite(),
      options: (context) => kindOptions(idsIn(context)),
    },
    {
      id: "feedback.customer",
      title: "Set customer",
      group: "Feedback",
      icon: UserRound,
      menu: true,
      keywords: "customer person sender",
      when: (context) => isFeedback(context) && canWrite(),
      options: (context) => {
        const ids = idsIn(context);
        const current = ids.length === 1 ? (store.get("feedback", ids[0])?.customerId ?? null) : null;
        return customerOptions((customerId) => setCustomer(ids, customerId), current, "Nobody known");
      },
    },
    {
      id: "feedback.project",
      title: "Move to project",
      group: "Feedback",
      icon: FolderKanban,
      shortcut: "shift+p",
      menu: true,
      when: (context) => isFeedback(context) && canWrite(),
      options: (context) => projectOptions((projectId) => setProject(idsIn(context), projectId)),
    },
  ];
}
const KIND_WORDS = (["bug", "feature", "general"] satisfies FeedbackKind[]).join(" ");
