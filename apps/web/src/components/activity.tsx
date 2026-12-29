import {
  type Activity,
  type Actor,
  type Comment,
  type FileLink,
  joinFiles,
  type ObjectRef,
  splitFiles,
} from "@helix/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, Link2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { addComment, type CommentSubject, deleteComment, updateComment } from "@/actions/comments.ts";
import { useCan, useMyId } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { hrefFor } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { emptyTray, fillTray, trayOf } from "@/data/tray.ts";
import { keepUnfinished, readUnfinished, useUnfinished } from "@/data/unfinished.ts";
import { api } from "@/lib/api.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { navigate, useHash } from "@/nav/router.ts";
import { ActivityText } from "./activity-text.tsx";
import { Composer } from "./composer.tsx";
import { Markdown } from "./markdown.tsx";
import { Avatar, CommandKeys, IconButton, LoadError, Skeleton, Time } from "./ui/basics.tsx";
import { AgentMark } from "./ui/brands.tsx";
import { OBJECT_ICON } from "./ui/icons.tsx";
import { ActorName } from "./ui/object-link.tsx";
import { HelixMark } from "./ui/strand.tsx";
import { toast } from "./ui/toast.tsx";

/** Who did it, as a picture. Agents never look like people. */
export function ActorMark({ actor, size = 18 }: { actor: Actor; size?: number }) {
  const user = useRow("users", actor.type === "user" ? actor.id : null);
  const agent = useRow("agents", actor.type === "agent" ? actor.id : null);
  if (actor.type === "user") return <Avatar user={user ?? { name: actor.name, hue: 0 }} size={size} />;
  if (actor.type === "agent") return <AgentMark kind={agent?.kind ?? "command"} />;
  if (actor.type === "system") return <HelixMark size={20} />;
  const Icon = OBJECT_ICON[actor.type];
  return (
    <span className="inline-grid size-[18px] shrink-0 place-items-center text-subtle [&_svg]:size-3.5">
      <Icon />
    </span>
  );
}

