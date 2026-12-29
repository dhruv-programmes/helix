import type { ChangedFile } from "@helix/contracts";
import type { Random } from "./random.ts";
import type { FileChange } from "./run-seed.ts";

const linesOf = (body: string) => body.split("\n").map((line) => (line === "" ? " " : line));

/** Turns a change as written in the seed into the unified diff git would print. */
export function toChangedFile({ path, status, hunks }: FileChange, random: Random): ChangedFile {
  const added = status === "added";
  const blobs = `${added ? "0000000" : random.hex(7)}..${random.hex(7)}`;
  let additions = 0;
  let deletions = 0;
  const body = hunks.map(([start, text]) => {
    const lines = linesOf(text);
    const plus = lines.filter((line) => line.startsWith("+")).length;
    const minus = lines.filter((line) => line.startsWith("-")).length;
    const kept = lines.length - plus - minus;
    // Earlier hunks move the lines of the new file.
    const newStart = added ? 1 : start + additions - deletions;
    additions += plus;
    deletions += minus;
    return [`@@ -${start},${kept + minus} +${newStart},${kept + plus} @@`, ...lines].join("\n");
  });
  const patch = [
    `diff --git a/${path} b/${path}`,
    ...(added ? ["new file mode 100644", `index ${blobs}`] : [`index ${blobs} 100644`]),
    `--- ${added ? "/dev/null" : `a/${path}`}`,
    `+++ b/${path}`,
    ...body,
    "",
  ].join("\n");
  return {
    path,
    oldPath: null,
    status,
    additions,
    deletions,
    binary: false,
    isTest: false,
    outOfScope: false,
    patch,
    truncated: false,
  };
}

/** The number a line has in the new version of the file. */
export function newLineNumber(patch: string, wanted: string): number {
  let number = 0;
  for (const line of patch.split("\n")) {
    const start = /^@@ -\d+,\d+ \+(\d+),/.exec(line)?.[1];
    if (start) number = Number(start);
    else if (number > 0 && !line.startsWith("-")) {
      if (line.slice(1) === wanted) return number;
      number++;
    }
  }
  throw new Error(`The diff has no line "${wanted}"`);
}
