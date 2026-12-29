import { plainText } from "@helix/contracts";
import type { Token, Tokens } from "marked";
import { createParser } from "@/components/editor/markdown-text.ts";

export interface Heading {
  text: string;
  depth: number;
  /** For the address: "/knowledge/doc_…#what-we-refund". */
  slug: string;
}
const parser = createParser();

/**
 * Every heading in the order it appears on screen, also inside quotes and lists, so the nth one here is the nth
 * heading element. It uses the parser the editor uses, or the two would disagree about what a heading is.
 */
export function headingsOf(markdown: string): Heading[] {
  if (!/^[\s>*+\-\d.)]*#|^\s*(?:=+|-+)\s*$/m.test(markdown)) return [];
  const headings: Heading[] = [];
  const taken = new Map<string, number>();
  parser.walkTokens(parser.lexer(markdown), (token: Token) => {
    if (token.type !== "heading") return;
    const { text, depth } = token as Tokens.Heading;
    const shown = plainText(text);
    const slug = slugOf(shown);
    const used = taken.get(slug) ?? 0;
    taken.set(slug, used + 1);
    headings.push({ text: shown, depth, slug: used > 0 ? `${slug}-${used + 1}` : slug });
  });
  return headings;
}
const slugOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "section";

/** How far each heading is indented, counted from the highest level that is used. */
export function indentsOf(headings: readonly Pick<Heading, "depth">[]): number[] {
  const depths = [...new Set(headings.map((heading) => heading.depth))].sort((a, b) => a - b);
  return headings.map((heading) => Math.min(2, depths.indexOf(heading.depth)));
}
