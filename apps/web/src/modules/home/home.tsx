import { isWorkingExecution, type ObjectRef } from "@helix/contracts";
import { ListChecks, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { closePeek, useOverlays } from "@/app/dialogs.ts";
import { type Command, useCommands, useTargets } from "@/commands/registry.ts";
import { AnalyticsSurface } from "@/components/obsidian/analytics/parts.tsx";
import { Page } from "@/components/page.tsx";
import { Button } from "@/components/ui/basics.tsx";
import { iCan, useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { hrefFor, parseRef, refKey } from "@/data/objects.ts";
import { usePreference } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { getLocation, navigate, setQuery, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { Customize } from "./customize.tsx";
import { canShow, Details } from "./details.tsx";
import { bandsOf, chosenSections, type SectionId } from "./layout.ts";
import { Selection } from "./pieces.tsx";
import { SECTION_VIEW, useActiveRuns, useFailures, usePressing, useReviewQueue } from "./sections.tsx";
import { isSetupHidden, setSetupHidden, useSetupHidden } from "./setup-list.ts";
import { lacksAgents } from "./start.ts";
import { Start } from "./start.tsx";

/**
 * The Command Center. What waits for a person comes first; everything on it is computed from the records in memory, so
 * it is complete in the first frame and follows every change. Only the totals over a month are asked from the server.
 */
export function HomePage(_props: { params: Record<string, string> }) {
  const saved = usePreference("dashboard");
  const order = chosenSections(saved);
  const [customizing, setCustomizing] = useState(false);
  const started = useDerived(["issues", "feedback", "executions"], hasStarted);
  const canManageAgents = useCan("agents.manage");
  // Later only for those who can do something about it.
  const settingUp = useDerived(["runners", "agents"], agentsMissing) && canManageAgents;
  const setupHidden = useSetupHidden();
  const shown = parseRef(useQueryParam("show"));
  const via = useQueryParam("via");
  const peeking = useOverlays((state) => state.peek !== null);
  const selected = shown && canShow(shown.type) && !peeking ? shown : null;
  const scrollRef = useScrollMemory("home");
  const content = useRef<HTMLDivElement>(null);
  const key = selected && refKey(selected);

  const commands = useMemo((): Command[] => {
    const entries = () => {
      const all = [
        ...(content.current?.querySelectorAll<HTMLElement>("[data-entry], .review-row button[data-obj]") ?? []),
      ];
      // In the order they are seen: down one column, then down the next.
      const place = new Map(all.map((element) => [element, element.getBoundingClientRect()]));
      return all.sort((a, b) => {
        const [p, q] = [place.get(a) as DOMRect, place.get(b) as DOMRect];
        return Math.abs(p.left - q.left) > 80 ? p.left - q.left : p.top - q.top;
      });
    };
    const step = (by: 1 | -1) => {
      const list = entries();
      const { cursor } = useTargets.getState();
      const from = document.activeElement ? list.indexOf(document.activeElement as HTMLElement) : -1;
      const at = from >= 0 ? from : list.findIndex((element) => element.dataset.obj === (cursor && refKey(cursor)));
      const next = list[at < 0 ? (by === 1 ? 0 : list.length - 1) : at + by];
      next?.focus({ preventScroll: true });
      next?.closest("li")?.scrollIntoView({ block: "nearest" });
      // With the details open they follow, so a list can be read through with one key.
      const ref = parseRef(next?.dataset.obj);
      if (ref && canShow(ref.type) && parseRef(getLocation().query.get("show")))
        setQuery({ show: refKey(ref), via: next?.dataset.via ?? null });
    };
    const base = { group: "View", repeat: true, hidden: true } as const;
    return [
      { ...base, id: "list.next", title: "Next entry", shortcut: "j", run: () => step(1) },
      { ...base, id: "list.previous", title: "Previous entry", shortcut: "k", run: () => step(-1) },
      { ...base, id: "list.down", title: "Next entry", shortcut: "down", run: () => step(1) },
      { ...base, id: "list.up", title: "Previous entry", shortcut: "up", run: () => step(-1) },
      {
        id: "list.openO",
        title: "Open as a page",
        group: "View",
        shortcut: "o",
        hidden: true,
        when: ({ targets }) => targets.length === 1,
        run: ({ targets }) => targets[0] && navigate(hrefFor(targets[0])),
      },
      {
        id: "home.close",
        title: "Hide details",
        group: "View",
        shortcut: "esc",
        hidden: true,
        when: () => !useOverlays.getState().peek && getLocation().query.has("show"),
        run: () => close(content.current),
      },
      {
        id: "home.customize",
        title: "Customize Command Center",
        group: "View",
        icon: SlidersHorizontal,
        keywords: "sections order hide show dashboard layout",
        run: () => setCustomizing(true),
      },
      {
        id: "home.hideSetup",
        title: "Hide the setup list",
        group: "View",
        icon: ListChecks,
        when: () => mayHideSetup() && !isSetupHidden(),
        run: () => hideSetup(content.current),
      },
      {
        id: "home.showSetup",
        title: "Show the setup list",
        group: "View",
        icon: ListChecks,
        keywords: "start steps runner agent",
        when: () => mayHideSetup() && isSetupHidden(),
        run: () => setSetupHidden(false),
      },
    ];
  }, []);
  useCommands(commands);

  // Commands such as "assign" act on the entry that has the focus.
  useEffect(() => {
    const element = content.current;
    const onFocus = (event: FocusEvent) => {
      const ref = parseRef((event.target as HTMLElement).dataset.obj);
      if (ref) useTargets.setState({ cursor: ref });
    };
    element?.addEventListener("focusin", onFocus);
    return () => {
      element?.removeEventListener("focusin", onFocus);
      useTargets.setState({ cursor: null });
    };
  }, []);
  const select = (ref: ObjectRef, from: string | null = null) => {
    if (!canShow(ref.type)) return navigate(hrefFor(ref));
    closePeek();
    const again = key === refKey(ref) && via === from;
    setQuery(again ? { show: null, via: null } : { show: refKey(ref), via: from });
  };
  // The panel takes room from the page, so the chosen row may have moved out of view.
  useEffect(() => {
    if (key) rowOf(content.current, key, via)?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, [key, via]);

  return (
    <Page
      title="Command Center"
      madeOf={["issues", "feedback", "executions", "pullRequests"]}
      target={selected}
      scroll={false}
      headerActions={started && <Customize order={order} open={customizing} onOpenChange={setCustomizing} />}
    >
      <Selection value={{ selected: key, via, select }}>
        <AnalyticsSurface
          className="min-h-0 flex-1"
          scrollRef={scrollRef}
          details={selected && <Details target={selected} via={via} onClose={() => close(content.current)} />}
        >
          <div ref={content} tabIndex={-1} className="flex flex-col gap-3 outline-none">
            {(!started || (settingUp && !setupHidden)) && (
              <Start started={started} onHide={() => hideSetup(content.current)} />
            )}
            {!started ? null : order.length === 0 ? (
              <div className="flex flex-col items-start gap-3 py-6">
                <p className="text-sm text-muted">Every section is hidden.</p>
                <Button variant="secondary" size="sm" onClick={() => setCustomizing(true)}>
                  Choose sections
                </Button>
              </div>
            ) : (
              <Sections order={order} />
            )}
          </div>
          {started && <Announcer />}
        </AnalyticsSurface>
      </Selection>
    </Page>
  );
}

const hasStarted = () => store.all("issues").length + store.all("feedback").length + store.all("executions").length > 0;
const agentsMissing = () => lacksAgents({ runners: store.all("runners"), agents: store.all("agents") });
const mayHideSetup = () => hasStarted() && agentsMissing() && iCan("agents.manage");

function hideSetup(content: HTMLElement | null): void {
  setSetupHidden(true);
  // The button that had the focus is gone. Without this the keyboard would start over at the top of the page.
  content?.focus({ preventScroll: true });
}

/** The same issue can be in several lists and behind several notifications. */
const rowOf = (content: HTMLElement | null, key: string, via: string | null) =>
  content?.querySelector<HTMLElement>(
    via ? `[data-via="${CSS.escape(via)}"]` : `[data-obj="${CSS.escape(key)}"]:not([data-via])`,
  );

/** Closes the details and returns to the row they belong to, so the keyboard continues where it was. */
function close(content: HTMLElement | null): void {
  const { query } = getLocation();
  const [show, via] = [query.get("show"), query.get("via")];
  setQuery({ show: null, via: null });
  if (show && !content?.contains(document.activeElement)) rowOf(content, show, via)?.focus({ preventScroll: true });
}

/**
 * Two columns of independent height, or one on a narrow page. There the two wrappers disappear and the chosen order
 * decides, in what is seen as well as in what Tab visits, where the browser supports it.
 */
function Sections({ order }: { order: readonly SectionId[] }) {
  const view = (id: SectionId) => {
    const View = SECTION_VIEW[id];
    return (
      <div key={id} style={{ order: order.indexOf(id) }} className="min-w-0">
        <View />
      </div>
    );
  };
  return bandsOf(order).map((band) => {
    if (band.kind === "wide") return view(band.id);
    const both = band.main.length > 0 && band.side.length > 0;
    return (
      <div
        key={`columns-${band.main[0] ?? band.side[0]}`}
        className={
          both
            ? "grid grid-cols-1 items-start gap-3 [reading-flow:grid-order] @[640px]/page:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
            : "grid grid-cols-1 items-start gap-3 @[640px]/page:grid-cols-2"
        }
      >
        {both ? (
          <>
            <div className="contents flex-col gap-3 @[640px]/page:flex">{band.main.map(view)}</div>
            <div className="contents flex-col gap-3 @[640px]/page:flex">{band.side.map(view)}</div>
          </>
        ) : (
          [...band.main, ...band.side].map(view)
        )}
      </div>
    );
  });
}

/** The page changes by itself while agents work. This says so to people who cannot see it. */
function Announcer() {
  const waiting = useReviewQueue().length;
  const working = useActiveRuns().filter((run) => isWorkingExecution(run.state)).length;
  const failed = useFailures().length;
  const pressing = usePressing().length;
  return (
    <p aria-live="polite" className="sr-only">
      {`${plural(waiting, "change")} waiting for review. ${plural(working, "agent")} at work. ${plural(failed, "failed run")}. ${plural(pressing, "urgent or critical issue")}.`}
    </p>
  );
}
