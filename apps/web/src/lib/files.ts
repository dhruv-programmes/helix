import { type Attachment, type FileLink, MAX_FILE_BYTES } from "@helix/contracts";
import { bytes, plural } from "./format.ts";

/** How many files one text can have. */
export const MAX_FILES = 20;

/** What browsers draw and the server hands out as a picture. Anything else is a file with a name. */
const PICTURES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const isPicture = (mime: string) => PICTURES.has(mime);

/* ── Taking files from the clipboard, a drag or the disk ── */

export interface Incoming {
  files: File[];
  /** A browser hands over a folder as one unreadable file. */
  folders: string[];
}
const NOTHING: Incoming = { files: [], folders: [] };

function read(data: DataTransfer): Incoming {
  const items = [...(data.items ?? [])].filter((item) => item.kind === "file");
  // Some browsers fill only the list of files.
  if (items.length === 0) return { files: [...(data.files ?? [])], folders: [] };
  const found: Incoming = { files: [], folders: [] };
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile();
    if (entry?.isDirectory) found.folders.push(entry.name);
    else if (file) found.files.push(file);
  }
  return found;
}

/** The files of a drop. */
export const droppedFiles = (data: DataTransfer | null): Incoming => (data ? read(data) : NOTHING);

/**
 * The files of a paste. Programs often put several versions of one thing on the clipboard: Excel and Word add a picture
 * of the cells or the sentence that was copied. Then the words are what somebody wants to paste.
 */
export function pastedFiles(data: DataTransfer | null, now = new Date()): Incoming {
  if (!data) return NOTHING;
  const { files, folders } = read(data);
  if (files.length + folders.length === 0) return NOTHING;
  const text = data.getData("text/plain").trim();
  const html = data.getData("text/html");
  if (text && !isAbout(files, folders, text, html) && !isOnlyPicture(html)) return NOTHING;
  return { files: files.map((file, i) => named(file, now, files.length > 1 ? i + 1 : 0)), folders };
}
/** A Mac puts the names of copied files next to them, and some browsers the address of a copied picture. */
function isAbout(files: File[], folders: string[], text: string, html: string): boolean {
  const names = [...files.map((file) => file.name), ...folders];
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (lines.every((line) => names.some((name) => line === name || line.endsWith(`/${name}`)))) return true;
  // With more than that it is a copied cell or sentence that happens to be an address.
  return (
    !html && lines.length === 1 && /^(https?|file|data|blob):\S+$/i.test(text) && files.every((f) => isPicture(f.type))
  );
}
function isOnlyPicture(html: string): boolean {
  if (!html) return false;
  const { body } = new DOMParser().parseFromString(html, "text/html");
  return body.textContent?.trim() === "" && body.querySelector("img") !== null;
}
/** Every screenshot on a clipboard is called "image.png". The time tells them apart. */
function named(file: File, now: Date, number: number): File {
  const [, ending] = /^image\.(\w+)$/i.exec(file.name) ?? [];
  if (!ending) return file;
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join("");
  const name = `image-${day}-${time}${number ? `-${number}` : ""}.${ending.toLowerCase()}`;
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/**
 * Sent to the element of an editor that keeps files in its text. With files it adds them, without it asks for some.
 */
export const ATTACH_EVENT = "helix:attach";
export const giveToEditor = (editor: Element, incoming: Incoming | null) =>
  editor.dispatchEvent(new CustomEvent(ATTACH_EVENT, { detail: incoming }));

let isChoosing = false;
/** While the browser's window for choosing files is open, leaving a field is not finishing with it. */
export const isChoosingFiles = () => isChoosing;
/** Asks for files. Resolves with none when somebody changes their mind. */
export function chooseFiles(): Promise<Incoming> {
  return new Promise((resolve) => {
    const field = document.createElement("input");
    field.type = "file";
    field.multiple = true;
    field.hidden = true;
    isChoosing = true;
    const done = () => {
      isChoosing = false;
      field.remove();
      resolve({ files: [...(field.files ?? [])], folders: [] });
    };
    field.addEventListener("change", done);
    field.addEventListener("cancel", done);
    // Safari opens nothing for a field that is not on the page.
    document.body.append(field);
    field.click();
  });
}

/** Sorts out what cannot be attached, and says why in words for a message. */
export function acceptable({ files, folders }: Incoming, room = MAX_FILES): { files: File[]; problem: string | null } {
  const problems: string[] = [];
  const limit = bytes(MAX_FILE_BYTES).replace(".0", "");
  if (folders.length > 0)
    problems.push(`${list(folders)} ${folders.length === 1 ? "is a folder" : "are folders"}. Zip it first.`);
  const big = files.filter((file) => file.size > MAX_FILE_BYTES);
  for (const file of big) problems.push(`${file.name} is ${bytes(file.size)}. The limit is ${limit}.`);
  const empty = files.filter((file) => file.size === 0);
  if (empty.length > 0) problems.push(`${list(empty.map((f) => f.name))} ${empty.length === 1 ? "is" : "are"} empty.`);
  const good = files.filter((file) => !big.includes(file) && !empty.includes(file));
  if (good.length > room) problems.push(`Only ${plural(MAX_FILES, "file")} fit in one text.`);
  return { files: good.slice(0, Math.max(0, room)), problem: problems.length > 0 ? problems.join(" ") : null };
}
const list = (names: string[]) =>
  names.length <= 2 ? names.join(" and ") : `${names[0]} and ${names.length - 1} more`;

/* ── Files in a text ── */

export function linkTo(file: Attachment): FileLink {
  const isImage = isPicture(file.mime) && file.width !== null;
  const size = bytes(file.size);
  return {
    id: file.id,
    name: file.filename,
    isImage,
    note: isImage ? `${file.width} × ${file.height}, ${size}` : size,
  };
}
/** Read back from the note, so that a picture has its place on the page before it has loaded. */
export function sizeIn(note: string | null | undefined): { width: number; height: number } | null {
  const [, width, height] = /^(\d{1,5}) × (\d{1,5})\b/.exec(note ?? "") ?? [];
  return Number(width) > 0 && Number(height) > 0 ? { width: Number(width), height: Number(height) } : null;
}

/** "PDF" for "report.pdf". Empty for a name without an ending. */
export const endingOf = (name: string) => /[^.]\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toUpperCase() ?? "";
