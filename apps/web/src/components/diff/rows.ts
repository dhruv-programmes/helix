import type { ChangedFile } from "@helix/contracts";
import { type Hunk, type Line, type Patch, parsePatch } from "./patch.ts";
import { changedRanges, pairLines, type Range } from "./words.ts";

/** Removed lines and the added lines that took their place. */
interface Block {
  del: Line[];
  add: Line[];
  pairs?: [number, number][];
  marks?: Map<Line, readonly Range[]>;
}
export interface FileModel {
  file: ChangedFile;
  patch: Patch;
  blockOf: Map<Line, Block>;
  /** The first line of every change, to step through them. */
  changes: Set<Line>;
  lineCount: number;
  /** Digits of the largest line number. */
  digits: number;
  byOld: Map<number, Line>;
  byNew: Map<number, Line>;
}

const models = new WeakMap<ChangedFile, FileModel>();
/** Parsed once per file. Files come from a cache, so the same object means the same content. */
export function modelOf(file: ChangedFile): FileModel {
  const known = models.get(file);
  if (known) return known;
  const patch = parsePatch(file.patch ?? "");
  const model: FileModel = {
    file,
    patch,
    blockOf: new Map(),
    changes: new Set(),
    lineCount: 0,
    digits: 1,
    byOld: new Map(),
    byNew: new Map(),
  };
  let largest = 0;
  for (const { lines } of patch.hunks) {
    let block: Block | null = null;
    for (const line of lines) {
      model.lineCount++;
      largest = Math.max(largest, line.old ?? 0, line.new ?? 0);
      if (line.old !== null) model.byOld.set(line.old, line);
      if (line.new !== null) model.byNew.set(line.new, line);
      if (line.kind === "context") {
        block = null;
        continue;
      }
      if (!block) {
        block = { del: [], add: [] };
        model.changes.add(line);
      }
      block[line.kind].push(line);
      model.blockOf.set(line, block);
    }
  }
  model.digits = String(largest).length;
  models.set(file, model);
  return model;
}

const pairsOf = (block: Block) => {
  block.pairs ??= pairLines(
    block.del.map((line) => line.text),
    block.add.map((line) => line.text),
  );
  return block.pairs;
};
const NONE: readonly Range[] = [];
/** What changed inside a line. Worked out when the line is first shown, so a large file opens without waiting. */
export function marksOf(model: FileModel, line: Line): readonly Range[] {
  const block = model.blockOf.get(line);
  if (!block || block.del.length === 0 || block.add.length === 0) return NONE;
  if (!block.marks) {
    block.marks = new Map();
    for (const [i, j] of pairsOf(block)) {
      const [before, after] = [block.del[i]!, block.add[j]!];
      const ranges = changedRanges(before.text, after.text);
      if (ranges) block.marks.set(before, ranges.old).set(after, ranges.new);
    }
  }
  return block.marks.get(line) ?? NONE;
}

export type Row =
  | { type: "hunk"; key: string; hunk: Hunk }
  | { type: "line"; key: string; line: Line }
  | { type: "pair"; key: string; old: Line | null; new: Line | null }
  /** Below a changed line that ends its file without a line break. */
  | { type: "end"; key: string; line: Line };

export const lineKey = (line: Line) => (line.new === null ? `o${line.old}` : `n${line.new}`);

const stored = new WeakMap<FileModel, { unified?: Row[]; split?: Row[] }>();
export function rowsOf(model: FileModel, layout: "unified" | "split"): Row[] {
  const cache = stored.get(model) ?? {};
  stored.set(model, cache);
  cache[layout] ??= model.patch.hunks.flatMap((hunk, i) => {
    // A hunk from the first line needs no heading, and neither does a file that is all new.
    const heading: Row[] = hunk.skipped > 0 ? [{ type: "hunk", key: `h${i}`, hunk }] : [];
    return [...heading, ...(layout === "split" ? splitRows(model, hunk) : unifiedRows(hunk))];
  });
  return cache[layout];
}
const endOf = (line: Line | null): Row[] =>
  line?.noNewline && line.kind !== "context" ? [{ type: "end", key: `e${lineKey(line)}`, line }] : [];
const unifiedRows = (hunk: Hunk): Row[] =>
  hunk.lines.flatMap((line): Row[] => [{ type: "line", key: lineKey(line), line }, ...endOf(line)]);

function splitRows(model: FileModel, { lines }: Hunk): Row[] {
  const rows: Row[] = [];
  const push = (before: Line | null, after: Line | null) =>
    rows.push(
      { type: "pair", key: `p${before?.old ?? ""}:${after?.new ?? ""}`, old: before, new: after },
      ...endOf(before),
      ...endOf(after),
    );
  for (let at = 0; at < lines.length; ) {
    const line = lines[at]!;
    const block = model.blockOf.get(line);
    if (!block) {
      push(line, line);
      at++;
      continue;
    }
    // Lines that belong together share a row. What is left over between them fills up side by side.
    let [i, j] = [0, 0];
    const fill = (toI: number, toJ: number) => {
      while (i < toI || j < toJ) push(i < toI ? block.del[i++]! : null, j < toJ ? block.add[j++]! : null);
    };
    for (const [pairI, pairJ] of pairsOf(block)) {
      fill(pairI, pairJ);
      push(block.del[i++]!, block.add[j++]!);
    }
    fill(block.del.length, block.add.length);
    at += block.del.length + block.add.length;
  }
  return rows;
}

/** The version of a row's text on one side, or the only one it has. */
export const lineOf = (row: Row, side?: "old" | "new"): Line | null => {
  if (row.type === "line") return side && row.line[side] === null ? null : row.line;
  if (row.type === "pair") return side ? row[side] : (row.new ?? row.old);
  return null;
};
/**
 * Where a comment about these rows belongs: the last line, and the first line it covers on the same side. Without a
 * side given, the new version is meant unless the last row was removed.
 */
export function anchorOf(
  rows: readonly Row[],
  side?: "old" | "new",
): { side: "old" | "new"; line: number; from: number } | null {
  const last = rows.findLast((row) => lineOf(row, side));
  const line = last && lineOf(last, side);
  if (!line) return null;
  const chosen = side ?? (line.new === null ? "old" : "new");
  const numbers = rows.flatMap((row) => lineOf(row, chosen)?.[chosen] ?? []);
  return { side: chosen, line: line[chosen] as number, from: Math.min(...numbers) };
}

/** Written by a tool. People rarely read these, so they start closed. */
const GENERATED =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock)$|\.min\.(?:js|css)$|\.(?:map|snap)$/;
const LARGE = 1000;
/** Why a file starts closed, or null when it starts open. */
export function closedBecause(model: FileModel): "generated" | "large" | null {
  if (model.lineCount === 0) return null;
  if (GENERATED.test(model.file.path) && model.lineCount > 40) return "generated";
  return model.lineCount > LARGE ? "large" : null;
}
