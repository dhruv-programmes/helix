import type { ChangedFile } from "@helix/contracts";

/*
 * Whether a change to pyproject.toml or package.json touches the settings of a tool, and not only dependencies. A line
 * there can leave out tests without touching one. A diff shows a few lines around a change, so the section is often not
 * in it: then this says yes, except for a line that can only be a dependency.
 */

/** Longer lines are not read by any pattern here, so that no text an agent writes can make reading slow. */
const MAX_LINE = 500;

/** What one side of the diff shows: its lines in order, and which of them are new to that side. */
interface Hunk {
  isStart: boolean;
  lines: { text: string; isChanged: boolean }[];
}

function hunksOf(patch: string, sign: "+" | "-"): Hunk[] {
  const hunks: Hunk[] = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) hunks.push({ isStart: /^@@ -[01](?:,\d+)? \+[01](?:,\d+)? @@/.test(line), lines: [] });
    else if (line.startsWith(sign) || line.startsWith(" "))
      hunks.at(-1)?.lines.push({ text: line.slice(1).trimEnd(), isChanged: line.startsWith(sign) });
  }
  return hunks;
}

const TOML_SECTION = /^\s*\[{1,2}\s*([A-Za-z0-9_-][^\]]*?)\s*\]{1,2}\s*(?:#.*)?$/;
const TOML_DEPENDENCIES = /^tool\.(?:[^"']*[.-])?(?:dependencies|sources)\b/;
/** "requests>=2.0", */
const PYTHON_DEPENDENCY = /^\s*["'][A-Za-z0-9][\w.-]*(?:\[[\w,.-]*\])?\s*(?:[<>=!]=|[<>]|~=)[^"']*["'],?$/;

function touchesTomlTool({ isStart, lines }: Hunk): boolean {
  // Null while the diff has not shown it. Above the first section there are no settings of tools.
  let section: string | null = isStart ? "" : null;
  const isTool = () => section === null || (section.startsWith("tool.") && !TOML_DEPENDENCIES.test(section));
  for (const { text, isChanged } of lines) {
    if (text.length > MAX_LINE) {
      if (isChanged) return true;
      continue;
    }
    const header = TOML_SECTION.exec(text)?.[1];
    // A section that starts in the middle of another takes over the lines below it.
    if (header !== undefined && isChanged && isTool()) return true;
    if (header !== undefined) section = header;
    if (!isChanged || /^\s*(?:#.*)?$/.test(text)) continue;
    if (isTool() && !(section === null && PYTHON_DEPENDENCY.test(text))) return true;
  }
  return false;
}

const TOOLS =
  "jest|vitest|mocha|jasmine|ava|tap|nyc|c8|eslintConfig|eslintIgnore|prettier|stylelint|babel|xo|standard|lint-staged|wireit|nx";
const TOOL_KEY = new RegExp(`^(?:${TOOLS})$`);
const TOOL_BLOCK = new RegExp(`"(?:${TOOLS})"\\s*:\\s*[{[]`);
const OTHER_KEY =
  /^(?:scripts|(?:dev|peer|optional|bundled?)?dependencies(?:Meta)?|overrides|resolutions|engines|files|keywords|repository|bugs|author|contributors|exports|imports|bin|workspaces|publishConfig)$/i;
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;
/** "left-pad": "^1.3.0", */
const NODE_DEPENDENCY = /^\s*"[^"]+"\s*:\s*"[~^]?\d+\.\d+\.\d+[\w.+-]*",?$/;

function touchesJsonTool({ isStart, lines }: Hunk): boolean {
  // The keys around the current line, as far as the diff has shown them.
  const around: string[] = [];
  for (const { text, isChanged } of lines) {
    if (text.length > MAX_LINE) {
      if (isChanged) return true;
      continue;
    }
    let key = /^\s*"([^"]+)"\s*:/.exec(text)?.[1] ?? "";
    if (isChanged && /[^\s{}[\],]/.test(text)) {
      if (TOOL_BLOCK.test(text) || around.some((each) => TOOL_KEY.test(each))) return true;
      if (!around.some((each) => OTHER_KEY.test(each)) && !OTHER_KEY.test(key)) {
        if (isStart ? TOOL_KEY.test(key) : !NODE_DEPENDENCY.test(text)) return true;
      }
    }
    for (const char of text.replace(JSON_STRING, "")) {
      if (char === "{" || char === "[") {
        around.push(key);
        key = "";
      } else if (char === "}" || char === "]") around.pop();
    }
  }
  return false;
}

export function changesToolSettings({ path, oldPath, patch, status }: ChangedFile): boolean {
  const name = [path, oldPath ?? ""].map((each) => each.slice(each.lastIndexOf("/") + 1));
  const touches = name.includes("pyproject.toml")
    ? touchesTomlTool
    : name.includes("package.json")
      ? touchesJsonTool
      : null;
  if (!touches) return false;
  if (patch === null || status === "renamed") return true;
  return (["+", "-"] as const).some((sign) => hunksOf(patch, sign).some(touches));
}
