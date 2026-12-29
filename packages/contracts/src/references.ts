import { OBJECT_TYPES, type ObjectType } from "./enums.ts";

/**
 * References inside markdown.
 *   [HEL-42](helix:issue/iss_…)   any object, with a readable label for people and agents
 *   [@Maya](helix:user/usr_…)     a mention: notifies that person
 *   HEL-42                        a bare identifier also counts as a reference
 */
export interface ObjectRef {
  type: ObjectType;
  id: string;
}

const LINK = /\[([^\]\n]{1,300})\]\(helix:([a-z_]+)\/([a-z]{3}_[0-9a-z]{22})\)/g;
const IDENTIFIER = /(?<![\w/-])([A-Z][A-Z0-9]{1,5}-[1-9][0-9]{0,8})(?![\w-])/g;
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

const isObjectType = (value: string): value is ObjectType => (OBJECT_TYPES as readonly string[]).includes(value);

export function formatReference(ref: ObjectRef, label: string): string {
  return `[${label.replace(/[[\]\n]/g, " ").trim()}](helix:${ref.type}/${ref.id})`;
}

/** Explicit references and bare identifiers, each once. Code spans and blocks are ignored. */
export function parseReferences(markdown: string): { refs: ObjectRef[]; identifiers: string[] } {
  const text = markdown.replace(CODE, " ");
  const refs = new Map<string, ObjectRef>();
  for (const match of text.matchAll(LINK)) {
    const [, , type, id] = match;
    if (type && id && isObjectType(type)) refs.set(`${type}/${id}`, { type, id });
  }
  const identifiers = new Set<string>();
  for (const match of text.replace(LINK, " ").matchAll(IDENTIFIER)) if (match[1]) identifiers.add(match[1]);
  return { refs: [...refs.values()], identifiers: [...identifiers] };
}

/**
 * Keeps text that customers and agents wrote from mentioning people, or mentioning and closing issues, once it is on
 * GitHub. An invisible space breaks the pattern, so it still reads the same.
 */
export const inert = (text: string): string =>
  text
    .replace(/([@#])(?=\w)/g, "$1\u200b")
    .replace(/\bGH-(?=\d)/gi, "$&\u200b")
    .replace(/\/(?:issues|pull|discussions)\/(?=\d)/gi, "$&\u200b");

/** Readable text for search, previews and notifications. Not a full markdown parser. */
export function plainText(markdown: string): string {
  return (
    markdown
      .replace(/```[^\n]*\n?/g, "")
      // Lines across the page, before their signs pass for a list or emphasis. The pattern stays within one line: one
      // that runs over line breaks reads a text full of them again from each one.
      .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, "")
      // With limits, or a text full of brackets would take seconds.
      .replace(/!?\[([^\]]{0,500})\]\([^)]{0,2000}\)/g, "$1")
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/(^|\W)[*_](\S(?:.{0,500}?\S)?)[*_](?=\W|$)/g, "$1$2")
      .replace(/\|/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{2,}/g, "\n")
      .trim()
  );
}

/** Markup takes room too, so more is read than is shown, but never all of a long text. */
const readFor = (max: number) => Math.max(5_000, max * 10);

export function excerpt(markdown: string, max = 240): string {
  const start = markdown.trimStart();
  const read = start.slice(0, readFor(max));
  const text = plainText(read).replace(/\s+/g, " ");
  if (text === "" || (text.length <= max && read.length === start.length)) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
