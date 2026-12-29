import { diff, words } from "./diff.ts";

/**
 * Two people changed the same document. Their changes are combined where they do not touch, and what both rewrote is
 * handed back for a person to decide. Nothing anyone wrote is ever left out without that decision.
 */

/** A line of text with the number of empty lines before it. The editor adds and removes empty lines by itself. */
interface Line {
  text: string;
  gap: number;
}
export interface Overlap {
  mine: string;
  theirs: string;
}
type Piece = { kind: "settled"; lines: Line[] } | { kind: "overlap"; mine: Line[]; theirs: Line[] };
export type Choice = "both" | "mine" | "theirs";

export interface Merge {
  overlaps: Overlap[];
  /** The combined text, with one choice for each overlap. */
  text: (choices?: readonly Choice[]) => string;
}

export function merge(base: string, mine: string, theirs: string): Merge {
  const pieces = combine(linesOf(base), linesOf(mine), linesOf(theirs));
  const overlaps = pieces.flatMap((piece) => (piece.kind === "overlap" ? [piece] : []));
  return {
    overlaps: overlaps.map((piece) => ({ mine: join(piece.mine), theirs: join(piece.theirs) })),
    text: (choices = []) => {
      let at = 0;
      return join(
        pieces.flatMap((piece) => {
          if (piece.kind === "settled") return piece.lines;
          const choice = choices[at++] ?? "both";
          if (choice === "mine") return piece.mine;
          if (choice === "theirs") return piece.theirs;
          return [...piece.mine, ...apart(piece.mine, piece.theirs)];
        }),
      );
    },
  };
}

/** Without an empty line between them, two versions of a paragraph would become one paragraph. */
function apart(before: Line[], after: Line[]): Line[] {
  const [first, ...rest] = after;
  const isRow = (line: Line | undefined) => line !== undefined && /^\s*(?:[-*+]|\d+[.)]|\|)/.test(line.text);
  if (!first || before.length === 0 || (isRow(before.at(-1)) && isRow(first))) return after;
  return [{ ...first, gap: Math.max(1, first.gap) }, ...rest];
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let gap = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") gap++;
    else {
      lines.push({ text: line.trimEnd(), gap });
      gap = 0;
    }
  }
  return lines;
}
const join = (lines: readonly Line[]): string =>
  lines.map((line, i) => `${i === 0 ? "" : "\n".repeat(line.gap + 1)}${line.text}`).join("");

/** What a line says, without the spelling the editor may have changed: bullets, table padding, spaces. */
export function meaning(line: string): string {
  const text = line.trim().replace(/^[*+](?=\s)/, "-");
  if (!text.startsWith("|")) return text.replace(/\s+/g, " ");
  return text
    .split("|")
    .map((cell) => cell.trim().replace(/^(:?)-{3,}(:?)$/, "$1---$2"))
    .join("|");
}
const alike = (a: readonly Line[], b: readonly Line[]) =>
  a.length === b.length && a.every((line, i) => meaning(line.text) === meaning(b[i]?.text ?? ""));

/** Where each line of the base went. -1 when it was changed or removed. */
function follow(base: readonly Line[], next: readonly Line[]): Int32Array {
  const places = new Int32Array(base.length).fill(-1);
  const keys = (lines: readonly Line[]) => lines.map((line) => meaning(line.text));
  for (const run of diff(keys(base), keys(next)))
    if (run.same) for (let i = run.a[0]; i < run.a[1]; i++) places[i] = run.b[0] + i - run.a[0];
  return places;
}

function combine(base: Line[], mine: Line[], theirs: Line[]): Piece[] {
  const inMine = follow(base, mine);
  const inTheirs = follow(base, theirs);
  const pieces: Piece[] = [];
  const settle = (lines: Line[]) => {
    const last = pieces.at(-1);
    if (last?.kind === "settled") last.lines.push(...lines);
    else if (lines.length > 0) pieces.push({ kind: "settled", lines: [...lines] });
  };
  let b = 0;
  let m = 0;
  let t = 0;
  while (b < base.length || m < mine.length || t < theirs.length) {
    if (b < base.length && inMine[b] === m && inTheirs[b] === t) {
      settle([sameLine(base[b] as Line, mine[m] as Line, theirs[t] as Line)]);
      b++;
      m++;
      t++;
      continue;
    }
    // Up to the next line that all three still share.
    let next = b;
    while (next < base.length && ((inMine[next] ?? -1) < 0 || (inTheirs[next] ?? -1) < 0)) next++;
    const endMine = next < base.length ? (inMine[next] as number) : mine.length;
    const endTheirs = next < base.length ? (inTheirs[next] as number) : theirs.length;
    for (const piece of decide(base.slice(b, next), mine.slice(m, endMine), theirs.slice(t, endTheirs))) {
      if (piece.kind === "settled") settle(piece.lines);
      else pieces.push(piece);
    }
    b = next;
    m = endMine;
    t = endTheirs;
  }
  return pieces;
}

/** The three agree on the words. Whoever changed the spelling or the spacing around them gets their way. */
const sameLine = (base: Line, mine: Line, theirs: Line): Line => ({
  text: mine.text === base.text ? theirs.text : mine.text,
  gap: mine.gap === base.gap ? theirs.gap : mine.gap,
});

function decide(base: Line[], mine: Line[], theirs: Line[]): Piece[] {
  if (alike(mine, base)) return [{ kind: "settled", lines: theirs }];
  if (alike(theirs, base) || alike(mine, theirs)) return [{ kind: "settled", lines: mine }];
  // Neighbouring lines were changed, one by each: they can be told apart when nobody added or removed any.
  if (base.length > 1 && mine.length === base.length && theirs.length === base.length)
    return base.flatMap((line, i) => decide([line], [mine[i] as Line], [theirs[i] as Line]));
  if (base.length === 1 && mine.length === 1 && theirs.length === 1) {
    const line = withinLine(base[0] as Line, mine[0] as Line, theirs[0] as Line);
    if (line) return [{ kind: "settled", lines: [line] }];
  }
  // Both added something in the same place, such as an item at the end of a list. There is room for both.
  if (base.length === 0) return [{ kind: "settled", lines: [...theirs, ...apart(theirs, mine)] }];
  return [{ kind: "overlap", mine, theirs }];
}

/** Both changed one paragraph. That is fine when they changed different words of it. */
function withinLine(base: Line, mine: Line, theirs: Line): Line | null {
  const [from, my, their] = [words(base.text), words(mine.text), words(theirs.text)];
  const changes = (next: string[]) => diff(from, next).filter((run) => !run.same);
  const myChanges = changes(my);
  const theirChanges = changes(their);
  const touches = myChanges.some((one) =>
    theirChanges.some((other) => one.a[0] <= other.a[1] && other.a[0] <= one.a[1]),
  );
  if (touches) return null;
  const edits = [
    ...myChanges.map((run) => ({ run, words: my })),
    ...theirChanges.map((run) => ({ run, words: their })),
  ].sort((one, other) => one.run.a[0] - other.run.a[0]);
  let text = "";
  let at = 0;
  for (const edit of edits) {
    text += from.slice(at, edit.run.a[0]).join("") + edit.words.slice(...edit.run.b).join("");
    at = edit.run.a[1];
  }
  return { text: text + from.slice(at).join(""), gap: mine.gap === base.gap ? theirs.gap : mine.gap };
}
