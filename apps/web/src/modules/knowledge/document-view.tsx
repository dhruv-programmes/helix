import type { Document, DocumentDetail, ObjectRef } from "@helix/contracts";
import { ArchiveRestore, ChevronLeft, CloudOff, ListTree, Plus, TriangleAlert } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { linkObjects } from "@/actions/issues.ts";
import { issueOptions } from "@/commands/core.tsx";
import { Timeline } from "@/components/activity.tsx";
import type { EditorProps } from "@/components/editor/editor.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Relations, useRelations } from "@/components/relations.tsx";
import { EDITOR, RichTextEditor } from "@/components/rich-text.tsx";
import { Button, LoadError, ProjectMark, Skeleton } from "@/components/ui/basics.tsx";
import { ActorName } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { useApi } from "@/data/queries.ts";
import { useSession } from "@/data/sync.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, dateTime, shortDate } from "@/lib/format.ts";
import { useLoaded } from "@/lib/loadable.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { useScrollMemory } from "@/nav/router.ts";
import { moveOptions } from "./commands.tsx";
import { ConflictPanel } from "./conflict.tsx";
import {
  holdSession,
  nameOf,
  openSession,
  restoreDocument,
  useIsCreating,
  useOpenSession,
  whoChanged,
} from "./documents.ts";
import { type Heading, headingsOf, indentsOf } from "./headings.ts";
import { DocumentIcon, iconOptions } from "./icons.tsx";
import type { DocumentSession, SessionState } from "./session.ts";

/** A document's row, its text, and the session that saves it. Whatever is known already is there on the first frame. */
export function useDocument(id: string) {
  const isCreating = useIsCreating(id);
  const detail = useApi("documents.get", { params: { id } }, { enabled: !isCreating });
  const { data } = detail;
  const row = useRow("documents", id) ?? data;
  useLayoutEffect(() => holdSession(id), [id]);
  useLayoutEffect(() => {
    if (data) openSession(id, data);
  }, [id, data]);
  const open = useOpenSession(id);
  const me = useMyId();
  const session = open?.session;
  const notice = open?.state.notice;
  // Beside the text and not above it, so the line someone is writing stays where it is.
  useEffect(() => {
    if (!notice || !session) return;
    session.dismissNotice();
    toast(
      notice.kind === "merged"
        ? {
            message: `${whoChanged(notice.by, me)} changed this document while you were writing`,
            detail: "Both changes are in the text.",
          }
        : {
            message: "This text was not saved when you left last time",
            detail: "It is back in the document, and is being saved now.",
          },
    );
  }, [notice, session, me]);
  return { row, detail, open, isCreating };
}
type Open = { session: DocumentSession; state: SessionState };

/* ── Whether it is saved ── */

/** Quiet while all is well. The words change only when there is something to know. */
export function SaveState({ id }: { id: string }) {
  const open = useOpenSession(id);
  const isOffline = useSession((session) => session.connection === "offline");
  const phase = open?.state.phase ?? "saved";
  const [touched, setTouched] = useState(false);
  if (phase !== "saved" && !touched) setTouched(true);
  if (!open || !touched) return null;
  const { isKept } = open.state;
  if (phase === "offline" || (isOffline && (phase === "saving" || phase === "waiting")))
    return (
      <span
        role="status"
        data-tip={
          isKept
            ? "Your text is on this device and is sent as soon as HELIX can be reached."
            : "There is no room for your text on this device. Keep this page open until it is saved."
        }
        className={cn("flex shrink-0 items-center gap-1.5 text-xs", isKept ? "text-muted" : "font-medium text-bad")}
      >
        <CloudOff className="size-3.5" aria-hidden />
        {isKept ? "Offline, kept on this device" : "Offline, not saved"}
      </span>
    );
  if (phase === "refused")
    return (
      <span role="status" className="shrink-0 text-xs font-medium text-bad">
        Not saved
      </span>
    );
  if (phase === "conflict")
    return (
      <button
        type="button"
        onClick={() => document.querySelector("[data-conflict]")?.scrollIntoView({ block: "center" })}
        className="shrink-0 text-xs font-medium text-warn underline decoration-transparent underline-offset-3 hover:decoration-current"
      >
        <span role="status">Needs a decision</span>
      </button>
    );
  return <span className="shrink-0 text-xs text-subtle">{phase === "saved" ? "Saved" : "Saving"}</span>;
}

