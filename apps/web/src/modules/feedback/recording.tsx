import type { Diagnostic, Feedback, ObjectRef, Recording } from "@helix/contracts";
import { Gauge, Link2, Maximize, MessageSquare, Play, SkipBack, SkipForward, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Command, useCommandBar, useCommands } from "@/commands/registry.ts";
import { clock, Diagnostics, EnvironmentFacts } from "@/components/evidence.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Button, EmptyState, IconButton, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { agoLong, bytes, dateTime, shortDate } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, useLocation } from "@/nav/router.ts";
import { Part } from "./feedback-parts.tsx";
import { Controls, changeSpeed } from "./replay/controls.tsx";
import { Moments, momentSubject, useMoments } from "./replay/moments.tsx";
import { createPlayer, type Player } from "./replay/player.ts";
import { Stage } from "./replay/stage.tsx";
import {
  density,
  gapsOf,
  isProblem,
  type Mark,
  marksOf,
  momentHash,
  momentIn,
  neighbourMark,
  pathOf,
  shapeOf,
} from "./replay/timeline.ts";
import { Track } from "./replay/track.tsx";
import { useAtTime, usePlayer } from "./replay/use-player.ts";

export function RecordingPage({ params }: { params: Record<string, string> }) {
  const id = params.id ?? "";
  const { data, error, isPending, refetch } = useApi("recordings.get", { params: { id } }, { enabled: id !== "" });
  if (data) return <Replay key={id} detail={data} />;
  const gone = error instanceof ApiError && error.status === 404;
  return (
    <Page title="Session replay" scroll={false}>
      {gone || id === "" ? (
        <EmptyState
          title="This recording is gone"
          action={
            <Button asChild>
              <Link href="/feedback">Show feedback</Link>
            </Button>
          }
        >
          Recordings are deleted after some time, and people can delete them earlier. The report it came with keeps its
          text, errors and requests.
        </EmptyState>
      ) : isPending ? (
        <PageSkeleton />
      ) : (
        <LoadError what="this recording" error={error} retry={() => void refetch()} />
      )}
    </Page>
  );
}

const FRAME = "@container/replay min-h-0 flex-1";
/** Side by side where there is room. On a phone the page scrolls and the player stays in view. */
const COLUMNS = "hx-scroll flex h-full flex-col overflow-y-auto @4xl/replay:flex-row @4xl/replay:overflow-hidden";
const SIDE =
  "flex flex-col gap-6 px-4 pt-4 pb-12 @4xl/replay:hx-scroll @4xl/replay:w-[372px] @4xl/replay:shrink-0 @4xl/replay:overflow-y-auto @4xl/replay:border-l @4xl/replay:border-line";

function PageSkeleton() {
  return (
    <div className={FRAME} role="status" aria-label="Loading the recording">
      <div className={COLUMNS}>
        <div className="flex h-[56dvh] shrink-0 flex-col gap-3 bg-canvas p-4 @4xl/replay:h-auto @4xl/replay:flex-1">
          <div className="hx-skeleton min-h-0 flex-1" />
          <div className="hx-skeleton h-12" />
        </div>
        <div className={SIDE}>
          <Skeleton lines={3} />
          <Skeleton lines={6} />
        </div>
      </div>
    </div>
  );
}

interface Detail {
  recording: Recording;
  diagnostics: Diagnostic[];
  chunks: { seq: number; url: string }[];
  feedbackIds: string[];
}

function Replay({ detail }: { detail: Detail }) {
  // Trying again after a failure starts over with a new player.
  const [attempt, setAttempt] = useState(0);
  return <Playback key={attempt} detail={detail} onRetry={() => setAttempt(attempt + 1)} />;
}

const BARS = 140;

