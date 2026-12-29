/** Reads the unified difference of one file, as git and GitHub write it. */
export type LineKind = "context" | "add" | "del";
export interface Line {
  kind: LineKind;
  /** Without the sign in front. A carriage return at the end is kept, because it can be the whole difference. */
  text: string;
  old: number | null;
  new: number | null;
  /** The file ends here without a line break. */
  noNewline?: true;
}
export interface Hunk {
  lines: Line[];
  /** Unchanged lines between the previous hunk, or the top of the file, and this one. */
  skipped: number;
  /** The function or heading git names after the numbers. */
  section: string;
}
export interface Patch {
  hunks: Hunk[];
  /** The text stops before the last hunk is complete. */
  cut: boolean;
  binary: boolean;
  mode: { from: string; to: string } | null;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

export function parsePatch(patch: string): Patch {
  const result: Patch = { hunks: [], cut: false, binary: false, mode: null };
  const source = patch.split("\n");
  // What split() leaves after the last line break is not a line.
  if (source.at(-1) === "") source.pop();
  let hunk: Hunk | null = null;
  let [oldAt, newAt, oldLeft, newLeft, oldEnd] = [0, 0, 0, 0, 0];
  let oldMode = "";
  for (const text of source) {
    if (hunk && text.startsWith("\\")) {
      const last = hunk.lines.at(-1);
      if (last) last.noNewline = true;
      continue;
    }
    // The numbers in the header say how long a hunk is, so a removed line such as "-- a/file" is never a header.
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const sign = text[0];
      if (sign === "+") {
        hunk.lines.push({ kind: "add", text: text.slice(1), old: null, new: newAt++ });
        newLeft--;
        continue;
      }
      if (sign === "-") {
        hunk.lines.push({ kind: "del", text: text.slice(1), old: oldAt++, new: null });
        oldLeft--;
        continue;
      }
      // Some tools strip the space of an empty unchanged line.
      if (sign === " " || text === "" || text === "\r") {
        hunk.lines.push({ kind: "context", text: sign === " " ? text.slice(1) : text, old: oldAt++, new: newAt++ });
        oldLeft--;
        newLeft--;
        continue;
      }
      result.cut = true;
    }
    const header = HUNK.exec(text.replace(/\r$/, ""));
    if (header) {
      const [oldStart, oldLines, newStart, newLines] = [1, 2, 3, 4].map((i) => Number(header[i] ?? 1)) as [
        number,
        number,
        number,
        number,
      ];
      // An empty side names the line before it.
      oldAt = oldLines === 0 ? oldStart + 1 : oldStart;
      newAt = newLines === 0 ? newStart + 1 : newStart;
      [oldLeft, newLeft] = [oldLines, newLines];
      hunk = { lines: [], skipped: Math.max(0, oldAt - 1 - oldEnd), section: header[5] ?? "" };
      oldEnd = oldAt + oldLines - 1;
      result.hunks.push(hunk);
      continue;
    }
    if (text.startsWith("diff --git ")) {
      hunk = null;
      [oldLeft, newLeft, oldEnd] = [0, 0, 0];
    } else if (text.startsWith("old mode ")) oldMode = text.slice(9).trim();
    else if (text.startsWith("new mode ")) result.mode = { from: oldMode, to: text.slice(9).trim() };
    else if (text.startsWith("Binary files ") || text.startsWith("GIT binary patch")) result.binary = true;
  }
  if (oldLeft > 0 || newLeft > 0) result.cut = true;
  return result;
}