/* ── The page ── */

export function DocumentView({ id }: { id: string }) {
  const { row, detail, open, isCreating } = useDocument(id);
  const scroller = useRef<HTMLDivElement>(null);
  const remember = useScrollMemory(`document:${id}`);
  const setScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scroller.current = element;
      return remember(element);
    },
    [remember],
  );
  const canWrite = useCan("documents.write") && row?.archivedAt === null;
  const body = open?.state.body ?? detail.data?.body ?? "";
  const headings = useMemo(() => headingsOf(body), [body]);
  const text = useRef<HTMLDivElement>(null);
  const isReady = open !== null;
  const { current, go } = useOutline({ scroller, text, headings, id, isReady });
  if (!row) return null;
  return (
    <div
      ref={setScroller}
      className="obsidian-dashboard-shell-scroll @container/document min-h-0 min-w-0 flex-1 overflow-y-auto"
    >
      <article
        data-print=""
        className="mx-auto grid w-full max-w-[1040px] grid-cols-1 content-start @4xl/document:grid-cols-[minmax(0,1fr)_232px]"
      >
        <div className="mx-auto w-full max-w-[760px] min-w-0 px-5 pt-5 @2xl/document:px-10 @4xl/document:col-start-1">
          <Link
            href="/knowledge"
            data-screen-only=""
            className="-ml-1 mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-ink pointer-coarse:mb-0 pointer-coarse:min-h-10 @2xl/knowledge:hidden"
          >
            <ChevronLeft className="size-3.5" aria-hidden /> All documents
          </Link>
          <TopLine row={row} canWrite={canWrite}>
            {headings.length > 1 && (
              <Picker
                label="Contents"
                align="end"
                placeholder="Find a heading"
                width={280}
                className="ml-auto shrink-0 text-xs text-muted hover:text-ink @4xl/document:hidden"
                options={() =>
                  headings.map((heading, i) => ({
                    id: heading.slug,
                    title: heading.text || "Untitled heading",
                    selected: i === current,
                    run: () => go(i),
                  }))
                }
              >
                <ListTree className="size-3.5" /> Contents
              </Picker>
            )}
          </TopLine>
          <DocumentText row={row} open={open} detail={detail} canWrite={canWrite} text={text} />
        </div>
        <aside
          aria-label="About this document"
          data-screen-only=""
          className="mx-auto w-full max-w-[760px] px-5 pt-10 @2xl/document:px-10 @4xl/document:sticky @4xl/document:top-0 @4xl/document:col-start-2 @4xl/document:row-span-2 @4xl/document:row-start-1 @4xl/document:max-h-[calc(100dvh-90px)] @4xl/document:self-start @4xl/document:overflow-y-auto @4xl/document:px-4 @4xl/document:pt-6 @4xl/document:pb-10"
        >
          <Outline headings={headings} current={current} go={go} />
          <Connections id={id} />
          <Facts row={row} canWrite={canWrite} />
        </aside>
        <div
          data-screen-only=""
          className="mx-auto w-full max-w-[760px] min-w-0 px-5 pt-10 pb-24 @2xl/document:px-10 @4xl/document:col-start-1"
        >
          {!isCreating && <Timeline subject={{ type: "document", id }} />}
        </div>
      </article>
    </div>
  );
}

