import { type Comment, type Feedback, type FileLink, joinFiles } from "@helix/contracts";
import { MessageSquarePlus } from "lucide-react";
import { useState } from "react";
import { addComment, type CommentSubject } from "@/actions/comments.ts";
import { CommentItem } from "@/components/activity.tsx";
import { Composer } from "@/components/composer.tsx";
import { clock } from "@/components/evidence.tsx";
import { IconButton, Kbd, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { useCan } from "@/data/access.ts";
import { useApi } from "@/data/queries.ts";
import { Part } from "../feedback-parts.tsx";
import { type Mark, momentComment, readMomentComment } from "./timeline.ts";

/*
 * Comments about a moment. HELIX has no comments on recordings, so they are ordinary comments on the issue, or on the
 * report while there is no issue, that start with a link to the moment. They read well in both places, and nothing is
 * lost when the recording expires.
 */
export const momentSubject = (reports: readonly Feedback[]): CommentSubject | null => {
  const linked = reports.find((report) => report.issueId);
  if (linked?.issueId) return { type: "issue", id: linked.issueId };
  return reports[0] ? { type: "feedback", id: reports[0].id } : null;
};

export interface Moment {
  comment: Comment;
  at: number;
}
export function useMoments(recordingId: string, reports: readonly Feedback[]) {
  const issueId = reports.find((report) => report.issueId)?.issueId ?? "";
  const reportId = reports[0]?.id ?? "";
  // Written while there was no issue yet, they stay on the report.
  const onIssue = useApi(
    "comments.list",
    { query: { subjectType: "issue", subjectId: issueId } },
    { enabled: issueId !== "" },
  );
  const onReport = useApi(
    "comments.list",
    { query: { subjectType: "feedback", subjectId: reportId } },
    { enabled: reportId !== "" },
  );
  const moments = [...(onReport.data ?? []), ...(onIssue.data ?? [])]
    .flatMap((comment): (Moment & { text: string })[] => {
      const moment = readMomentComment(comment.body, recordingId);
      return moment ? [{ comment, ...moment }] : [];
    })
    .sort((a, b) => a.at - b.at || a.comment.createdAt.localeCompare(b.comment.createdAt));
  const marks = moments.map(
    ({ comment, at, text }): Mark => ({
      id: comment.id,
      kind: "comment",
      at,
      label: `${comment.author.name}: ${text.replace(/\s+/g, " ").slice(0, 160)}`,
    }),
  );
  return {
    moments,
    marks,
    isPending: (issueId !== "" && onIssue.isPending) || (reportId !== "" && onReport.isPending),
    error: onIssue.error ?? onReport.error,
    retry: () => void Promise.all([issueId && onIssue.refetch(), reportId && onReport.refetch()]),
  };
}

const draftKey = (recordingId: string) => `helix.draft.recording.${recordingId}`;
/** Text that was not sent survives leaving the page, in this tab. */
export function readMomentDraft(recordingId: string): { at: number; text: string } | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey(recordingId)) ?? "null");
    return typeof draft?.at === "number" && typeof draft.text === "string" ? draft : null;
  } catch {
    return null;
  }
}
function writeMomentDraft(recordingId: string, draft: { at: number; text: string } | null): void {
  try {
    if (draft?.text.trim()) sessionStorage.setItem(draftKey(recordingId), JSON.stringify(draft));
    else sessionStorage.removeItem(draftKey(recordingId));
  } catch {
    // Storage is full or blocked. The text is still on screen.
  }
}

export function Moments({
  recordingId,
  subject,
  list,
  composeAt,
  onCompose,
}: {
  recordingId: string;
  subject: CommentSubject;
  list: ReturnType<typeof useMoments>;
  /** The moment being commented on, or null when nobody is writing. */
  composeAt: number | null;
  onCompose: (open: boolean) => void;
}) {
  const canWrite = useCan("issues.write");
  if (!canWrite && list.moments.length === 0) return null;
  return (
    <Part
      title="Comments"
      note={
        <span className="flex items-center gap-1">
          Kept with <ObjectLink target={subject} mark={false} className="text-muted" />
        </span>
      }
      action={
        canWrite &&
        composeAt === null && (
          <IconButton label="Comment here" shortcut="m" onClick={() => onCompose(true)}>
            <MessageSquarePlus />
          </IconButton>
        )
      }
    >
      {list.error && <LoadError what="the comments" error={list.error} retry={list.retry} />}
      {composeAt !== null && canWrite && (
        <MomentComposer
          key={composeAt}
          recordingId={recordingId}
          subject={subject}
          at={composeAt}
          onDone={() => onCompose(false)}
        />
      )}
      {list.moments.length > 0 ? (
        <ol className="flex flex-col">
          {list.moments.map(({ comment }) => (
            <CommentItem key={comment.id} comment={comment} />
          ))}
        </ol>
      ) : list.isPending ? (
        <Skeleton lines={2} className="py-1" />
      ) : (
        composeAt === null &&
        !list.error && (
          <p className="text-xs text-subtle">
            Pause where something stands out and press <Kbd keys="m" className="mx-0.5 align-middle" /> to comment on
            that moment.
          </p>
        )
      )}
    </Part>
  );
}

function MomentComposer({
  recordingId,
  subject,
  at,
  onDone,
}: {
  recordingId: string;
  subject: CommentSubject;
  at: number;
  onDone: () => void;
}) {
  const [text, setText] = useState(() => readMomentDraft(recordingId)?.text ?? "");
  const change = (next: string) => {
    setText(next);
    writeMomentDraft(recordingId, { at, text: next });
  };
  const send = async (written: string, files: FileLink[]) => {
    writeMomentDraft(recordingId, null);
    onDone();
    try {
      await addComment(subject, joinFiles(momentComment(recordingId, at, written), files));
    } catch (error) {
      // Said by a message when it fails. The text goes back to where it can be sent again.
      writeMomentDraft(recordingId, { at, text: written });
      throw error;
    }
  };
  return (
    <Composer
      name={`helix.draft.moment.${recordingId}`}
      value={text}
      onChange={change}
      onSend={send}
      onCancel={onDone}
      onEscape={onDone}
      above={
        <p className="mb-1 text-xs text-subtle">
          At <span className="tabular-nums">{clock(at)}</span>
        </p>
      }
      label={`Comment at ${clock(at)}`}
      placeholder="What stands out here?"
      autoFocus="end"
      submitLabel="Comment"
      submitVariant="primary"
      className="mb-2"
    />
  );
}
