/** Finds what changed inside a line, so a renamed variable stands out from the forty characters around it. */
export type Range = readonly [start: number, end: number];

const TOKEN = /[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu;
const tokensOf = (text: string) => text.match(TOKEN) ?? [];
const isSpace = (token: string) => token.trim() === "";

/** Comparing every word with every other gets slow on minified code, where the result says nothing anyway. */
const MAX_CELLS = 40_000;
/** Below this the two lines have little to do with each other, and marks would only be confetti. */
const ALIKE = 0.4;

function weights(tokens: readonly string[]): { counts: Map<string, number>; total: number } {
  const counts = new Map<string, number>();
  let total = 0;
  for (const token of tokens) {
    if (isSpace(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
    total += token.length;
  }
  return { counts, total };
}
/** From 0 to 1: how much of two lines is the same words, wherever they stand. */
function alike(a: ReturnType<typeof weights>, b: ReturnType<typeof weights>): number {
  if (a.total + b.total === 0) return 1;
  let shared = 0;
  for (const [token, count] of a.counts) shared += Math.min(count, b.counts.get(token) ?? 0) * token.length;
  return (2 * shared) / (a.total + b.total);
}

/** Which removed line became which added line, in order. Lines without a counterpart are left out. */
export function pairLines(removed: readonly string[], added: readonly string[]): [number, number][] {
  const [n, m] = [removed.length, added.length];
  if (n === 0 || m === 0) return [];
  const a = removed.map((text) => weights(tokensOf(text)));
  const b = added.map((text) => weights(tokensOf(text)));
  const score = (i: number, j: number) => {
    const value = alike(a[i]!, b[j]!);
    return value >= ALIKE ? value : 0;
  };
  // A long block was mostly rewritten. Comparing line by line in place is enough there.
  if (n * m > 1600)
    return Array.from({ length: Math.min(n, m) }, (_, i): [number, number] => [i, i]).filter(
      ([i, j]) => score(i, j) > 0,
    );
  // The best total likeness without crossing pairs.
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const scores = Array.from({ length: n }, () => new Float64Array(m));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const value = score(i, j);
      scores[i]![j] = value;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, value > 0 ? value + best[i + 1]![j + 1]! : 0);
    }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const value = scores[i]![j]!;
    if (value > 0 && best[i]![j] === value + best[i + 1]![j + 1]!) pairs.push([i++, j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** The parts of two versions of a line that differ. Null when the lines are too different for that to help. */
export function changedRanges(before: string, after: string): { old: Range[]; new: Range[] } | null {
  if (before === after) return { old: [], new: [] };
  const [a, b] = [tokensOf(before), tokensOf(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const keptA = a.map((_, i) => i < start || i >= endA);
  const keptB = b.map((_, i) => i < start || i >= endB);
  const [n, m] = [endA - start, endB - start];
  if (n > 0 && m > 0 && n * m <= MAX_CELLS) {
    const width = m + 1;
    const length = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        length[i * width + j] =
          a[start + i] === b[start + j]
            ? length[(i + 1) * width + j + 1]! + 1
            : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[start + i] === b[start + j]) {
        keptA[start + i++] = true;
        keptB[start + j++] = true;
      } else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i++;
      else j++;
    }
  }
  const size = (tokens: readonly string[], kept?: readonly boolean[]) =>
    tokens.reduce((sum, token, i) => sum + (isSpace(token) || (kept && !kept[i]) ? 0 : token.length), 0);
  const total = size(a) + size(b);
  if (total > 0 && (size(a, keptA) + size(b, keptB)) / total < ALIKE) return null;
  const ranges = { old: rangesOf(a, keptA), new: rangesOf(b, keptB) };
  // Indentation that changed along with the words says nothing by itself. Alone it is the whole change.
  if (before.trimStart() === after.trimStart()) return ranges;
  return { old: withoutIndent(before, ranges.old), new: withoutIndent(after, ranges.new) };
}
function withoutIndent(text: string, ranges: readonly Range[]): Range[] {
  const indent = text.length - text.trimStart().length;
  return ranges.flatMap(([start, end]): Range[] => (end <= indent ? [] : [[Math.max(start, indent), end]]));
}

/** Joins neighbours, also across a space: "two words" reads better as one mark than as two. */
function rangesOf(tokens: readonly string[], kept: readonly boolean[]): Range[] {
  const ranges: [number, number][] = [];
  let at = 0;
  let gap = "";
  tokens.forEach((token, i) => {
    const end = at + token.length;
    if (kept[i]) gap += token;
    else {
      const last = ranges.at(-1);
      if (last && isSpace(gap)) last[1] = end;
      else ranges.push([at, end]);
      gap = "";
    }
    at = end;
  });
  return ranges;
}

export interface Piece {
  text: string;
  color?: string;
  changed: boolean;
}
/** Cuts a line where its colour or its changed state changes. The text of the pieces is always the whole line. */
export function pieces(
  text: string,
  colors: readonly { content: string; color?: string }[] | undefined,
  ranges: readonly Range[],
): Piece[] {
  const result: Piece[] = [];
  const add = (from: number, to: number, color: string | undefined) => {
    for (let at = from; at < to; ) {
      const inside = ranges.find(([start, end]) => at >= start && at < end);
      const next = inside ? inside[1] : Math.min(to, ...ranges.flatMap(([start]) => (start > at ? [start] : [])));
      const end = Math.min(to, next);
      result.push({ text: text.slice(at, end), changed: Boolean(inside), ...(color ? { color } : {}) });
      at = end;
    }
  };
  let at = 0;
  for (const token of colors ?? []) {
    // Colours belong to a text that was read separately. If they ever disagree, the line itself is right.
    if (!text.startsWith(token.content, at)) break;
    add(at, at + token.content.length, token.color);
    at += token.content.length;
  }
  add(at, text.length, undefined);
  return result;
}
