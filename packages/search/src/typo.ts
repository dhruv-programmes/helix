const LONGEST = 32;

/** How many edits are forgiven. Short words have too many neighbours, and a number with a typo is another number. */
export function allowedEdits(word: string): 0 | 1 | 2 {
  if (word.length < 4 || word.length > LONGEST || /\d/.test(word)) return 0;
  return word.length < 8 ? 1 : 2;
}

// Three rows are enough: a swap of two neighbours looks two rows back. Reused, since this runs thousands of times.
let current = new Uint8Array(LONGEST + 4);
let above = new Uint8Array(LONGEST + 4);
let twoAbove = new Uint8Array(LONGEST + 4);

export interface Typo {
  edits: number;
  /** How much of the target was matched. Shorter than the target when only its beginning was. */
  length: number;
}

/**
 * Compares a mistyped word with `target`, or with its beginning, since people search while they type.
 * Insertions, deletions, substitutions and swapped neighbours each count as one edit.
 */
export function matchTypo(word: string, target: string, max: number): Typo | null {
  const rows = word.length;
  const columns = Math.min(target.length, rows + max);
  if (columns < rows - max) return null;
  for (let column = 0; column <= columns; column++) above[column] = column;
  for (let row = 1; row <= rows; row++) {
    const letter = word.charCodeAt(row - 1);
    let best = row;
    current[0] = row;
    for (let column = 1; column <= columns; column++) {
      const other = target.charCodeAt(column - 1);
      let cost = above[column - 1]! + (letter === other ? 0 : 1);
      const remove = above[column]! + 1;
      const insert = current[column - 1]! + 1;
      if (remove < cost) cost = remove;
      if (insert < cost) cost = insert;
      if (
        row > 1 &&
        column > 1 &&
        letter === target.charCodeAt(column - 2) &&
        other === word.charCodeAt(row - 2) &&
        twoAbove[column - 2]! + 1 < cost
      ) {
        cost = twoAbove[column - 2]! + 1;
      }
      current[column] = cost;
      if (cost < best) best = cost;
    }
    if (best > max) return null;
    const spare = twoAbove;
    twoAbove = above;
    above = current;
    current = spare;
  }

  // `above` now holds the last row.
  const whole = columns === target.length ? above[columns]! : max + 1;
  if (whole <= max) return { edits: whole, length: target.length };
  // The beginning of a longer word is weaker evidence, so it needs five letters, the same first letter, and an ending
  // that agrees. Without that last rule "invoke" would match "invoice" for no better reason than "invo".
  if (rows < 5 || word.charCodeAt(0) !== target.charCodeAt(0)) return null;
  let found: Typo | null = null;
  for (let column = rows; column <= columns && column < target.length; column++) {
    const edits = above[column]!;
    if (edits > max || (found && edits >= found.edits)) continue;
    const last = target.charCodeAt(column - 1);
    const agrees =
      word.charCodeAt(rows - 1) === last ||
      (word.charCodeAt(rows - 2) === last && word.charCodeAt(rows - 1) === target.charCodeAt(column - 2));
    if (agrees) found = { edits, length: column };
  }
  return found;
}

/** The letters of a word as bits, the last one standing for everything else: those that occur, and those that repeat. */
export function letterMasks(word: string): [once: number, twice: number] {
  let once = 0;
  let twice = 0;
  for (let index = 0; index < word.length; index++) {
    const code = word.charCodeAt(index);
    const bit = code >= 97 && code <= 122 ? 1 << (code - 97) : 1 << 26;
    twice |= once & bit;
    once |= bit;
  }
  return [once, twice];
}

function bitCount(value: number): number {
  let bits = value - ((value >>> 1) & 0x55555555);
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return (((bits + (bits >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * The fewest edits that can turn one word into another, judging by letters alone: each edit supplies at most one
 * letter that the other word lacks. Rules out nearly every word without comparing them properly.
 */
export const fewestEdits = (once: number, twice: number, otherOnce: number, otherTwice: number) =>
  bitCount(once & ~otherOnce) + bitCount(twice & ~otherTwice);
