import { type Comment, type FileLink, joinFiles } from "@helix/contracts";
import { useState } from "react";
import { addComment, type CommentSubject, updateComment } from "@/actions/comments.ts";
import { useCan } from "@/data/access.ts";
import { keepUnfinished, readUnfinished } from "@/data/unfinished.ts";
import { plural } from "@/lib/format.ts";
import { CommentItem } from "../activity.tsx";
import { Composer } from "../composer.tsx";
import { Button } from "../ui/basics.tsx";
import { isResolved, rangeOf, type Thread, withRange } from "./threads.ts";

type Anchor = NonNullable<Comment["anchor"]>;

/** Code being written about can scroll away or be closed. What was typed waits until it is sent. */
const draftKey = (subject: CommentSubject, anchor: Anchor) =>
  `helix.draft.line.${[subject.id, anchor.sha, anchor.path, anchor.side, anchor.line].join(".")}`;

export function LineComposer({
  subject,
  anchor,
  from,
  label,
  onDone,
}: {
  subject: CommentSubject;
  anchor: Anchor;
  /** First line, when the comment is about several. */
  from: number;
  label: "Comment" | "Reply";
  onDone: () => void;
}) {
  const key = draftKey(subject, anchor);
  const [body, setBody] = useState(() => readUnfinished(key));
  const change = (next: string) => {
    setBody(next);
    keepUnfinished(key, next);
  };
  const send = async (text: string, files: FileLink[]) => {
    // When it is refused the reason is shown as a message, and the text stays where it is.
    await addComment(subject, withRange(joinFiles(text, files), from, anchor.line), anchor);
    keepUnfinished(key, "");
    onDone();
  };
  return (
    <Composer
      name={key}
      value={body}
      onChange={change}
      onSend={send}
      onCancel={onDone}
      onEscape={onDone}
      label={label}
      placeholder={label === "Reply" ? "Write a reply" : `Comment on ${rangeLabel(from, anchor.line).toLowerCase()}`}
      autoFocus="end"
      submitLabel={label}
    />
  );
}

export const rangeLabel = (from: number, to: number) => (from === to ? `Line ${to}` : `Lines ${from} to ${to}`);

/** Comments on one line: the discussion, a reply, and a way to close it. */
export function ThreadView({
  thread,
  subject,
  note,
}: {
  thread: Thread;
  subject: CommentSubject;
  /** Why the thread is not at its line. */
  note?: string;
}) {
  const canWrite = useCan("issues.write");
  const resolved = isResolved(thread);
  const [open, setOpen] = useState<boolean | null>(null);
  const [replying, setReplying] = useState(false);
  // Someone following a link to a resolved comment came to read it.
  const shown = open ?? (!resolved || thread.comments.some(({ id }) => window.location.hash === `#${id}`));
  const { anchor, comments } = thread;
  const range = rangeOf(comments[0]?.body ?? "");
  const lines = rangeLabel(range?.to === anchor.line ? range.from : anchor.line, anchor.line);
  const line = anchor.side === "old" ? `Old ${lines.toLowerCase()}` : lines;
  return (
    <section aria-label={`Comments on ${line.toLowerCase()}`} className="max-w-[720px] font-sans">
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-xs">
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setOpen(!shown)}
          className="font-medium hover:underline"
        >
          {line}
        </button>
        <span className="text-subtle">{plural(comments.length, "comment")}</span>
        {resolved && <span className="text-good">Resolved</span>}
        {note && <span className="text-muted">{note}</span>}
        {!shown && (
          <button type="button" onClick={() => setOpen(true)} className="font-medium text-muted hover:text-ink">
            Show
          </button>
        )}
      </div>
      {shown && (
        <>
          <div className="-mt-1">
            {comments.map((comment) => (
              <CommentItem key={comment.id} comment={comment} as="div" />
            ))}
          </div>
          {canWrite &&
            (replying ? (
              <LineComposer
                subject={subject}
                anchor={anchor}
                from={anchor.line}
                label="Reply"
                onDone={() => setReplying(false)}
              />
            ) : (
              <div className="flex gap-1.5 pb-1">
                <Button size="sm" variant="secondary" onClick={() => setReplying(true)}>
                  Reply
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    for (const comment of comments)
                      if (Boolean(comment.resolvedAt) === resolved) updateComment(comment, { resolved: !resolved });
                    setOpen(null);
                  }}
                >
                  {resolved ? "Reopen" : "Resolve"}
                </Button>
              </div>
            ))}
        </>
      )}
    </section>
  );
}
