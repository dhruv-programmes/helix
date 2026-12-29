/*
 * Whether a diff of a test file does nothing but add whole new tests. Only then is it certain that the tests that were
 * there before still say what they said. A line at the top of the file, or a `return` inside a test, can switch all of
 * them off without removing a thing. Whatever this cannot read counts as "no": the person then gets a warning too many.
 */

/** Longer lines are not read by any pattern here, so that no text an agent writes can make reading slow. */
const MAX_LINE = 1_000;
const START = /^\s*(?:it|test)(\.each\b)?\s*(?=[(`])/;
/** Ends the whole test process, so the tests after it never run. */
const ENDS_PROCESS = /\bprocess\s*\.\s*(?:exit|abort|kill|reallyExit)\b|\bprocess\s*\[/;
const CLOSES: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Runs of lines that were added without anything between them. Null when the diff also takes lines away. */
function addedBlocks(patch: string): string[][] | null {
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) return null;
  const blocks: string[][] = [];
  let block: string[] | null = null;
  for (const line of lines.slice(start)) {
    if (line.startsWith("-")) return null;
    if (!line.startsWith("+")) {
      block = null;
      continue;
    }
    if (!block) {
      block = [];
      blocks.push(block);
    }
    block.push(line.slice(1).replace(/\r$/, ""));
  }
  return blocks;
}

/** The position after a bracketed group or template that starts at `from`, or null when that is not certain. */
function endOfGroup(text: string, from: number): number | null {
  const open: string[] = [];
  for (let i = from; i < text.length; i++) {
    const char = text[i] as string;
    if (open.at(-1) === "`") {
      if (char === "\\") i++;
      else if (char === "`") open.pop();
      else if (char === "$" && text[i + 1] === "{") {
        open.push("{");
        i++;
      }
    } else if (char === '"' || char === "'") {
      for (i++; text[i] !== char; i++) {
        if (i >= text.length || text[i] === "\n") return null;
        if (text[i] === "\\") i++;
      }
    } else if (char === "/") {
      // A division, a regular expression or JSX: telling them apart takes a real parser.
      const end = endOfComment(text, i);
      if (end === null) return null;
      i = end - 1;
    } else if (char === "`" || char === "(" || char === "[" || char === "{") open.push(char);
    else if (char in CLOSES && open.pop() !== CLOSES[char]) return null;
    if (open.length === 0) return i + 1;
  }
  return null;
}

function endOfComment(text: string, from: number): number | null {
  if (text.startsWith("//", from)) {
    const end = text.indexOf("\n", from);
    return end < 0 ? text.length : end;
  }
  const end = text.startsWith("/*", from) ? text.indexOf("*/", from + 2) : -1;
  return end < 0 ? null : end + 2;
}

/** The position of the next thing that is code, or null when a comment does not end. */
function skipBlank(text: string, from: number): number | null {
  let at = from;
  while (at < text.length) {
    if (/\s/.test(text[at] as string)) at++;
    else if (text[at] === "/") {
      const end = endOfComment(text, at);
      if (end === null) return null;
      at = end;
    } else break;
  }
  return at;
}

/** How many whole tests the text consists of, or null when there is anything else in it. */
function countWholeTests(text: string): number | null {
  let count = 0;
  let at = skipBlank(text, 0);
  while (at !== null && at < text.length) {
    const start = START.exec(text.slice(at, at + MAX_LINE));
    if (!start) return null;
    let end = endOfGroup(text, at + start[0].length);
    // it.each(rows)("name", …) has a second group. After anything else, a second call is code of its own.
    if (end !== null && start[1]) end = text[end] === "(" ? endOfGroup(text, end) : null;
    if (end === null) return null;
    count++;
    if (text[end] === ";") end++;
    else {
      // Without a semicolon, what follows on the same line or starts with an operator still belongs to the statement.
      const next = skipBlank(text, end);
      if (next === null || (next < text.length && !text.slice(end, next).includes("\n"))) return null;
    }
    at = skipBlank(text, end);
  }
  return at === null ? null : count;
}

/** True when all lines of the diff are whole new tests of JavaScript or TypeScript. */
export function addsOnlyWholeTests(patch: string | null): boolean {
  const blocks = patch === null ? null : addedBlocks(patch);
  if (!blocks) return false;
  let count = 0;
  for (const lines of blocks) {
    if (lines.some((line) => line.length > MAX_LINE || ENDS_PROCESS.test(line))) return false;
    const tests = countWholeTests(lines.join("\n"));
    if (tests === null) return false;
    count += tests;
  }
  return count > 0;
}
