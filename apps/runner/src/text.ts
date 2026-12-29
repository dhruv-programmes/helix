import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

const MAX_LINE = 4 * 1024 * 1024;

/** Shortens to `max` characters and shows that it did. */
export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export const firstLine = (text: string, max = 200): string => clip(text.trim().split("\n", 1)[0]?.trim() ?? "", max);

/** Drops what Postgres refuses: NUL, and half of a surrogate pair, which cutting a string can leave behind. */
export const wellFormed = (text: string): string => Buffer.from(text.replaceAll("\0", ""), "utf8").toString("utf8");

/** Text a program printed, without colour codes. */
export const storable = (text: string): string => wellFormed(stripVTControlCharacters(text));

/** A line as a terminal would show it in the end: progress bars redraw themselves after a carriage return. */
export const settledLine = (line: string): string => line.replace(/\r+$/, "").replace(/^.*\r/s, "");

export function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [change(key), mapStrings(item, change)]));
}

/** Keeps the beginning and the end of a stream in bounded memory, and says how much is missing in between. */
export class CappedText {
  private head = "";
  private tail = "";
  private dropped = 0;

  constructor(
    private readonly headLimit: number,
    private readonly tailLimit: number,
  ) {}

  push(text: string): void {
    const room = this.headLimit - this.head.length;
    this.head += text.slice(0, Math.max(0, room));
    this.tail += text.slice(Math.max(0, room));
    // Trimming at twice the limit keeps appends cheap.
    if (this.tail.length > this.tailLimit * 2) this.trim();
  }

  private trim(): void {
    const excess = this.tail.length - this.tailLimit;
    if (excess <= 0) return;
    this.dropped += excess;
    this.tail = this.tail.slice(excess);
  }

  toString(): string {
    this.trim();
    const gap = this.dropped > 0 ? `\n[HELIX left out ${this.dropped} characters here]\n` : "";
    return this.head + gap + this.tail;
  }
}

export const capped = (text: string, max: number): string => {
  const cap = new CappedText(Math.floor(max / 4), Math.ceil((max * 3) / 4));
  cap.push(text);
  return cap.toString();
};

/**
 * Splits a byte stream into lines, keeping carriage returns. A line too long to hold is replaced by a note
 * instead of growing without bound, and `skipped` says how long it was.
 */
export class LineReader {
  private readonly decoder = new StringDecoder("utf8");
  private rest = "";
  private skipped = 0;

  constructor(
    private readonly onLine: (line: string, skipped: number) => void,
    private readonly maxLine = MAX_LINE,
  ) {}

  push(chunk: Buffer): void {
    this.take(this.decoder.write(chunk));
  }

  end(): void {
    this.take(this.decoder.end());
    if (this.rest !== "" || this.skipped > 0) this.emit();
  }

  private take(text: string): void {
    let start = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", start)) {
      this.append(text.slice(start, at));
      this.emit();
      start = at + 1;
    }
    this.append(text.slice(start));
  }

  private append(text: string): void {
    if (this.skipped > 0 || this.rest.length + text.length > this.maxLine) {
      this.skipped += this.rest.length + text.length;
      this.rest = "";
    } else this.rest += text;
  }

  private emit(): void {
    const { rest, skipped } = this;
    this.rest = "";
    this.skipped = 0;
    this.onLine(skipped > 0 ? `[HELIX left out a line of ${skipped} characters]` : rest, skipped);
  }
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
