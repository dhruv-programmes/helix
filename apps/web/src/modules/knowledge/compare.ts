import { plainText } from "@helix/contracts";
import type { Tokens } from "marked";
import { createParser } from "@/components/editor/markdown-text.ts";
import { diff, words } from "./diff.ts";
import { meaning } from "./merge.ts";

/** Two versions of a document, side by side in one text: whole paragraphs that came or went, and words that changed. */
export interface Word {
  text: string;
  change: "same" | "added" | "removed";
}
export type BlockStyle = "heading" | "item" | "quote" | "code" | "text";
export type Part =
  | { kind: "same"; blocks: string[] }
  | { kind: "added" | "removed"; block: string }
  | { kind: "changed"; style: BlockStyle; words: Word[] }
  /** The words are the same, but not how they look or where they link to. */
  | { kind: "restyled"; block: string };

interface Block {
  raw: string;
  key: string;
  style: BlockStyle | "table";
}
const parser = createParser();
const STYLES: Record<string, Block["style"]> = {
  heading: "heading",
  blockquote: "quote",
  code: "code",
  table: "table",
};

/** Paragraphs, headings and single list items, each with the empty lines after it. */
export function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  // The parser gives the line break between a list and what follows to nobody.
  const endLine = () => {
    const last = blocks.at(-1);
    if (last && !last.raw.endsWith("\n")) last.raw += "\n";
  };
  const add = (raw: string, style: Block["style"]) => {
    endLine();
    blocks.push({ raw, style, key: raw.split("\n").map(meaning).filter(Boolean).join("\n") });
  };
  for (const token of parser.lexer(markdown)) {
    const last = blocks.at(-1);
    if (token.type === "space") {
      if (last) last.raw += token.raw;
    } else if (token.type === "list") for (const item of (token as Tokens.List).items) add(item.raw, "item");
    else add(token.raw, STYLES[token.type] ?? "text");
  }
  endLine();
  return blocks;
}

export function compareTexts(before: string, after: string): Part[] {
  const from = blocksOf(before);
  const to = blocksOf(after);
  const parts: Part[] = [];
  for (const run of diff(
    from.map((block) => block.key),
    to.map((block) => block.key),
  )) {
    if (run.same) parts.push({ kind: "same", blocks: to.slice(...run.b).map((block) => block.raw) });
    else parts.push(...replaced(from.slice(...run.a), to.slice(...run.b)));
  }
  return parts;
}
export const hasChanges = (parts: readonly Part[]) => parts.some((part) => part.kind !== "same");

/** Finds which new paragraph is the old one rewritten. Order is kept, so the text still reads from top to bottom. */
const ALIKE = 0.45;
const MAX_PAIRS = 900;
function replaced(from: Block[], to: Block[]): Part[] {
  const parts: Part[] = [];
  const isSmall = from.length * to.length <= MAX_PAIRS;
  let next = 0;
  for (const old of from) {
    let best = -1;
    let score = ALIKE;
    if (isSmall)
      for (let i = next; i < to.length; i++) {
        const likeness = likenessOf(old, to[i] as Block);
        if (likeness > score) {
          score = likeness;
          best = i;
        }
      }
    if (best < 0) {
      parts.push({ kind: "removed", block: old.raw });
      continue;
    }
    for (; next < best; next++) parts.push({ kind: "added", block: (to[next] as Block).raw });
    parts.push(rewritten(old, to[best] as Block));
    next = best + 1;
  }
  for (; next < to.length; next++) parts.push({ kind: "added", block: (to[next] as Block).raw });
  return parts;
}
const read = (block: Block) =>
  block.style === "code" ? block.raw.replace(/^\s*(?:```|~~~)[^\n]*\n?/gm, "").trimEnd() : plainText(block.raw);

function likenessOf(a: Block, b: Block): number {
  // A table is read by its columns. Mixing words of two of them would be unreadable.
  if (a.style !== b.style || a.style === "table") return 0;
  const [from, to] = [words(read(a)).filter(isWord), words(read(b)).filter(isWord)];
  if (from.length + to.length === 0) return 1;
  const shared = diff(from, to).reduce((sum, run) => sum + (run.same ? run.a[1] - run.a[0] : 0), 0);
  return (2 * shared) / (from.length + to.length);
}
const isWord = (text: string) => /[\p{L}\p{N}]/u.test(text);

function rewritten(old: Block, next: Block): Part {
  const [from, to] = [words(read(old)), words(read(next))];
  const runs = diff(from, to);
  if (runs.every((run) => run.same)) return { kind: "restyled", block: next.raw };
  const result: Word[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) result.push({ text: removed, change: "removed" });
    if (added) result.push({ text: added, change: "added" });
    removed = "";
    added = "";
  };
  runs.forEach((run, i) => {
    if (!run.same) {
      removed += from.slice(...run.a).join("");
      added += to.slice(...run.b).join("");
      return;
    }
    const kept = to.slice(...run.b);
    // A space or a comma between two changed words belongs to the change.
    if (i > 0 && i < runs.length - 1 && !kept.some(isWord)) {
      removed += kept.join("");
      added += kept.join("");
      return;
    }
    flush();
    result.push({ text: kept.join(""), change: "same" });
  });
  flush();
  return { kind: "changed", style: next.style === "table" ? "text" : next.style, words: result };
}
