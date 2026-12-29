import type { ChangedFile } from "@helix/contracts";
import { ArrowDown, ArrowUp, Files } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CommentSubject } from "@/actions/comments.ts";
import { type Command, useCommands } from "@/commands/registry.ts";
import { useCan } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { useApi } from "@/data/queries.ts";
import { plural } from "@/lib/format.ts";
import { setQuery, usePath, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { FileList } from "./diff/file-list.tsx";
import { Counts } from "./diff/file-marks.tsx";
import { Lines, type LinesHandle } from "./diff/lines.tsx";
import { closedBecause, modelOf } from "./diff/rows.ts";
import { changeDiffSettings, setViewed, useDiffSettings } from "./diff/settings.ts";
import { ThreadView } from "./diff/thread.tsx";
import { isResolved, placeComments } from "./diff/threads.ts";
import { sortFiles } from "./diff/tree.ts";
import { Button, EmptyState, IconButton, LoadError } from "./ui/basics.tsx";

/** From these widths on there is room for the list beside the differences, and for two versions beside each other. */
const WIDE = 820;
const ROOM_FOR_TWO = 700;

/**
 * Changed files with their differences: a file list, unified or side-by-side lines, and comments on lines.
 * `subject` is what line comments belong to; without one the lines cannot be commented on.
 *
 * It fills the rest of a flex column and scrolls inside it, so the list of files and the lines move on their own.
 */
export function ChangedFiles({ files, subject }: { files: readonly ChangedFile[]; subject: CommentSubject | null }) {
  if (files.length === 0)
    return (
      <EmptyState title="No files were changed">
        Changed files appear here with their differences, once there are any.
      </EmptyState>
    );
  return <Differences key={subject?.id} files={files} subject={subject} />;
}

function useHeadSha(subject: CommentSubject | null): string | null {
  const execution = useRow("executions", subject?.type === "execution" ? subject.id : null);
  const pullRequest = useRow("pullRequests", subject?.type === "pull_request" ? subject.id : null);
  return execution?.headSha ?? pullRequest?.headSha ?? null;
}

const NO_PATHS: readonly string[] = [];

function Differences({ files, subject }: { files: readonly ChangedFile[]; subject: CommentSubject | null }) {
  const models = useMemo(() => sortFiles(files).map(modelOf), [files]);
  const headSha = useHeadSha(subject);
  const canWrite = useCan("issues.write");
  const canComment = canWrite && subject !== null && headSha !== null;
  // Beside another page the address belongs to that page, and so do its keys.
  const inAddress = usePath().includes(subject?.id ?? "\n");

  /* ── Size ── */

  const root = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<{ scroller: HTMLElement; width: number; inner: number; char: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const [element, area, letters] = [root.current, scroller.current, probe.current];
    if (!element || !area || !letters) return;
    const update = () =>
      setPlace({
        scroller: area,
        width: element.clientWidth,
        // Without the scrollbar.
        inner: area.clientWidth,
        char: letters.getBoundingClientRect().width / 100,
      });
    update();
    const observer = new ResizeObserver(update);
    // The letters change size when the code font arrives.
    for (const each of [element, area, letters]) observer.observe(each);
    return () => observer.disconnect();
  }, []);
  const remember = useScrollMemory(`diff:${subject?.id}`);
  const settings = useDiffSettings();
  const isWide = (place?.width ?? 0) >= WIDE;
  const [listOpen, setListOpen] = useState(false);
  const showList = isWide ? settings.showFiles : listOpen;
  const width = place?.inner ?? 0;
  const roomForTwo = width >= ROOM_FOR_TWO;
  const layout = roomForTwo ? settings.layout : "unified";

  /* ── What was viewed, and what is closed ── */

  const commit = headSha ?? `${subject?.id ?? "files"}:${files.map((file) => file.path).join("|")}`;
  const viewedPaths = useDiffSettings((state) => state.viewed[commit]) ?? NO_PATHS;
  const viewed = useMemo(() => new Set(viewedPaths), [viewedPaths]);
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const closed = useMemo(
    () =>
      new Set(
        models.flatMap((model) => {
          const { path } = model.file;
          const isOpen = opened.get(path) ?? (!viewed.has(path) && closedBecause(model) === null);
          return isOpen ? [] : [path];
        }),
      ),
    [models, viewed, opened],
  );
  const setOpen = useCallback(
    (path: string, open: boolean | null) =>
      setOpened((before) => {
        const next = new Map(before);
        if (open === null) next.delete(path);
        else next.set(path, open);
        return next;
      }),
    [],
  );
  const viewedCount = models.filter((model) => viewed.has(model.file.path)).length;

  /* ── Comments ── */

  const comments = useApi(
    "comments.list",
    { query: { subjectType: subject?.type ?? "execution", subjectId: subject?.id ?? "" } },
    { enabled: subject !== null },
  );
  const placed = useMemo(() => placeComments(comments.data ?? [], models, headSha), [comments.data, models, headSha]);
  const threadsIn = useMemo(() => {
    const open = new Map<string, number>();
    for (const [path, lines] of placed.onLine)
      open.set(path, [...lines.values()].flat().filter((thread) => !isResolved(thread)).length);
    for (const [path, threads] of placed.lost)
      open.set(path, (open.get(path) ?? 0) + threads.filter((thread) => !isResolved(thread)).length);
    return open;
  }, [placed]);
  const openThreads =
    [...threadsIn.values()].reduce((sum, count) => sum + count, 0) +
    placed.gone.filter((thread) => !isResolved(thread)).length;

  /* ── Moving around ── */

  const lines = useRef<LinesHandle>(null);
  const filter = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const isReady = place !== null && place.inner > 0;
  const requested = useQueryParam("file");
  const target = inAddress ? requested : null;
  // Where the reader went by themselves. The address follows, and must not pull them back.
  const reached = useRef<string | null>(null);
  useEffect(() => {
    if (!isReady || !target || reached.current === target) return;
    // Coming back in the history: the reader is already where they were.
    const isReturning = reached.current === null && (scroller.current?.scrollTop ?? 0) > 0;
    reached.current = target;
    if (isReturning) return;
    setOpen(target, true);
    // The file may just have been opened, which moves everything below it.
    requestAnimationFrame(() => lines.current?.toFile(target));
  }, [target, isReady, setOpen]);
  const linked = useRef(false);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!isReady || linked.current || !comments.data || !id.startsWith("cmt_")) return;
    const comment = comments.data.find((each) => each.id === id);
    if (!comment?.anchor) return;
    linked.current = true;
    setOpen(comment.anchor.path, true);
    requestAnimationFrame(() => lines.current?.toComment(id));
  }, [isReady, comments.data, setOpen]);

  const pick = (path: string) => {
    setOpen(path, true);
    requestAnimationFrame(() => lines.current?.toFile(path));
    if (!isWide) setListOpen(false);
    if (inAddress) {
      reached.current = path;
      setQuery({ file: path });
    }
  };
  const onClose = useCallback((path: string, isClosed: boolean) => setOpen(path, !isClosed), [setOpen]);
  const onView = useCallback(
    (path: string, isViewed: boolean) => {
      setViewed(commit, path, isViewed);
      setOpen(path, null);
    },
    [commit, setOpen],
  );
  const ownsKeys = useCallback(() => inAddress || Boolean(root.current?.contains(document.activeElement)), [inAddress]);
  const switchLayout = useCallback(
    () => changeDiffSettings({ layout: useDiffSettings.getState().layout === "split" ? "unified" : "split" }),
    [],
  );
  const toggleList = useCallback(() => {
    if (isWide) changeDiffSettings({ showFiles: !useDiffSettings.getState().showFiles });
    else setListOpen((open) => !open);
  }, [isWide]);
  useCommands(
    useMemo(
      (): Command[] => [
        {
          id: "diff.find-file",
          title: "Find a changed file",
          group: "View",
          shortcut: "t",
          when: ownsKeys,
          run: () => {
            if (isWide) changeDiffSettings({ showFiles: true });
            else setListOpen(true);
            requestAnimationFrame(() => filter.current?.focus());
          },
        },
        {
          id: "diff.toggle-files",
          title: "Show or hide the list of files",
          group: "View",
          when: ownsKeys,
          run: toggleList,
        },
      ],
      [ownsKeys, isWide, toggleList],
    ),
  );

  const [additions, deletions] = files.reduce(
    ([a, d], file) => [a + file.additions, d + file.deletions] as [number, number],
    [0, 0] as [number, number],
  );
  const list = (
    <FileList
      subject={subject}
      models={models}
      viewed={viewed}
      current={current}
      threadsIn={threadsIn}
      onPick={pick}
      filterRef={filter}
      className={
        isWide
          ? "w-64 shrink-0 border-r border-line"
          : "absolute inset-x-0 top-0 z-4 max-h-[min(420px,80%)] border-b border-line bg-canvas shadow-layer"
      }
    />
  );
  return (
    <div ref={root} className="@container/diff relative flex min-h-0 min-w-0 flex-1 flex-col">
      <span
        ref={probe}
        aria-hidden="true"
        className="pointer-events-none invisible absolute font-mono text-xs [font-variant-ligatures:none]"
      >
        {"0".repeat(100)}
      </span>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-3 pl-1.5 text-xs">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showList}
          onClick={toggleList}
          data-tip={showList ? "Hide the list of files" : "Show the list of files"}
        >
          <Files className="size-3.5" aria-hidden />
          {plural(files.length, "file")}
        </Button>
        <Counts additions={additions} deletions={deletions} />
        {viewedCount > 0 && (
          <span className="hidden text-muted @lg/diff:inline">
            {viewedCount} of {files.length} viewed
          </span>
        )}
        {openThreads > 0 && (
          <span className="hidden text-muted @2xl/diff:inline">{plural(openThreads, "open discussion")}</span>
        )}
        <span className="ml-auto flex items-center">
          <IconButton
            label="Previous change"
            shortcut="p"
            className="size-7"
            onClick={() => lines.current?.step("change", -1)}
          >
            <ArrowUp className="size-3.5!" />
          </IconButton>
          <IconButton
            label="Next change"
            shortcut="n"
            className="size-7"
            onClick={() => lines.current?.step("change", 1)}
          >
            <ArrowDown className="size-3.5!" />
          </IconButton>
        </span>
        {roomForTwo && <LayoutSwitch layout={layout} />}
      </div>
      {comments.error && <LoadError what="the comments" error={comments.error} retry={() => void comments.refetch()} />}
      <div className="relative flex min-h-0 flex-1">
        {showList && list}
        <section
          ref={scroller}
          aria-label="Differences"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: an area that scrolls has to be reachable by keyboard
          tabIndex={0}
          className="obsidian-dashboard-shell-scroll relative min-w-0 flex-1 overflow-y-auto overscroll-contain -outline-offset-2"
        >
          {placed.gone.length > 0 && subject && (
            <section
              aria-label="Comments on files that are no longer changed"
              className="border-b border-line px-3 py-2"
            >
              <h3 className="text-xs font-medium">Comments on files that are no longer part of this change</h3>
              {placed.gone.map((thread) => (
                <div key={thread.key} className="mt-1.5">
                  <p className="truncate font-mono text-xs text-muted">{thread.anchor.path}</p>
                  <ThreadView thread={thread} subject={subject} note={`Written on ${thread.anchor.sha.slice(0, 7)}`} />
                </div>
              ))}
            </section>
          )}
          {isReady && (
            <Lines
              ref={lines}
              models={models}
              layout={layout}
              width={width}
              char={place.char}
              scroller={place.scroller}
              remember={remember}
              placed={placed}
              viewed={viewed}
              closed={closed}
              onClose={onClose}
              onView={onView}
              subject={subject}
              headSha={headSha}
              canComment={canComment}
              ownsKeys={ownsKeys}
              onCurrent={setCurrent}
              onSwitchLayout={switchLayout}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function LayoutSwitch({ layout }: { layout: "unified" | "split" }) {
  return (
    <fieldset className="flex rounded-md bg-sunken p-0.5 shadow-[inset_0_0_0_1px_var(--hx-line)]">
      <legend className="sr-only">How to show differences</legend>
      {(["unified", "split"] as const).map((each) => (
        <button
          key={each}
          type="button"
          aria-pressed={layout === each}
          data-shortcut="u"
          onClick={() => changeDiffSettings({ layout: each })}
          className="h-6 rounded-[5px] px-2 text-xs text-muted hover:text-ink aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:shadow-control"
        >
          {each === "unified" ? "Unified" : "Side by side"}
        </button>
      ))}
    </fieldset>
  );
}