const PAGE = 50;
/** Newest first from the server, a page at a time. Pass nothing for the whole workspace. */
export function useActivity(
  filter: { subjectType?: ObjectRef["type"]; subjectId?: string; projectId?: string },
  enabled = true,
) {
  const query = useInfiniteQuery({
    queryKey: ["activity.list", filter],
    queryFn: ({ pageParam, signal }) =>
      api("activity.list", { query: { ...filter, limit: PAGE, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
  return { ...query, items: query.data?.pages.flatMap((page) => page.items) ?? [] };
}

type Entry = { key: string; at: string } & (
  | { kind: "comment"; comment: Comment }
  | { kind: "event"; activity: Activity }
  | { kind: "events"; activities: Activity[] }
);
/** Folds long stretches of small changes, so a conversation is not buried under label edits. */
const FOLD_FROM = 6;
function fold(entries: Entry[], open: ReadonlySet<string>, wanted: string): Entry[] {
  const folded: Entry[] = [];
  let events: Activity[] = [];
  const flush = () => {
    const first = events[0];
    if (first && events.length >= FOLD_FROM && !open.has(first.id) && !events.some(({ id }) => id === wanted)) {
      const middle = events.slice(1, -2);
      const single = (activity: Activity): Entry => ({
        kind: "event",
        key: activity.id,
        at: activity.createdAt,
        activity,
      });
      folded.push(
        single(first),
        { kind: "events", key: `fold-${first.id}`, at: first.createdAt, activities: middle },
        ...events.slice(-2).map(single),
      );
    } else
      folded.push(
        ...events.map((activity): Entry => ({ kind: "event", key: activity.id, at: activity.createdAt, activity })),
      );
    events = [];
  };
  for (const entry of entries) {
    if (entry.kind === "event") events.push(entry.activity);
    else {
      flush();
      folded.push(entry);
    }
  }
  flush();
  return folded;
}

/** What is above an entry may still be loading and would push it away. It stays in view until the reader moves. */
function keepInView(entry: HTMLElement): () => void {
  const show = () => entry.scrollIntoView({ block: "center" });
  const observer = new ResizeObserver(show);
  const column = entry.closest("section")?.parentElement;
  if (column) observer.observe(column);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of MOVES) window.removeEventListener(type, stop, true);
  };
  const timer = setTimeout(stop, 4000);
  for (const type of MOVES) window.addEventListener(type, stop, { capture: true, passive: true });
  show();
  return stop;
}
const MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Everything that happened to an object, oldest first, with the conversation in it and a place to add to it. */
export function Timeline({
  subject,
  className,
  composer = true,
  note,
}: {
  subject: CommentSubject;
  className?: string;
  composer?: boolean;
  /** Under the field: who reads what is written there, where that is not obvious. */
  note?: string | undefined;
}) {
  const comments = useApi("comments.list", { query: { subjectType: subject.type, subjectId: subject.id } });
  const history = useActivity({ subjectType: subject.type, subjectId: subject.id });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [only, setOnly] = useState(false);
  const canWrite = useCan("issues.write");

  const list = (comments.data ?? []).filter((comment) => !comment.anchor);
  const entries: Entry[] = [
    ...list.map((comment): Entry => ({ kind: "comment", key: comment.id, at: comment.createdAt, comment })),
    ...(only ? [] : history.items)
      .filter((activity) => activity.verb !== "comment.added")
      .map((activity): Entry => ({ kind: "event", key: activity.id, at: activity.createdAt, activity })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  // Arriving from a search result or a copied link to one entry. It may be from before what is loaded.
  const wanted = useHash();
  const isLoaded = !comments.isPending && !history.isPending;
  const isHere = isLoaded && entries.some(({ key }) => key === wanted);
  const oldest = history.items.at(-1)?.id ?? "";
  const { hasNextPage, isFetching, isError, fetchNextPage } = history;
  const isEarlier = wanted.startsWith("act_") && wanted < oldest && hasNextPage && !isFetching && !isError;
  // By what is loaded and not by yes or no: two pages can arrive between two renders.
  const goOnBefore = isEarlier ? oldest : null;
  useEffect(() => {
    if (goOnBefore) void fetchNextPage();
  }, [goOnBefore, fetchNextPage]);
  useEffect(() => {
    const entry = isHere ? document.getElementById(wanted) : null;
    return entry ? keepInView(entry) : undefined;
  }, [isHere, wanted]);
  // A comment on a line is with that line, among the changes.
  const isOnLine = comments.data?.some(({ id, anchor }) => id === wanted && anchor) ?? false;
  const page = hrefFor(subject);
  useEffect(() => {
    if (isOnLine) navigate(`${page}?tab=changes#${wanted}`, { replace: true });
  }, [isOnLine, page, wanted]);

  return (
    <section aria-label="Activity" className={className}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">Activity</h2>
        {list.length > 0 && (
          <button
            type="button"
            aria-pressed={only}
            onClick={() => setOnly(!only)}
            className="rounded-md px-1.5 py-0.5 text-xs text-muted transition-colors pointer-coarse:min-h-10 hover:bg-hover hover:text-ink aria-pressed:bg-active aria-pressed:text-ink"
          >
            {plural(list.length, "comment")} only
          </button>
        )}
      </div>
      {comments.error && <LoadError what="the comments" error={comments.error} retry={() => void comments.refetch()} />}
      {history.error && <LoadError what="the history" error={history.error} retry={() => void history.refetch()} />}
      {(comments.isPending || history.isPending) && entries.length === 0 && !comments.error && !history.error ? (
        <Skeleton lines={3} className="py-1" />
      ) : (
        <ol className="flex flex-col">
          {history.hasNextPage && !only && (
            <li className="pb-2 pl-[27px]">
              <button
                type="button"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
                className="text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink"
              >
                Show earlier activity
              </button>
            </li>
          )}
          {fold(entries, open, wanted).map((entry) =>
            entry.kind === "comment" ? (
              <CommentItem key={entry.key} comment={entry.comment} />
            ) : entry.kind === "event" ? (
              <EventRow key={entry.key} activity={entry.activity} isWanted={entry.key === wanted} />
            ) : (
              <li key={entry.key} className="py-1 pl-[27px]">
                <button
                  type="button"
                  onClick={() => setOpen(new Set([...open, entry.key.slice(5)]))}
                  className="text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink"
                >
                  Show {plural(entry.activities.length, "more change")}
                </button>
              </li>
            ),
          )}
        </ol>
      )}
      {composer && canWrite && (
        <>
          <CommentComposer subject={subject} className="mt-3" />
          {note && <p className="mt-1.5 text-xs text-pretty text-muted">{note}</p>}
        </>
      )}
    </section>
  );
}

function EventRow({ activity, isWanted }: { activity: Activity; isWanted: boolean }) {
  return (
    <li
      id={activity.id}
      aria-current={isWanted || undefined}
      className="-mx-2 flex items-start gap-[9px] rounded-md px-2 py-1 text-xs leading-[18px] text-muted aria-[current]:bg-selected"
    >
      <ActorMark actor={activity.actor} />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <ActorName actor={activity.actor} className="text-ink" /> <ActivityText activity={activity} />
        <Time iso={activity.createdAt} className="ml-2 text-subtle" />
      </p>
    </li>
  );
}

/** What happened lately, newest first, each line naming its object. */
export function ActivityFeed({ items }: { items: readonly Activity[] }) {
  return (
    <ol className="flex flex-col">
      {items.map((activity) => (
        <li key={activity.id} className="flex items-start gap-[9px] py-1.5 text-xs leading-[18px] text-muted">
          <ActorMark actor={activity.actor} />
          <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <ActorName actor={activity.actor} className="text-ink" /> <ActivityText activity={activity} named />
          </p>
          <Time iso={activity.createdAt} className="text-subtle" />
        </li>
      ))}
    </ol>
  );
}

/** One comment. Also used for the threads inside a diff. */
export function CommentItem({ comment, as: Tag = "li" }: { comment: Comment; as?: "li" | "div" }) {
  const key = `helix.draft.comment.${comment.id}`;
  /** A change that was not saved, or that the server refused, is kept until its writer saves it or lets it go. */
  const [draft, setDraft] = useState<string | null>(() => {
    const text = readUnfinished(key);
    const kept = joinFiles(
      text,
      trayOf(key).flatMap((file) => file.link ?? []),
    );
    const isOnItsWay = trayOf(key).some((file) => !file.link);
    return isOnItsWay || (kept && kept !== comment.body) ? text : null;
  });
  const [isBack, setBack] = useState(draft !== null);
  // Not ":target": browsers do not move that when a page changes its own address.
  const isWanted = useHash() === comment.id;
  const me = useMyId();
  const canWrite = useCan("issues.write");
  const mine = comment.author.type === "user" && comment.author.id === me;
  const subject: CommentSubject = { type: comment.subjectType, id: comment.subjectId };
  const change = (text: string) => {
    setDraft(text);
    keepUnfinished(key, text);
  };
  const box = useRef<HTMLDivElement>(null);
  const start = () => {
    // It is being edited already. Starting over would throw away what was typed.
    if (draft !== null) return box.current?.querySelector<HTMLElement>(".ProseMirror, textarea")?.focus();
    const { text, files } = splitFiles(comment.body);
    fillTray(key, files);
    change(text);
  };
  const stop = () => {
    setDraft(null);
    setBack(false);
    keepUnfinished(key, "");
  };
  const cancel = () => {
    emptyTray(key);
    stop();
  };
  const save = async (text: string, files: FileLink[]) => {
    const body = joinFiles(text, files);
    stop();
    if (body === comment.body || (await updateComment(comment, { body }))) return;
    if (!readUnfinished(key)) keepUnfinished(key, text);
    setDraft((current) => current ?? text);
    setBack(true);
    throw new Error("The change was not saved");
  };
  return (
    <Tag
      id={comment.id}
      aria-current={isWanted || undefined}
      className="group/comment scroll-mt-16 py-1.5 aria-[current]:[&>div]:shadow-[inset_0_0_0_1.5px_var(--hx-agent)]"
    >
      <div
        ref={box}
        className={cn("rounded-[10px] bg-raised px-3 pt-2 pb-2.5 shadow-control", comment.resolvedAt && "opacity-70")}
      >
        <div className="mb-1 flex h-6 items-center gap-2 text-xs">
          <ActorMark actor={comment.author} />
          <ActorName actor={comment.author} />
          {comment.externalUrl && (
            <a
              href={comment.externalUrl}
              target="_blank"
              rel="noreferrer"
              className="text-subtle underline decoration-line-strong underline-offset-3 hover:text-ink"
            >
              on GitHub
            </a>
          )}
          <Time iso={comment.createdAt} className="text-subtle" />
          {comment.updatedAt !== comment.createdAt && !comment.resolvedAt && (
            <span className="text-subtle">edited</span>
          )}
          {comment.resolvedAt && <span className="text-good">Resolved</span>}
          <span className="ml-auto flex opacity-0 transition-opacity group-focus-within/comment:opacity-100 group-hover/comment:opacity-100 pointer-coarse:opacity-100">
            {comment.anchor && canWrite && (
              <IconButton
                className="size-6"
                label={comment.resolvedAt ? "Reopen thread" : "Resolve thread"}
                onClick={() => void updateComment(comment, { resolved: !comment.resolvedAt })}
              >
                {comment.resolvedAt ? <RotateCcw className="size-3.5!" /> : <Check className="size-3.5!" />}
              </IconButton>
            )}
            <IconButton
              className="size-6"
              label="Copy link to this comment"
              onClick={() =>
                void navigator.clipboard.writeText(`${window.location.origin}${hrefFor(subject)}#${comment.id}`).then(
                  () => toast({ message: "Link copied" }),
                  () =>
                    toast({
                      tone: "error",
                      message: "Could not copy the link",
                      detail: "The browser did not allow access to the clipboard.",
                    }),
                )
              }
            >
              <Link2 className="size-3.5!" />
            </IconButton>
            {mine && canWrite && (
              <>
                <IconButton className="size-6" label="Edit" onClick={start}>
                  <Pencil className="size-3.5!" />
                </IconButton>
                <IconButton className="size-6" label="Delete" onClick={() => deleteComment(comment)}>
                  <Trash2 className="size-3.5!" />
                </IconButton>
              </>
            )}
          </span>
        </div>
        {draft === null ? (
          <Markdown
            source={comment.body}
            className="hx-compact-pictures"
            {...(mine && canWrite ? { onToggleTask: (body: string) => void updateComment(comment, { body }) } : {})}
          />
        ) : (
          <Composer
            name={key}
            value={draft}
            onChange={change}
            onSend={save}
            onCancel={cancel}
            onEscape={cancel}
            label="Edit comment"
            // One that comes back must not take the keyboard from whatever its writer is doing by now.
            autoFocus={isBack ? false : "end"}
            submitLabel="Save"
            submitVariant="primary"
            isBare
          >
            {isBack && <span className="text-xs text-bad">This change was not saved</span>}
          </Composer>
        )}
      </div>
    </Tag>
  );
}

/** Unfinished comments survive leaving the page and reloading it, in this tab. */
const draftKey = (subject: CommentSubject, anchor: Comment["anchor"]) =>
  `helix.draft.${subject.type}.${subject.id}${anchor ? `.${anchor.path}.${anchor.side}.${anchor.line}` : ""}`;

export function CommentComposer({
  subject,
  anchor = null,
  autoFocus = false,
  onDone,
  placeholder = "Write a comment, paste or drop files",
  submitLabel = "Comment",
  className,
  children,
}: {
  subject: CommentSubject;
  anchor?: Comment["anchor"];
  autoFocus?: boolean;
  onDone?: () => void;
  placeholder?: string;
  submitLabel?: string;
  className?: string;
  children?: ReactNode;
}) {
  const key = draftKey(subject, anchor);
  const body = useUnfinished(key);
  const change = (next: string) => keepUnfinished(key, next);
  const send = async (text: string, files: FileLink[]) => {
    change("");
    try {
      await addComment(subject, joinFiles(text, files), anchor);
      // Unless the next one was started meanwhile.
      if (!readUnfinished(key).trim()) onDone?.();
    } catch (error) {
      // Its files come back as well, so it goes above whatever was started meanwhile.
      change([text, readUnfinished(key)].filter((part) => part.trim()).join("\n\n"));
      throw error;
    }
  };
  return (
    <Composer
      key={key}
      name={key}
      value={body}
      onChange={change}
      onSend={send}
      onEscape={onDone ?? (() => (document.activeElement as HTMLElement | null)?.blur())}
      label={submitLabel}
      placeholder={placeholder}
      autoFocus={autoFocus}
      submitLabel={submitLabel}
      isMain={!anchor}
      hint={<CommandKeys id="issue.comment" />}
      className={className ?? ""}
    >
      {children}
    </Composer>
  );
}
