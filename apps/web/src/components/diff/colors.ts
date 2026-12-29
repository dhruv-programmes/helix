import { useCallback, useSyncExternalStore } from "react";
import { type CodeLine, highlight, languageOfPath } from "@/lib/highlight.ts";
import type { Line } from "./patch.ts";
import type { FileModel } from "./rows.ts";

/**
 * Syntax colours for the lines on screen. Reading code costs a few milliseconds per hundred lines, so it happens in
 * small pieces while the browser is idle, for what is visible, newest request first. Lines are readable without it.
 */
const CHUNK = 120;
/** Lines read before a piece, so a comment or a string that started above it is recognised. */
const LEAD = 40;

const colors = new WeakMap<Line, CodeLine>();
const waiting = new Map<Line, Set<() => void>>();
interface Job {
  path: string;
  lines: Line[];
  lead: number;
}
interface Place {
  model: FileModel;
  /** The lines of one version of the file inside one hunk. */
  version: Line[];
  at: number;
}
const places = new WeakMap<FileModel, Map<Line, Place>>();
const asked = new WeakMap<Line, true>();
const queue: Job[] = [];
let busy = false;

/** Unchanged and added lines form the new version, removed lines are read together with the unchanged ones around. */
function placesOf(model: FileModel): Map<Line, Place> {
  const known = places.get(model);
  if (known) return known;
  const result = new Map<Line, Place>();
  for (const { lines } of model.patch.hunks) {
    const before = lines.filter((line) => line.kind !== "add");
    const after = lines.filter((line) => line.kind !== "del");
    for (const [at, line] of before.entries())
      if (line.kind === "del") result.set(line, { model, version: before, at });
    for (const [at, line] of after.entries()) result.set(line, { model, version: after, at });
  }
  places.set(model, result);
  return result;
}

const idle = () =>
  new Promise<void>((resolve) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 300 });
    else setTimeout(resolve, 16);
  });

async function work(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (let job = queue.pop(); job; job = queue.pop()) {
      await idle();
      const { path, lines, lead } = job;
      const result = await highlight(
        lines.map((line) => line.text.replace(/\r$/, "")).join("\n"),
        languageOfPath(path),
      );
      if (!result) continue;
      const changed = new Set<() => void>();
      lines.forEach((line, i) => {
        const tokens = result[i];
        // A line at the start of a piece was read with less above it than the same line further down another piece.
        if (!tokens || i < lead || colors.has(line)) return;
        colors.set(line, tokens);
        for (const listener of waiting.get(line) ?? []) changed.add(listener);
      });
      for (const listener of changed) listener();
    }
  } finally {
    busy = false;
  }
}

function ask(model: FileModel, line: Line): void {
  if (asked.has(line) || !languageOfPath(model.file.path)) return;
  const place = placesOf(model).get(line);
  if (!place) return;
  const start = Math.floor(place.at / CHUNK) * CHUNK;
  const from = Math.max(0, start - LEAD);
  const lines = place.version.slice(from, start + CHUNK);
  for (const each of lines.slice(start - from)) asked.set(each, true);
  queue.push({ path: model.file.path, lines, lead: start - from });
  // Someone scrolling fast leaves requests behind for places they have long passed. They ask again when they return.
  for (const job of queue.splice(0, queue.length - 24)) for (const each of job.lines) asked.delete(each);
  void work();
}

/** Coloured tokens of a line once they are ready. */
export function useColors(model: FileModel, line: Line | null): CodeLine | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!line || colors.has(line)) return () => {};
      const listeners = waiting.get(line) ?? new Set();
      waiting.set(line, listeners.add(listener));
      ask(model, line);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) waiting.delete(line);
      };
    },
    [model, line],
  );
  const get = () => (line ? colors.get(line) : undefined);
  return useSyncExternalStore(subscribe, get, get);
}
