import type { Diagnostic } from "@helix/contracts";
import { clock } from "@/components/evidence.tsx";
import { CLICK, EVENT, type ReplayEvent, SOURCE } from "./events.ts";

/* What the timeline of a replay shows, worked out from the recording and the diagnostics. No drawing in here. */

export type MarkKind = "error" | "request" | "navigation" | "click" | "comment";
export interface Mark {
  id: string;
  kind: MarkKind;
  /** Milliseconds from the start of the recording. */
  at: number;
  label: string;
}
export const isProblem = (mark: Mark) => mark.kind === "error" || mark.kind === "request";

const statusOf = (item: Diagnostic) => (item.data as { status?: number | null } | null)?.status ?? null;

/** Null for what is not worth a mark, such as an ordinary request. */
function kindOf(item: Diagnostic): MarkKind | null {
  if (item.kind === "exception") return "error";
  if (item.kind === "console") return item.level === "error" ? "error" : null;
  if (item.kind === "navigation") return "navigation";
  if (item.kind === "interaction") return (item.data as { type?: string } | null)?.type === "change" ? null : "click";
  const status = statusOf(item);
  return status === null || status === 0 || status >= 400 ? "request" : null;
}

/** Frameworks often write an exception to the console as well. One moment, one mark. */
const SAME_MOMENT = 250;

export function marksOf(items: readonly Diagnostic[], events: readonly ReplayEvent[], duration: number): Mark[] {
  const marks = items.flatMap((item): (Mark & { from: Diagnostic["kind"] })[] => {
    const kind = kindOf(item);
    // The browser remembers what happened shortly before the recording starts. There is nothing to show for it.
    if (!kind || item.offsetMs === null || item.offsetMs < 0 || item.offsetMs > duration + 1000) return [];
    const status = item.kind === "network" ? `${statusOf(item) || "No answer"} ` : "";
    return [
      {
        id: item.id,
        kind,
        at: Math.min(item.offsetMs, duration),
        label: status + item.message,
        from: item.kind,
      },
    ];
  });
  const exceptions = marks.filter((mark) => mark.from === "exception").map((mark) => mark.at);
  const kept = marks.filter(
    (mark) => mark.from !== "console" || !exceptions.some((at) => Math.abs(at - mark.at) <= SAME_MOMENT),
  );
  // An application can leave steps out of its reports. The replay still knows where the pointer went down.
  if (!kept.some((mark) => mark.kind === "click")) {
    const start = events[0]?.timestamp ?? 0;
    for (const [i, event] of events.entries())
      if (
        event.type === EVENT.incremental &&
        event.data.source === SOURCE.mouseInteraction &&
        event.data.type === CLICK
      )
        kept.push({
          id: `click-${i}`,
          kind: "click",
          at: event.timestamp - start,
          label: "Click",
          from: "interaction",
        });
  }
  return kept.map(({ from: _from, ...mark }) => mark).sort((a, b) => a.at - b.at);
}

/* ── How much happened, and when nothing did ── */

const BY_THE_PERSON = new Set<unknown>([
  SOURCE.mouseMove,
  SOURCE.mouseInteraction,
  SOURCE.scroll,
  SOURCE.resize,
  SOURCE.input,
  SOURCE.touchMove,
  SOURCE.drag,
]);

export interface Gap {
  from: number;
  to: number;
}
export interface Shape {
  /** When the person did something. */
  actions: number[];
  /** When the page changed by itself. */
  changes: number[];
}
export function shapeOf(events: readonly ReplayEvent[]): Shape {
  const start = events[0]?.timestamp ?? 0;
  const actions: number[] = [];
  const changes: number[] = [];
  for (const { type, timestamp, data } of events) {
    if (type !== EVENT.incremental) continue;
    if (BY_THE_PERSON.has(data.source)) actions.push(timestamp - start);
    else changes.push(timestamp - start);
  }
  return { actions, changes };
}