function TopLine({ row, canWrite, children }: { row: Document; canWrite: boolean; children?: ReactNode }) {
  return (
    <div className="mb-1.5 flex min-h-7 items-center gap-2 text-xs text-subtle">
      {canWrite ? (
        <Picker
          label="Change icon"
          placeholder="Find an icon"
          options={() => iconOptions(row)}
          className="-ml-1.5 size-7 shrink-0 justify-center pointer-coarse:min-w-10"
        >
          <DocumentIcon icon={row.icon} className="size-4" />
        </Picker>
      ) : (
        <DocumentIcon icon={row.icon} className="size-4" />
      )}
      <span className="truncate">
        <LastEdit row={row} />
      </span>
      {children}
    </div>
  );
}

/** "Edited 4 minutes ago by Tomás Herrera" */
export function LastEdit({ row }: { row: Document }) {
  const now = useNow();
  return (
    <>
      Edited{" "}
      <time dateTime={row.updatedAt} data-tip={dateTime(row.updatedAt)}>
        {agoLong(row.updatedAt, now)}
      </time>{" "}
      by <ActorName actor={row.updatedBy} className="font-normal" />
    </>
  );
}

/* ── Title and text ── */

function DocumentText({
  row,
  open,
  detail,
  canWrite,
  text,
}: {
  row: Document | DocumentDetail;
  open: Open | null;
  detail: { error: Error | null; refetch: () => unknown };
  canWrite: boolean;
  text: RefObject<HTMLDivElement | null>;
}) {
  const { id } = row;
  const title = open?.state.title ?? row.title;
  return (
    <>
      {canWrite && open ? (
        <TitleField
          key={id}
          title={title}
          autoFocus={title === "" && open.state.body === ""}
          onChange={(next) => open.session.edit({ title: next })}
          onLeave={() => focusText(text.current)}
        />
      ) : (
        <h2 className={cn(TITLE, !title.trim() && "text-subtle")}>{nameOf(title)}</h2>
      )}
      <Notices id={id} row={row} open={open} />
      <div ref={text} className="mt-4">
        {open ? (
          canWrite ? (
            <Writer key={id} id={id} open={open} className="min-h-[38vh] pb-6 text-base" />
          ) : open.state.body.trim() ? (
            <Markdown source={open.state.body} className="text-base" />
          ) : (
            <p className="text-subtle">This document is empty.</p>
          )
        ) : detail.error ? (
          <LoadError what="the text" error={detail.error} retry={() => void detail.refetch()} />
        ) : (
          <Skeleton lines={7} className="pt-1" />
        )}
      </div>
    </>
  );
}
const TITLE = "text-2xl leading-tight font-semibold tracking-[-0.015em] text-balance";

function TitleField({
  title,
  autoFocus,
  onChange,
  onLeave,
}: {
  title: string;
  autoFocus: boolean;
  onChange: (title: string) => void;
  onLeave: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the document opens
  useEffect(() => {
    if (autoFocus) field.current?.focus();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: fits the height to the text
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || CSS.supports("field-sizing", "content")) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [title]);
  return (
    <textarea
      ref={field}
      rows={1}
      aria-label="Title"
      placeholder="Untitled"
      maxLength={300}
      value={title}
      onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, " "))}
      onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.nativeEvent.isComposing) return;
        const { selectionStart, value } = event.currentTarget;
        if (event.key === "Enter" || (event.key === "ArrowDown" && selectionStart === value.length)) {
          event.preventDefault();
          onLeave();
        } else if (event.key === "Escape") event.currentTarget.blur();
      }}
      className={cn(TITLE, "block w-full resize-none overflow-hidden bg-transparent outline-none field-sizing-content")}
    />
  );
}
function focusText(container: HTMLElement | null): void {
  const text = container?.querySelector<HTMLElement>(".ProseMirror, textarea");
  if (!text) return;
  // At once, or the first letter would still end up in the title.
  text.focus();
  if (text instanceof HTMLTextAreaElement) text.setSelectionRange(0, 0);
  else window.getSelection()?.collapse(text.firstElementChild ?? text, 0);
}

/* ── The editor ── */

