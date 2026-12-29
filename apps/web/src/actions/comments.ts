import { type Comment, createId, type ObjectRef } from "@helix/contracts";
import { change, mutate } from "@/data/mutate.ts";
import { keyOf, queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";

export type CommentSubject = { type: Comment["subjectType"]; id: string };
export const canComment = (ref: ObjectRef): ref is CommentSubject =>
  ["issue", "execution", "document", "feedback", "pull_request"].includes(ref.type);

const keyFor = (subject: CommentSubject) =>
  keyOf("comments.list", { query: { subjectType: subject.type, subjectId: subject.id } });

/** Comments are loaded per object, not held in the store, so their optimistic edits go to the query cache. */
function edit(subject: CommentSubject, update: (list: Comment[]) => Comment[]): () => void {
  const key = keyFor(subject);
  void queryClient.cancelQueries({ queryKey: key });
  const before = queryClient.getQueryData<Comment[]>(key);
  if (before) queryClient.setQueryData<Comment[]>(key, update(before));
  return () => void queryClient.invalidateQueries({ queryKey: key });
}

/** Rejects when the server refuses, so the writer can keep the text. */
export async function addComment(
  subject: CommentSubject,
  body: string,
  anchor: Comment["anchor"] = null,
  refused?: { label: string; run: () => void },
): Promise<void> {
  const id = createId("comment");
  const now = new Date().toISOString();
  const { me } = useSession.getState();
  const author = { type: "user" as const, id: me?.userId ?? null, name: store.get("users", me?.userId)?.name ?? "You" };
  const refresh = edit(subject, (list) => [
    ...list,
    {
      id,
      subjectType: subject.type,
      subjectId: subject.id,
      author,
      body,
      anchor,
      externalUrl: null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  const issue = subject.type === "issue" ? store.get("issues", subject.id) : undefined;
  try {
    await mutate(
      "comments.create",
      { body: { id, subjectType: subject.type, subjectId: subject.id, body, anchor } },
      {
        optimistic: issue
          ? [{ collection: "issues", id: issue.id, change: { commentCount: issue.commentCount + 1 } }]
          : [],
        failure: "add the comment",
        ...(refused ? { refused } : {}),
      },
    );
  } finally {
    refresh();
  }
}

/** Resolves with whether it was stored, so the writer can have the text back. */
export async function updateComment(comment: Comment, patch: { body?: string; resolved?: boolean }): Promise<boolean> {
  const now = new Date().toISOString();
  const refresh = edit({ type: comment.subjectType, id: comment.subjectId }, (list) =>
    list.map((each) =>
      each.id === comment.id
        ? {
            ...each,
            ...(patch.body === undefined ? {} : { body: patch.body, updatedAt: now }),
            ...(patch.resolved === undefined ? {} : { resolvedAt: patch.resolved ? now : null }),
          }
        : each,
    ),
  );
  const isStored = await change(
    "comments.update",
    { params: { id: comment.id }, body: patch },
    { failure: "change the comment" },
  );
  refresh();
  return isStored;
}

export function deleteComment(comment: Comment): void {
  const subject: CommentSubject = { type: comment.subjectType, id: comment.subjectId };
  const refresh = edit(subject, (list) => list.filter((each) => each.id !== comment.id));
  change(
    "comments.delete",
    { params: { id: comment.id } },
    {
      failure: "delete the comment",
      undo: {
        message: "Comment deleted",
        run: () => void addComment(subject, comment.body, comment.anchor).catch(() => {}),
      },
      onSuccess: refresh,
    },
  );
}
