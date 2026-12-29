/**
 * How tall a line is, worked out from its text. The code font gives every character the same width, so the height of a
 * wrapped line is known without drawing it, and a change of ten thousand lines scrolls without measuring anything.
 */
export const LINE_HEIGHT = 20;
/** The bar with the name of a file, which stays in view while its lines scroll by. */
export const HEADER_HEIGHT = 36;
export const HUNK_HEIGHT = 26;
export const TAB_SIZE = 4;
/** Longer lines are cut, with a button to show the rest. They are almost always minified or generated. */
export const LONG_LINE = 2000;

/** Space for the sign, and air on both sides of the code. */
const CODE_LEFT = 22;
const CODE_RIGHT = 10;

export interface Geometry {
  /** One column of line numbers. */
  gutter: number;
  /** The unified layout has room for both numbers. */
  bothNumbers: boolean;
  /** Characters that fit on one line. */
  columns: number;
}
export function geometry(width: number, char: number, digits: number, layout: "unified" | "split"): Geometry {
  const gutter = Math.ceil(Math.max(2, digits) * char) + 16;
  const bothNumbers = layout === "unified" && width >= 560;
  const available = layout === "split" ? (width - 1) / 2 - gutter : width - gutter * (bothNumbers ? 2 : 1);
  return {
    gutter,
    bothNumbers,
    columns: Math.max(8, Math.floor((available - CODE_LEFT - CODE_RIGHT) / char + 0.001)),
  };
}

const PLAIN = /^[\x20-\x7e]*$/;
const LEADING_TABS = /^\t+[\x20-\x7e]*$/;
/**
 * Lines a text takes, and whether that is certain. A tab in the middle or a character from another font can only be
 * estimated, so those rows are measured once they are on screen.
 */
export function wrap(text: string, columns: number): { lines: number; certain: boolean } {
  const shown = text.endsWith("\r") ? text.slice(0, -1) : text;
  if (shown.length > LONG_LINE) return { lines: Math.ceil(LONG_LINE / columns) + 1, certain: false };
  if (PLAIN.test(shown)) return { lines: Math.max(1, Math.ceil(shown.length / columns)), certain: true };
  let width = 0;
  for (const character of shown) {
    if (character === "\t") width += TAB_SIZE - (width % TAB_SIZE);
    else width += character > "\u2e7f" ? 2 : 1;
  }
  const lines = Math.max(1, Math.ceil(width / columns));
  return { lines, certain: lines === 1 && (LEADING_TABS.test(shown) || width * 1.5 < columns) };
}