function Playback({ detail, onRetry }: { detail: Detail; onRetry: () => void }) {
  const { recording, diagnostics, chunks, feedbackIds } = detail;
  const [player] = useState(() =>
    createPlayer(
      {
        durationMs: recording.durationMs,
        sizeBytes: recording.sizeBytes,
        urls: [...chunks].sort((a, b) => a.seq - b.seq).map((chunk) => chunk.url),
      },
      momentIn(window.location.hash) ?? 0,
    ),
  );
  const { events, duration: length } = usePlayer(player);
  const reports = useDerived(["feedback"], () => feedbackIds.flatMap((id) => store.get("feedback", id) ?? []), [
    feedbackIds,
  ]);
  const subject = momentSubject(reports);
  const comments = useMoments(recording.id, reports);
  const items = useMemo(() => withinReplay(diagnostics), [diagnostics]);

  const shape = useMemo(() => shapeOf(events), [events]);
  const bars = useMemo(() => density(shape, length, BARS), [shape, length]);
  const found = useMemo(() => marksOf(items, events, length), [items, events, length]);
  const gaps = useMemo(
    () => (shape.actions.length + shape.changes.length > 0 ? gapsOf(shape.actions, found, length) : []),
    [shape, found, length],
  );
  useEffect(() => player.setGaps(gaps), [player, gaps]);
  const marks = [...found, ...comments.marks].sort((a, b) => a.at - b.at);

  useMomentInAddress(player);
  const frame = useRef<HTMLDivElement>(null);
  const full = useFullScreen(frame);
  const [composeAt, setComposeAt] = useState<number | null>(null);
  const canComment = useCan("issues.write") && subject !== null;
  const canDelete = useCan("projects.manage");
  const compose = (open: boolean) => {
    if (!open) return setComposeAt(null);
    player.pause();
    if (full.on) full.toggle?.();
    setComposeAt(player.time());
  };
  useReplayCommands({
    player,
    marks,
    recording,
    toggleFullScreen: full.toggle,
    comment: canComment ? () => compose(true) : null,
    remove: canDelete ? () => askToDelete(recording, reports[0]) : null,
  });

  const page = pathOf(recording.url ?? recording.environmentInfo?.url ?? "");
  const viewport = /^(\d+)x(\d+)$/.exec(recording.environmentInfo?.viewport ?? "");
  const expected = { width: Number(viewport?.[1] ?? 1280), height: Number(viewport?.[2] ?? 800) };
  const target: ObjectRef = { type: "recording", id: recording.id };
  return (
    <Page
      target={target}
      scroll={false}
      title="Session replay"
      documentTitle={`Session replay ${page}`.trim()}
      status={page && <TitleNote>{page}</TitleNote>}
      headerActions={
        <>
          <IconButton
            label="Copy link here"
            shortcut="mod+shift+l"
            onClick={() => copyMoment(recording.id, player.time())}
          >
            <Link2 />
          </IconButton>
          {canDelete && (
            <IconButton label="Delete recording" onClick={() => askToDelete(recording, reports[0])}>
              <Trash2 />
            </IconButton>
          )}
        </>
      }
    >
      <div className={FRAME}>
        <div className={COLUMNS}>
          <section
            ref={frame}
            aria-label="Player"
            className="@container/player sticky top-0 z-10 flex h-[56dvh] min-w-0 shrink-0 flex-col gap-2.5 bg-canvas p-3 pb-2 max-@4xl/replay:border-b max-@4xl/replay:border-line @4xl/replay:static @4xl/replay:h-auto @4xl/replay:shrink @4xl/replay:flex-1 @4xl/replay:p-4 @4xl/replay:pb-3"
          >
            <Stage player={player} expected={expected} fullScreen={full.on} onRetry={onRetry} />
            <Track player={player} marks={marks} bars={bars} gaps={gaps} />
            <Controls player={player} marks={marks} gaps={gaps} fullScreen={full.on} onFullScreen={full.toggle} />
          </section>
          <aside aria-label="About this recording" className={SIDE}>
            <Origin recording={recording} reports={reports} />
            {items.length > 0 && <Happened player={player} items={items} />}
            {subject ? (
              <Moments
                recordingId={recording.id}
                subject={subject}
                list={comments}
                composeAt={composeAt}
                onCompose={compose}
              />
            ) : null}
            <About player={player} recording={recording} />
          </aside>
        </div>
      </div>
    </Page>
  );
}

/** The browser remembers a little more than the recording shows. Without a position in it, the time of day says when. */
const withinReplay = (items: readonly Diagnostic[]): Diagnostic[] =>
  items.map((item) => (item.offsetMs !== null && item.offsetMs < 0 ? { ...item, offsetMs: null } : item));