export function Writer({
  id,
  open,
  className,
  ...options
}: { id: string; open: Open } & Pick<EditorProps, "autoFocus" | "onSubmit" | "onEscape" | "className">) {
  const Editor = useLoaded(EDITOR);
  const { session, state } = open;
  const { body } = state;
  const [startedEmpty] = useState(body === "");
  // The editor's code is on its way. Reading can start, and so can writing on an empty page.
  if (!Editor && !startedEmpty) return <Markdown source={body} className={className} />;
  return (
    <div className="hx-document">
      <RichTextEditor
        value={body}
        label="Text"
        placeholder="Write, paste or drop files, or press / for headings, lists and tables. # mentions an issue, @ a person."
        attach="inline"
        onChange={(next) => session.edit({ body: next })}
        onBlur={() => void session.flush()}
        className={className}
        {...options}
      />
    </div>
  );
}

/* ── What needs attention ── */

function Notices({ id, row, open }: { id: string; row: Document; open: Open | null }) {
  const canWrite = useCan("documents.write");
  return (
    <div data-screen-only="" className="flex flex-col gap-2 empty:hidden [&>*]:mt-3">
      {row.archivedAt && (
        <Notice
          action={
            canWrite && (
              <Button size="sm" onClick={() => restoreDocument(id)}>
                <ArchiveRestore /> Restore
              </Button>
            )
          }
        >
          Archived {shortDate(row.archivedAt)}. It can be read, but not changed until it is restored.
        </Notice>
      )}
      {open?.state.phase === "refused" && (
        <Notice
          tone="bad"
          action={
            <Button size="sm" onClick={() => open.session.retry()}>
              Try again
            </Button>
          }
        >
          Your last changes are not saved. {open.state.problem}{" "}
          {open.state.isKept ? "They are kept on this device." : "Keep this page open, or copy your text."}
        </Notice>
      )}
      {open?.state.phase === "conflict" && <ConflictPanel open={open} />}
    </div>
  );
}
function Notice({ tone, action, children }: { tone?: "bad"; action?: ReactNode; children: ReactNode }) {
  return (
    <div
      role={tone ? "alert" : "status"}
      className="flex items-center gap-3 rounded-lg bg-sunken py-2 pr-2 pl-3 text-sm text-muted shadow-control"
    >
      {tone && <TriangleAlert className="size-4 shrink-0 text-bad" aria-hidden />}
      <p className="min-w-0 flex-1 text-pretty">{children}</p>
      {action}
    </div>
  );
}

/* ── Contents ── */

const HEADINGS = ":is(h1, h2, h3, h4, h5, h6)";
/** How far below the top edge a heading counts as the one being read. */
const READING_LINE = 96;

function useOutline({
  scroller,
  text,
  headings,
  id,
  isReady,
}: {
  scroller: RefObject<HTMLElement | null>;
  text: RefObject<HTMLElement | null>;
  headings: readonly Heading[];
  id: string;
  isReady: boolean;
}): { current: number; go: (at: number) => void } {
  const [current, setCurrent] = useState(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the headings move when the text changes
  useEffect(() => {
    const view = scroller.current;
    if (!view) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = view.getBoundingClientRect().top + READING_LINE;
      const elements = [...(text.current?.querySelectorAll(HEADINGS) ?? [])];
      const isAtEnd = view.scrollTop > 0 && view.scrollTop + view.clientHeight >= view.scrollHeight - 2;
      const below = elements.findIndex((element) => element.getBoundingClientRect().top > top);
      setCurrent(below < 0 || isAtEnd ? elements.length - 1 : below - 1);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(measure);
    };
    onScroll();
    view.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("scroll", onScroll);
    };
  }, [scroller, text, headings, isReady]);

  const go = useCallback(
    (at: number) => {
      const element = text.current?.querySelectorAll<HTMLElement>(HEADINGS)[at];
      if (!element) return;
      element.style.scrollMarginTop = "24px";
      element.scrollIntoView({ block: "start" });
    },
    [text],
  );
  // Arriving from a copied link to a heading.
  const arrived = useRef<string | null>(null);
  useEffect(() => {
    if (!isReady || headings.length === 0 || arrived.current === id) return;
    arrived.current = id;
    const slug = decodeURIComponent(window.location.hash.slice(1));
    const at = headings.findIndex((heading) => heading.slug === slug);
    if (!slug || at < 0) return;
    const timer = setTimeout(() => go(at), 60);
    return () => clearTimeout(timer);
  }, [id, isReady, headings, go]);
  return { current, go };
}