/** How busy each part is, 0 to 1. The square root keeps a quiet click visible next to a burst of pointer movement. */
export function density({ actions, changes }: Shape, duration: number, bars: number): number[] {
  const counts = new Array<number>(bars).fill(0);
  const add = (times: number[], weight: number) => {
    for (const at of times) {
      const bar = Math.min(bars - 1, Math.max(0, Math.floor((at / Math.max(1, duration)) * bars)));
      counts[bar] = (counts[bar] ?? 0) + weight;
    }
  };
  add(actions, 1);
  add(changes, 0.5);
  const most = Math.max(...counts, 1);
  return counts.map((count) => Math.sqrt(count / most));
}

/** Waits shorter than this are part of using a page: reading a line, waiting for an answer. */
const IDLE = 4000;
/** Kept on both sides of a wait, so it is clear what came before and what comes after. */
const MARGIN = 800;

/** Stretches worth skipping: the person did nothing and nothing went wrong. */
export function gapsOf(actions: readonly number[], marks: readonly Mark[], duration: number): Gap[] {
  const times = [...actions, ...marks.map((mark) => mark.at)].sort((a, b) => a - b);
  const gaps: Gap[] = [];
  let last = 0;
  for (const at of [...times, duration]) {
    if (at - last >= IDLE) gaps.push({ from: last === 0 ? 0 : last + MARGIN, to: at === duration ? at : at - MARGIN });
    last = Math.max(last, at);
  }
  return gaps;
}
export const gapAt = (gaps: readonly Gap[], time: number): Gap | undefined =>
  gaps.find((gap) => time >= gap.from && time < gap.to);

/* ── Moving around ── */

/** Steps closer together than this are one step, or "next" would seem to do nothing. */
const TOUCHING = 120;

/** The mark after or before a moment. Going back shortly after a mark goes to the one before it, as in a music player. */
export function neighbourMark(marks: readonly Mark[], time: number, step: 1 | -1): Mark | undefined {
  return step === 1
    ? marks.find((mark) => mark.at > time + TOUCHING)
    : marks.findLast((mark) => mark.at < time - TOUCHING);
}
/** The mark under the pointer. Problems win, because they are what people aim for. */
export function markNear(marks: readonly Mark[], time: number, reach: number): Mark | undefined {
  const near = marks.filter((mark) => Math.abs(mark.at - time) <= reach);
  const closest = (list: Mark[]) =>
    list.reduce<Mark | undefined>(
      (best, mark) => (!best || Math.abs(mark.at - time) < Math.abs(best.at - time) ? mark : best),
      undefined,
    );
  return closest(near.filter(isProblem)) ?? closest(near);
}

/* ── A moment in the address ── */

/** "#t=42", "#t=42.5" or "#t=1:07", in milliseconds. */
export function momentIn(hash: string): number | null {
  const match = /^#?t=(?:(\d{1,4}):)?(\d{1,6}(?:\.\d{1,3})?)$/.exec(hash);
  if (!match) return null;
  return Math.round((Number(match[1] ?? 0) * 60 + Number(match[2])) * 1000);
}
/** Down to a tenth of a second, and never later than the moment itself. */
export const momentHash = (ms: number) => `#t=${Math.floor(Math.max(0, ms) / 100) / 10}`;

/* ── Comments at a moment ── */

/** A comment about a moment starts with a link to it, so it also makes sense on the issue it is stored with. */
export const momentComment = (recordingId: string, ms: number, text: string) =>
  `[${clock(ms)}](/recordings/${recordingId}${momentHash(ms)}) ${text.trim()}`;

export function readMomentComment(body: string, recordingId: string): { at: number; text: string } | null {
  const match = /^\s*\[[^\]]*\]\((?:https?:\/\/[^/\s)]+)?\/recordings\/([\w-]+)(#t=[\d:.]+)\)\s*([\s\S]*)$/.exec(body);
  if (match?.[1] !== recordingId) return null;
  const at = momentIn(match[2] ?? "");
  return at === null ? null : { at, text: match[3] ?? "" };
}

/** The path is what tells pages of one site apart. */
export function pathOf(url: string): string {
  try {
    const { pathname, search } = new URL(url);
    return pathname + search;
  } catch {
    return url;
  }
}