/* ── Beside the player ── */

function Origin({ recording, reports }: { recording: Recording; reports: readonly Feedback[] }) {
  const issueIds = [...new Set(reports.flatMap((report) => report.issueId ?? []))];
  const rows: [string, ReactNode][] = [
    ...reports.map((report): [string, ReactNode] => [
      "Report",
      <ObjectLink key={report.id} target={{ type: "feedback", id: report.id }} />,
    ]),
    ...issueIds.map((id): [string, ReactNode] => ["Issue", <ObjectLink key={id} target={{ type: "issue", id }} />]),
  ];
  if (recording.customerId)
    rows.push(["Customer", <ObjectLink key="customer" target={{ type: "customer", id: recording.customerId }} />]);
  rows.push([
    "Recorded",
    <span key="when" title={dateTime(recording.startedAt)}>
      {agoLong(recording.startedAt)}, {clock(recording.durationMs)} long
    </span>,
  ]);
  return (
    <dl className="flex flex-col gap-1.5 text-sm">
      {rows.map(([label, value], i) => (
        <div key={i} className="flex min-h-5 min-w-0 items-center gap-2">
          <dt className="w-[68px] shrink-0 text-xs text-subtle">{label}</dt>
          <dd className="flex min-w-0 flex-1">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the browser reported, moving along with the replay until someone scrolls it. */
function Happened({ player, items }: { player: Player; items: readonly Diagnostic[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const current = useAtTime(player, (time) =>
    items.reduce(
      (last, { offsetMs }) => (offsetMs !== null && offsetMs <= time && offsetMs > last ? offsetMs : last),
      -1,
    ),
  );
  const showCurrent = () => {
    const list = box.current?.querySelector("ol");
    const past = list?.querySelectorAll<HTMLElement>(":scope > li.bg-hover");
    const latest = past?.[past.length - 1];
    if (!list) return;
    const top = latest ? latest.offsetTop - list.offsetTop : 0;
    if (top < list.scrollTop || top + (latest?.offsetHeight ?? 0) > list.scrollTop + list.clientHeight)
      list.scrollTop = latest ? top - list.clientHeight / 2 : 0;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `current` is what makes the list move
  useEffect(() => {
    if (follow) showCurrent();
  }, [follow, current]);
  return (
    <Part
      title="What happened"
      action={
        !follow && (
          <Button size="sm" variant="ghost" onClick={() => setFollow(true)}>
            Follow the replay
          </Button>
        )
      }
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a larger target for the time in each line, which is a button */}
      <div
        ref={box}
        onWheel={() => setFollow(false)}
        onTouchMove={() => setFollow(false)}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          // Another tab was opened: start at the same moment there.
          if (target.closest("[role=radio]")) return void requestAnimationFrame(showCurrent);
          if (target.closest("button, a, summary, pre") || window.getSelection()?.toString()) return;
          target.closest("li")?.querySelector("button")?.click();
        }}
      >
        <Diagnostics
          items={items}
          current={current}
          onSeek={(at) => {
            setFollow(true);
            player.seek(at);
          }}
          className="[&_li]:cursor-pointer [&>ol]:max-h-[38dvh]"
        />
      </div>
    </Part>
  );
}

function About({ player, recording }: { player: Player; recording: Recording }) {
  const { hidden, complete } = usePlayer(player);
  const application = useRow("applications", recording.applicationId);
  const left = [
    hidden.masked && "Masked text and fields show as dots. They were replaced in the visitor's browser and never sent.",
    hidden.blocked && "Empty boxes are parts of the page that the application leaves out of recordings.",
    hidden.pictures && "Pictures are not recorded. Grey areas stand in for them.",
  ].filter((line) => typeof line === "string");
  return (
    <Part title="About this recording">
      {recording.environmentInfo && <EnvironmentFacts info={recording.environmentInfo} />}
      <div className="mt-3 flex flex-col gap-1.5 text-xs text-muted">
        {left.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {complete && !hidden.masked && <p>No masked text was found in this recording.</p>}
        {application && (
          <p>
            What is masked and left out is set for <ObjectLink target={{ type: "application", id: application.id }} />.
          </p>
        )}
        <p>
          HELIX deletes this recording{" "}
          {recording.expiresAt ? `on ${shortDate(recording.expiresAt)}` : "never by itself"}. It takes up{" "}
          {bytes(recording.sizeBytes)}.
        </p>
      </div>
    </Part>
  );
}

/* ── Actions ── */

function copyMoment(id: string, time: number): void {
  const moment = time >= 100 ? momentHash(time) : "";
  navigator.clipboard.writeText(`${window.location.origin}/recordings/${id}${moment}`).then(
    () => toast({ message: moment ? `Link to ${clock(time)} copied` : "Link copied" }),
    () =>
      toast({
        tone: "error",
        message: "Could not copy the link",
        detail: "The browser did not allow access to the clipboard. The address bar has the same link.",
      }),
  );
}

function askToDelete(recording: Recording, report: Feedback | undefined): void {
  confirmAction({
    title: "Delete this recording?",
    description:
      "The replay is deleted for everyone and cannot be brought back. The report keeps its text, errors and requests.",
    confirmLabel: "Delete recording",
    tone: "danger",
    onConfirm: () =>
      void mutate(
        "recordings.delete",
        { params: { id: recording.id } },
        {
          failure: "delete the recording",
          onSuccess: () => {
            toast({ message: "Recording deleted" });
            // Only if the person is still here. The answer may take a moment.
            if (window.location.pathname === `/recordings/${recording.id}`)
              navigate(report ? `/feedback/${report.id}` : "/feedback", { replace: true });
          },
        },
      ).catch(() => {}),
  });
}

/** Keeps "#t=" in step with the player: a link opens at its moment, and the address names the moment at rest. */
function useMomentInAddress(player: Player): void {
  const location = useLocation();
  const known = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the location object changes with the address
  useEffect(() => {
    const { hash } = window.location;
    if (hash === known.current) return;
    // The first one was given to the player when it was made.
    if (known.current !== null) {
      const at = momentIn(hash);
      if (at !== null) player.seek(at);
    }
    known.current = hash;
  }, [location, player]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const path = window.location.pathname;
    const settle = () => {
      clearTimeout(timer);
      if (player.state().playing || player.state().phase !== "ready") return;
      timer = setTimeout(() => {
        const hash = player.time() < 100 ? "" : momentHash(player.time());
        // A link to a moment that was just followed counts more than where the player was.
        if (window.location.pathname !== path || window.location.hash !== known.current) return;
        if (hash === known.current) return;
        known.current = hash;
        navigate(path + window.location.search + hash, { replace: true });
      }, 250);
    };
    // While it plays the address keeps the moment it started from. A link to that moment changes no address, and has to
    // go there all the same.
    const follow = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link || link.origin !== window.location.origin || link.pathname !== path) return;
      const at = momentIn(link.hash);
      if (at !== null) player.seek(at);
    };
    document.addEventListener("click", follow);
    const stops = [player.subscribe(settle), player.subscribeTime(settle)];
    return () => {
      document.removeEventListener("click", follow);
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [player]);
}

function useFullScreen(element: React.RefObject<HTMLElement | null>): { on: boolean; toggle: (() => void) | null } {
  const [on, setOn] = useState(false);
  const [possible, setPossible] = useState(false);
  const barOpen = useCommandBar((state) => state.open);
  useEffect(() => {
    setPossible(document.fullscreenEnabled === true);
    const changed = () => setOn(document.fullscreenElement !== null && document.fullscreenElement === element.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [element]);
  // Only the player is on screen then. Whatever opens next to it could not be seen.
  useEffect(() => {
    if (barOpen && document.fullscreenElement) void document.exitFullscreen();
  }, [barOpen]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else
      element.current?.requestFullscreen().catch(() =>
        toast({
          tone: "error",
          message: "The browser did not allow full screen",
          detail: "Click the button to try again.",
        }),
      );
  };
  return { on, toggle: possible ? toggle : null };
}

function useReplayCommands({
  player,
  marks,
  recording,
  toggleFullScreen,
  comment,
  remove,
}: {
  player: Player;
  marks: readonly Mark[];
  recording: Recording;
  toggleFullScreen: (() => void) | null;
  comment: (() => void) | null;
  remove: (() => void) | null;
}): void {
  const latest = useRef({ marks, toggleFullScreen, comment, remove });
  useEffect(() => {
    latest.current = { marks, toggleFullScreen, comment, remove };
  });
  const { id } = recording;
  const has = { full: toggleFullScreen !== null, comment: comment !== null, remove: remove !== null };
  const commands = useMemo((): Command[] => {
    const by = (ms: number) => () => player.seek(player.time() + ms);
    const step = (direction: 1 | -1, only: (mark: Mark) => boolean) => () => {
      const mark = neighbourMark(latest.current.marks.filter(only), player.time(), direction);
      if (mark) player.seek(mark.at);
    };
    const any = () => true;
    // A button reached with Tab keeps its own space bar.
    const free = () => !document.activeElement?.matches("button:focus-visible, a:focus-visible, summary:focus-visible");
    const list: (Command | false)[] = [
      {
        id: "replay.toggle",
        title: "Play or pause",
        icon: Play,
        shortcut: "space",
        when: free,
        run: player.toggle,
        group: "View",
      },
      { id: "replay.toggleK", title: "Play or pause", shortcut: "k", hidden: true, run: player.toggle, group: "View" },
      {
        id: "replay.back",
        title: "Back 5 seconds",
        icon: SkipBack,
        shortcut: "left",
        repeat: true,
        run: by(-5000),
        group: "View",
      },
      {
        id: "replay.forward",
        title: "Forward 5 seconds",
        icon: SkipForward,
        shortcut: "right",
        repeat: true,
        run: by(5000),
        group: "View",
      },
      { id: "replay.backFar", title: "Back 10 seconds", shortcut: "j", repeat: true, run: by(-10_000), group: "View" },
      {
        id: "replay.forwardFar",
        title: "Forward 10 seconds",
        shortcut: "l",
        repeat: true,
        run: by(10_000),
        group: "View",
      },
      {
        id: "replay.previous",
        title: "Previous step",
        shortcut: "comma",
        repeat: true,
        run: step(-1, any),
        group: "View",
      },
      { id: "replay.next", title: "Next step", shortcut: ".", repeat: true, run: step(1, any), group: "View" },
      {
        id: "replay.nextProblem",
        title: "Next problem",
        shortcut: "n",
        run: step(1, isProblem),
        group: "View",
      },
      {
        id: "replay.previousProblem",
        title: "Previous problem",
        shortcut: "shift+n",
        run: step(-1, isProblem),
        group: "View",
      },
      { id: "replay.start", title: "Go to the start", shortcut: "home", run: () => player.seek(0), group: "View" },
      {
        id: "replay.end",
        title: "Go to the end",
        shortcut: "end",
        run: () => player.seek(player.state().duration),
        group: "View",
      },
      {
        id: "replay.faster",
        title: "Play faster",
        icon: Gauge,
        shortcut: ">",
        run: () => changeSpeed(player, 1),
        group: "View",
      },
      {
        id: "replay.slower",
        title: "Play slower",
        icon: Gauge,
        shortcut: "<",
        run: () => changeSpeed(player, -1),
        group: "View",
      },
      {
        id: "replay.skipWaits",
        title: "Skip waits",
        run: () => player.setSkipIdle(!player.state().skipIdle),
        group: "View",
      },
      has.full && {
        id: "replay.fullScreen",
        title: "Full screen",
        icon: Maximize,
        shortcut: "f",
        run: () => latest.current.toggleFullScreen?.(),
        group: "View",
      },
      {
        id: "replay.copyLink",
        title: "Copy link here",
        icon: Link2,
        shortcut: "mod+shift+l",
        run: () => copyMoment(id, player.time()),
        group: "View",
      },
      has.comment && {
        id: "replay.comment",
        title: "Comment here",
        icon: MessageSquare,
        shortcut: "m",
        run: () => latest.current.comment?.(),
        group: "View",
      },
      has.remove && {
        id: "replay.delete",
        title: "Delete recording",
        icon: Trash2,
        danger: true,
        run: () => latest.current.remove?.(),
        group: "View",
      },
    ];
    return list.filter((command) => command !== false);
  }, [player, id, has.full, has.comment, has.remove]);
  useCommands(commands);
}