function Outline({
  headings,
  current,
  go,
}: {
  headings: readonly Heading[];
  current: number;
  go: (at: number) => void;
}) {
  if (headings.length < 2) return null;
  const indents = indentsOf(headings);
  return (
    <nav aria-label="Contents" className="mb-6 hidden @4xl/document:block">
      <h2 className="mb-1.5 text-xs font-medium text-subtle">Contents</h2>
      <ol className="-ml-2">
        {headings.map((heading, i) => (
          <li key={heading.slug}>
            <a
              href={`#${heading.slug}`}
              aria-current={i === current ? "true" : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                event.preventDefault();
                go(i);
              }}
              className={cn(
                "block truncate rounded-md py-1 pr-2 text-xs transition-colors hover:bg-hover hover:text-ink",
                i === current ? "font-medium text-ink" : "text-muted",
              )}
              style={{ paddingLeft: 8 + (indents[i] ?? 0) * 12 }}
            >
              {heading.text || "Untitled heading"}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/* ── Beside the text ── */

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="mb-6">
    <header className="mb-1.5 flex h-6 items-center justify-between">
      <h2 className="text-sm font-semibold @4xl/document:text-xs @4xl/document:font-medium @4xl/document:text-subtle">
        {title}
      </h2>
      {action}
    </header>
    {children}
  </section>
);

export function Connections({ id }: { id: string }) {
  const target = useMemo((): ObjectRef => ({ type: "document", id }), [id]);
  const canLink = useCan("issues.write");
  const isEmpty = useRelations(target).length === 0;
  if (isEmpty && !canLink) return null;
  return (
    <Section
      title="Related"
      action={
        canLink && (
          <Picker
            label="Relate to issue"
            placeholder="Find an issue"
            align="end"
            width={320}
            className="size-6 justify-center text-muted hover:text-ink pointer-coarse:min-w-10"
            options={() => issueOptions((issueId) => linkObjects(target, { type: "issue", id: issueId }, "relates"))}
          >
            <Plus className="size-3.5" />
          </Picker>
        )
      }
    >
      {isEmpty ? (
        <p className="text-xs text-pretty text-subtle">
          Nothing yet. Issues, runs and comments that mention this document are listed here.
        </p>
      ) : (
        <Relations target={target} />
      )}
    </Section>
  );
}

function Facts({ row, canWrite }: { row: Document; canWrite: boolean }) {
  const project = useRow("projects", row.projectId);
  const parent = useRow("documents", row.parentId);
  const place = (
    <>
      {parent ? <DocumentIcon icon={parent.icon} /> : project ? <ProjectMark project={project} size={14} /> : null}
      <span className="truncate">{parent ? nameOf(parent.title) : (project?.name ?? "Workspace")}</span>
    </>
  );
  return (
    <Section title="Details">
      <dl className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-y-0.5 text-sm">
        <dt className="text-xs text-subtle">In</dt>
        <dd className="min-w-0">
          {canWrite ? (
            <Picker
              label="Move to"
              shortcut="shift+p"
              placeholder="Move to"
              align="end"
              width={280}
              className="-ml-1 h-7 max-w-full"
              options={() => moveOptions(row.id)}
            >
              {place}
            </Picker>
          ) : (
            <span className="flex h-7 min-w-0 items-center gap-1.5">{place}</span>
          )}
        </dd>
        <dt className="text-xs text-subtle">Created</dt>
        <dd title={dateTime(row.createdAt)} className="flex h-7 items-center">
          {shortDate(row.createdAt)}
        </dd>
      </dl>
    </Section>
  );
}
