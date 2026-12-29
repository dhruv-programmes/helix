/** A stretch of two sequences that is either the same in both, or replaced. Ranges are [start, end). */
export interface Run {
  same: boolean;
  a: readonly [number, number];
  b: readonly [number, number];
}

/** Beyond this many differences the middle counts as rewritten. Finding the smallest edit would take too long. */
const MAX_EDITS = 1000;

/** The shortest way from one sequence to another (Myers), as alternating runs. */
export function diff(a: readonly string[], b: readonly string[]): Run[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const runs: Run[] = [];
  const add = (same: boolean, a0: number, a1: number, b0: number, b1: number) => {
    if (a0 === a1 && b0 === b1) return;
    const last = runs.at(-1);
    if (last?.same === same) runs[runs.length - 1] = { same, a: [last.a[0], a1], b: [last.b[0], b1] };
    else runs.push({ same, a: [a0, a1], b: [b0, b1] });
  };
  add(true, 0, start, 0, start);
  for (const [same, a0, a1, b0, b1] of middle(a, b, start, endA, endB)) add(same, a0, a1, b0, b1);
  add(true, endA, a.length, endB, b.length);
  return runs;
}

type Step = [same: boolean, a0: number, a1: number, b0: number, b1: number];

function middle(a: readonly string[], b: readonly string[], start: number, endA: number, endB: number): Step[] {
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return [[false, start, endA, start, endB]];
  const limit = Math.min(MAX_EDITS, n + m);
  // reach[k + d] is how far along `a` the best path on diagonal k gets with d edits.
  const trace: Int32Array[] = [];
  let previous = new Int32Array([0]);
  for (let d = 0; d <= limit; d++) {
    const reach = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      const fromLeft = k > -d ? (previous[k - 1 + d - 1] ?? -1) : -1;
      const fromAbove = k < d ? (previous[k + 1 + d - 1] ?? -1) : -1;
      let x = d === 0 ? 0 : k === -d || (k !== d && fromLeft < fromAbove) ? fromAbove : fromLeft + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      reach[k + d] = x;
      if (x >= n && y >= m) {
        trace.push(reach);
        return walkBack(trace, n, m, start);
      }
    }
    trace.push(reach);
    previous = reach;
  }
  return [[false, start, endA, start, endB]];
}

function walkBack(trace: Int32Array[], n: number, m: number, start: number): Step[] {
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const previous = trace[d - 1] as Int32Array;
    const k = x - y;
    const at = (diagonal: number) => (Math.abs(diagonal) <= d - 1 ? (previous[diagonal + d - 1] ?? -1) : -1);
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const fromX = down ? at(k + 1) : at(k - 1);
    const fromY = fromX - (down ? k + 1 : k - 1);
    const afterX = down ? fromX : fromX + 1;
    const afterY = down ? fromY + 1 : fromY;
    if (x > afterX) steps.push([true, start + afterX, start + x, start + afterY, start + y]);
    steps.push([false, start + fromX, start + afterX, start + fromY, start + afterY]);
    x = fromX;
    y = fromY;
  }
  if (x > 0) steps.push([true, start, start + x, start, start + y]);
  return steps.reverse();
}

/** Words with the space after them, so joining them gives the text back. */
export const words = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
