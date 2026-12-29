/**
 * Files inside markdown. They read as ordinary markdown everywhere else:
 *   ![login.png](/api/v1/files/att_… "1280 × 720, 182 KB")   a picture
 *   [trace.har](/api/v1/files/att_… "2.1 MB")                any other file
 * A file is uploaded while somebody is still writing. It belongs to the text as soon as a text that names it is saved.
 */
export interface FileLink {
  id: string;
  name: string;
  isImage: boolean;
  /** For people: the size, and for a picture its width and height before that. */
  note: string;
}

/** What people may attach to anything they write. The widget has its own limit. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** How long a file waits for the text it was uploaded for. */
export const UNUSED_FILE_DAYS = 7;

/** Labels have a limit, or a text full of brackets would keep the search busy for seconds. */
const MAX_LABEL = 300;
const FILE_LINK = /(!?)\[([^\]\n]{0,300})\]\(\/api\/v1\/files\/(att_[0-9a-z]{22})(?:[ \t]{1,9}"([^"\n]{0,200})")?\)/g;
const toLink = ([, mark, name = "", id = "", note = ""]: RegExpMatchArray): FileLink => ({
  id,
  name,
  isImage: mark === "!",
  note,
});

export function formatFile({ id, name, isImage, note }: FileLink): string {
  const label =
    name
      .replace(/[[\]\n\\`]/g, " ")
      .trim()
      .slice(0, MAX_LABEL) || "file";
  return `${isImage ? "!" : ""}[${label}](/api/v1/files/${id}${note ? ` "${note.replace(/["\n]/g, " ")}"` : ""})`;
}

export const fileLinks = (markdown: string): FileLink[] => [...markdown.matchAll(FILE_LINK)].map(toLink);
/** For readers who cannot follow the links. */
export const replaceFiles = (markdown: string, by: (link: FileLink) => string): string =>
  markdown.replace(FILE_LINK, (...found) => by(toLink(found as unknown as RegExpMatchArray)));

/** Takes the files off the end of a text, where `joinFiles` puts them. Files between the words stay in the text. */
export function splitFiles(markdown: string): { text: string; files: FileLink[] } {
  const lines = markdown.trimEnd().split("\n");
  const files: FileLink[] = [];
  while (lines.length > 0) {
    const line = lines.at(-1)?.trim() ?? "";
    const links = fileLinks(line);
    if (links.length === 0 || line.replace(FILE_LINK, "").trim() !== "") break;
    files.unshift(...links);
    lines.pop();
  }
  // "Look at this:" right above a file is one paragraph with it. Only a block of its own is a list of attachments.
  const isBlock = files.length === 0 || lines.length === 0 || lines.at(-1)?.trim() === "";
  return isBlock ? { text: lines.join("\n").trimEnd(), files } : { text: markdown, files: [] };
}
export function joinFiles(text: string, files: readonly FileLink[]): string {
  if (files.length === 0) return text;
  const list = files.map(formatFile).join("\n");
  return text.trim() ? `${text.trimEnd()}${endOfCode(text)}\n\n${list}` : list;
}
/** What closes a block of code that was left open, and would swallow everything below it. */
function endOfCode(text: string): string {
  let open: { indent: string; mark: string; isInList: boolean } | null = null;
  for (const line of text.split("\n")) {
    const [, indent = "", bullet = "", mark = "", rest = ""] =
      /^(\s*)((?:(?:[-*+]|\d{1,9}[.)])\s+|>\s?)*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    // A list or a quotation ends its code when it ends itself.
    if (open?.isInList && /^\S/.test(line) && !bullet && !mark) open = null;
    if (!mark) continue;
    if (!open) {
      const isInList = bullet !== "" || indent.length > 3;
      if (mark.startsWith("~") || !rest.includes("`")) open = { indent, mark, isInList };
    } else if (mark.startsWith(open.mark) && !rest.trim()) open = null;
  }
  return open && !open.isInList ? `\n${open.indent}${open.mark}` : "";
}
