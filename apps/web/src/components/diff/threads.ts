import type { Comment } from "@helix/contracts";
import { type FileModel, lineKey } from "./rows.ts";

type Anchor = NonNullable<Comment["anchor"]>;
export type Side = Anchor["side"];
export interface Thread {
  key: string;
  anchor: Anchor;
  /** Oldest first. */
  comments: Comment[];
}
export interface Placed {
  /** By file, then by line (`lineKey`). */
  onLine: Map<string, Map<string, Thread[]>>;
  /** The file is still here, the line is not shown or belongs to an older commit. */
  lost: Map<string, Thread[]>;
  /** The file is no longer part of the change. */
  gone: Thread[];
}

export const isResolved = (thread: Thread) => thread.comments.every((comment) => comment.resolvedAt !== null);

/**
 * Puts comments next to the code they are about. A line number only means something together with its commit: after a
 * new one the same number can be a different line, so older comments go to the top of their file instead.
 */
export function placeComments(
  comments: readonly Comment[],
  models: readonly FileModel[],
  headSha: string | null,
): Placed {
  const threads = new Map<string, Thread>();
  for (const comment of comments) {
    const { anchor } = comment;
    if (!anchor) continue;
    const key = `${anchor.sha}:${anchor.side}:${anchor.line}:${anchor.path}`;
    const thread = threads.get(key);
    if (thread) thread.comments.push(comment);
    else threads.set(key, { key, anchor, comments: [comment] });
  }
  const placed: Placed = { onLine: new Map(), lost: new Map(), gone: [] };
  const byPath = new Map([
    // A comment from before the file was renamed still finds it.
    ...models.flatMap((model) => (model.file.oldPath ? [[model.file.oldPath, model] as const] : [])),
    ...models.map((model) => [model.file.path, model] as const),
  ]);
  for (const thread of threads.values()) {
    const { side, line, sha } = thread.anchor;
    const model = byPath.get(thread.anchor.path);
    if (!model) {
      placed.gone.push(thread);
      continue;
    }
    const { path } = model.file;
    const target = sha === headSha ? (side === "old" ? model.byOld : model.byNew).get(line) : undefined;
    if (!target) {
      placed.lost.set(path, [...(placed.lost.get(path) ?? []), thread]);
      continue;
    }
    const lines = placed.onLine.get(path) ?? new Map<string, Thread[]>();
    const key = lineKey(target);
    lines.set(key, [...(lines.get(key) ?? []), thread]);
    placed.onLine.set(path, lines);
  }
  return placed;
}

/** A comment is stored on one line, the last. The first line of its text says where the range starts. */
const RANGE = /^Lines (\d+) to (\d+)\n\n/;
export const withRange = (body: string, from: number, to: number) =>
  from === to ? body : `Lines ${Math.min(from, to)} to ${Math.max(from, to)}\n\n${body}`;
export function rangeOf(body: string): { from: number; to: number } | null {
  const match = RANGE.exec(body);
  return match ? { from: Number(match[1]), to: Number(match[2]) } : null;
}
