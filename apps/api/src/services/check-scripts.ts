import type { ChangedFile, PackageScripts, RepositoryConfig } from "@helix/contracts";

export type { PackageScripts };

/*
 * Whether a change touches what the repository's own check commands run. Then a passed check may only mean that the
 * check was changed. Commands are followed through the scripts of package.json, which the runner sends as they were
 * before the change and as they are now. A file counts when a command executes or loads it, not when it is only the
 * input of a compiler or linter. A command with a program HELIX does not know is reported as not followed.
 *
 * Known limits:
 * - Files are not opened. What a script imports or starts itself is not seen, and nothing says so.
 * - Folders and wildcards are not expanded, and settings a tool finds by itself do not count as scripts.
 *   `config_changed` is raised for those that have a usual name.
 * - What task runners such as make or turbo do is not read. Their commands are reported as not followed.
 * - Behind a program HELIX does not know, reading goes on at the first word that is a known program. What the unknown
 *   program itself does is not reported then.
 *
 * Scripts, paths and patches come from a repository an agent has written in, so every step here is bounded.
 */

export type CheckCommands = Pick<
  RepositoryConfig,
  "setupCommand" | "testCommand" | "buildCommand" | "lintCommand" | "browserCommand"
>;

/** Files that list dependencies. Naming one, as in `pip install -r requirements.txt`, does not make it a script. */
export const DEPENDENCY_PATH =
  /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|requirements[\w.-]*\.txt|Pipfile(?:\.lock)?|pyproject\.toml|poetry\.lock|uv\.lock|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|Gemfile(?:\.lock)?|composer\.(?:json|lock)|pom\.xml|build\.gradle(?:\.kts)?|gradle\.lockfile|[^/]+\.csproj|packages\.lock\.json|mix\.(?:exs|lock)|pubspec\.(?:yaml|lock)|Package\.(?:swift|resolved))$/;
const setOf = (words: string) => new Set(words.split(" "));
/** Execute the first file they are given. */
const INTERPRETERS = setOf(
  "bash sh zsh dash ksh source . node nodejs deno bun tsx ts-node ts-node-esm ts-node-dev vite-node babel-node nodemon zx esno jiti python python3 py ruby perl php pwsh powershell cmd",
);
const SHELLS = setOf("bash sh zsh dash ksh pwsh powershell cmd");
const PYTHON = setOf("python python3 py");
const PACKAGE_MANAGERS = setOf("npm pnpm yarn bun");
/** Start the command that follows them, after options and variables of their own. */
const WRAPPERS = setOf("cross-env cross-env-shell env corepack npx pnpx bunx uvx time nice exec command sudo");
/** Words of the shell that stand before a command. */
const KEYWORDS = setOf("! if then else elif do while until {");
/** Run what a file of their own says, which HELIX does not read. */
const TASK_RUNNERS = setOf(
  "make gmake just task rake turbo nx lerna wireit gulp grunt ant mage invoke tox nox concurrently eval xargs find",
);
/** Execute the files they are given. */
const TEST_TOOLS = setOf("vitest jest mocha ava tap jasmine playwright cypress pytest unittest rspec phpunit");
/** Read the files they are given and execute none of them. */
const FILE_TOOLS = setOf(
  "tsc vue-tsc tsup tsdown esbuild swc babel webpack rollup rolldown vite parcel ncc next astro sass postcss prettier eslint oxlint biome stylelint standard xo knip publint attw tsd size-limit husky black ruff flake8 mypy pyright pylint isort bandit pip pip3 venv build compileall go gofmt golangci-lint cargo rustfmt rustc dotnet swift javac shellcheck markdownlint",
);
/** Of tools such as these, the subcommands that execute something of the repository. */
const EXECUTES = setOf("run generate xtask script");
const UTILITIES = setOf(
  "echo printf rm rimraf mkdir cp mv ln ls cat sleep true false : exit export set unset test [ [[ ] touch chmod which pwd tee head tail grep sed sort wc diff git curl fi done } esac wait",
);
/** Install packages, and run a command after "run" or "exec". */
const ENVIRONMENTS = setOf("poetry uv pipenv pdm hatch rye bundle bundler");
const INSTALLS_ONLY = setOf("install sync lock update add config check pip --version");
/** Run the scripts that are named after them, from the same package.json. */
const SCRIPT_RUNNERS = setOf("npm-run-all npm-run-all2 run-s run-p");
/** Options of package managers and make that change the folder a command works in. */
const FOLDER_OPTIONS = setOf("-C --dir --cwd --prefix");
/** Options that pick packages of a workspace. The first group is followed by a name. */
const PICKS_PACKAGE = setOf("--filter -F --filter-prod --workspace");
const PICKS_PACKAGES = setOf("-r --recursive --workspaces -ws");
const INSTALLS = setOf("install i ci");
const RUNS_PROGRAM = setOf("exec dlx x");
/** Other subcommands of package managers that run no script. */
const NOT_SCRIPTS = setOf("add audit outdated why list ls version config cache store prune dedupe");
/** What an interpreter tries when a name has no extension, or is a folder. */
const EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx", ".json"];
const UNNAMED = ["", ...EXTENSIONS, ...EXTENSIONS.map((extension) => `/index${extension}`)];
const PYTHON_MODULE = [".py", "/__main__.py", "/__init__.py"];

/** Options that make a program load the file they name. */
const LOADS_FILE =
  /^(?:-[crf]|--file|--(?:[\w-]{1,40}-)?(?:config|configuration|require|import|preload|loader|setup|teardown|reporters?|plugins?|preset|environment|rulesdir|runner|rcfile)|--(?:global)?(?:setup|teardown)(?:files?(?:afterenv)?)?)$/i;
/** Options of interpreters after which the next word is the script, and not a value. */
const HAS_NO_VALUE =
  /^(?:-(?!\w{0,20}[rCWXIOo]$)\w{1,20}|--(?:experimental-(?!loader)|no-|enable-|allow-|trace-|throw-|strip-types|watch$|inspect)[\w-]{0,60})$/;

/** A command that names a longer path is reported as not followed. */
const MAX_PATH = 500;
const MAX_DEPTH = 10;
const MAX_COMMAND = 5_000;
/** Scripts, and the length of their commands, that are followed for one change. More is reported as not followed. */
const MAX_SCRIPTS = 1_000;
const MAX_TEXT = 100_000;

type Word = string | { operator: string };

/** Words of a command line, and the operators between commands. Quotes group words, as in every shell. */
function wordsOf(command: string): Word[] {
  const words: Word[] = [];
  // A backslash is a Windows separator here, except where it can only be escaping what follows.
  const pattern = /((?:"[^"]*"|'[^']*'|\\["' ]|[^\s"';&|()<>])+)|([()]|[;&|\n]+)/g;
  for (const [, word, operator] of command.matchAll(pattern))
    words.push(operator ? { operator } : (word ?? "").replace(/"([^"]*)"|'([^']*)'|\\(["' ])/g, "$1$2$3"));
  return words;
}

/** A path from the root of the repository, or null when it leads out of it. */
function resolve(folder: string, path: string): string | null {
  const plain = path.replaceAll("\\", "/");
  if (plain.startsWith("/") || /^[A-Za-z]:/.test(plain) || folder.length + plain.length > MAX_PATH) return null;
  // The folder was resolved before, so only what is added to it has to be read.
  let above = folder;
  const parts: string[] = [];
  for (const part of plain.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) {
      if (above === "") return null;
      above = folderOf(above);
    }
  }
  return [above, ...parts].filter(Boolean).join("/");
}

const programOf = (word: string) =>
  (word.replaceAll("\\", "/").split("/").at(-1) ?? "")
    .replace(/\.(?:exe|cmd)$/i, "")
    // npx tsx@4
    .replace(/(?<=\w)@[\w.^~-]{1,50}$/, "")
    .toLowerCase()
    .replace(/^(python|pip)[\d.]+$/, "$1");
const isVariable = (word: string) => /^\w{1,200}=/.test(word);
/** Filled in by the shell when the command runs, so nobody can tell from the text what it becomes. */
const isFilledIn = (word: string) => /[$`]|%\w{1,100}%/.test(word);

interface Script {
  /** The folder of the package.json it is in. */
  folder: string;
  name: string;
  /** Run in packages of a workspace. Any package can be meant. */
  inWorkspace: boolean;
  /** `install` runs some scripts if they exist, and is complete without them. */
  isOptional: boolean;
  /** `pnpm vitest` runs the program when there is no script of that name. */
  program: string[] | null;
}

interface Named {
  /** Files the command names, from the root of the repository. */
  paths: Set<string>;
  scripts: Script[];
  /** Something in it cannot be read off its text. */
  isUnclear: boolean;
  /** Words that may still be read. A chain of programs in front of each other has its end read again and again. */
  wordsLeft: number;
}

function namedIn(command: string, startFolder: string, named: Named, depth = 0): Named {
  if (command.length > MAX_COMMAND || depth > 3) {
    named.isUnclear = true;
    return named;
  }
  let folder = startFolder;
  // Where to go back to: at the end of ( … ), and at popd.
  const subshells: string[] = [];
  const pushed: string[] = [];
  let words: string[] = [];
  const finish = () => {
    if (words.length > 0) folder = readCommand(words, folder, pushed, named, depth);
    words = [];
  };
  for (const word of wordsOf(command)) {
    if (typeof word === "string") {
      words.push(word);
      continue;
    }
    // $(…) and its kin become part of the word before them.
    finish();
    if (word.operator === "(") subshells.push(folder);
    else if (word.operator === ")") folder = subshells.pop() ?? folder;
  }
  finish();
  return named;
}

/** Notes what one command runs, and returns the folder the next one starts in. */
function readCommand(all: string[], folder: string, pushed: string[], named: Named, depth: number): string {
  named.wordsLeft -= all.length;
  if (named.wordsLeft < 0) {
    named.isUnclear = true;
    return folder;
  }
  let start = 0;
  while (start < all.length && (KEYWORDS.has(all[start] as string) || isVariable(all[start] as string))) start++;
  let words = all.slice(start);
  while (WRAPPERS.has(programOf(words[0] ?? ""))) {
    let at = 1;
    while (at < words.length && /^-|^\w{1,200}=/.test(words[at] as string)) at += words[at] === "-u" ? 2 : 1;
    words = words.slice(at);
  }
  const [head = "", ...args] = words;
  const program = programOf(head);
  if (!program) return folder;
  if (program === "popd") return pushed.pop() ?? folder;
  if (["cd", "pushd", "set-location"].includes(program)) {
    const target = args.find((word) => !/^(?:-|\/d$)/i.test(word));
    if (program === "pushd") pushed.push(folder);
    const next = target === undefined || isFilledIn(target) ? null : resolve(folder, target);
    if (next === null) named.isUnclear = true;
    return next ?? folder;
  }

  // The folder counts for this command only, wherever the option stands.
  let here = folder;
  const rest: string[] = [];
  const takesFolder = PACKAGE_MANAGERS.has(program) || program === "make";
  for (let i = 0; i < args.length; i++) {
    const word = args[i] as string;
    const [option = "", value] = word.split(/=(.*)/s);
    if (takesFolder && FOLDER_OPTIONS.has(option)) here = resolve(folder, value ?? args[++i] ?? "") ?? here;
    else rest.push(word);
  }

  const readOn = (next: string[]) => readCommand(next, here, pushed, named, depth);
  for (const [i, word] of rest.entries()) {
    const [option = "", value] = word.split(/=(.*)/s);
    if (LOADS_FILE.test(option)) notePath(value ?? rest[i + 1] ?? "", here, named);
  }
  const verb = rest.find((word) => !word.startsWith("-")) ?? "";
  if (isFilledIn(head)) named.isUnclear = true;
  else if (PACKAGE_MANAGERS.has(program)) readPackageManager(program, rest, here, pushed, named, depth);
  else if (INTERPRETERS.has(program)) readInterpreter(program, rest, here, pushed, named, depth);
  else if (SCRIPT_RUNNERS.has(program)) {
    for (const name of rest.filter((word) => !word.startsWith("-")))
      named.scripts.push({ folder: here, name, inWorkspace: false, isOptional: false, program: null });
  } else if (TEST_TOOLS.has(program)) {
    for (const word of rest) if (!word.startsWith("-") && /[./\\]/.test(word)) notePath(word, here, named);
  } else if (program === "coverage") {
    if (verb === "run") readOn(["python", ...rest.slice(rest.indexOf(verb) + 1)]);
  } else if (ENVIRONMENTS.has(program)) {
    const at = rest.findIndex((word) => word === "run" || word === "exec");
    if (at >= 0) readOn(rest[at + 1]?.endsWith(".py") ? ["python", ...rest.slice(at + 1)] : rest.slice(at + 1));
    else if (!INSTALLS_ONLY.has(rest[0] ?? "")) named.isUnclear = true;
  } else if (FILE_TOOLS.has(program)) {
    if (EXECUTES.has(verb)) named.isUnclear = true;
  } else if (!UTILITIES.has(program)) {
    const isOwn =
      /[/\\]|\.[a-z]\w{0,4}$/i.test(head) && !/(?:^|[/\\])node_modules[/\\]/.test(head) && notePath(head, here, named);
    // A program HELIX does not know, or one of the repository, may start the command that is written behind it.
    const at = rest.findIndex(startsCommand);
    if (at >= 0) readOn(rest.slice(at));
    else if (!isOwn) named.isUnclear = true;
  }
  return folder;
}

const STARTS = [
  INTERPRETERS,
  PACKAGE_MANAGERS,
  WRAPPERS,
  TASK_RUNNERS,
  SCRIPT_RUNNERS,
  TEST_TOOLS,
  FILE_TOOLS,
  ENVIRONMENTS,
  setOf("coverage"),
];
/** A lone dot is the folder there, and "build" or "next" can be any word. */
const startsCommand = (word: string) =>
  /\.(?:sh|bash|ps1|cmd|bat)$/i.test(word) ||
  (![".", "source", "build", "next", "standard"].includes(word) && STARTS.some((set) => set.has(programOf(word))));

/** Notes a file that is executed or loaded. False when it is not one of the repository. */
function notePath(path: string, here: string, named: Named, mayBeUnnamed = false): boolean {
  if (isFilledIn(path) || here.length + path.length > MAX_PATH) named.isUnclear = true;
  const resolved = resolve(here, path);
  if (!resolved) return false;
  if (DEPENDENCY_PATH.test(resolved)) return true;
  named.paths.add(resolved);
  if (mayBeUnnamed && !/\.\w{1,5}$/.test(resolved))
    for (const ending of UNNAMED) named.paths.add(`${resolved}${ending}`);
  return true;
}

/** Code in the command itself can load any file. For a shell, -e is something else. */
const EVALUATES = /^(?:-e|-p|-pe|-c|--eval|--print)$/;

function readInterpreter(
  program: string,
  all: string[],
  here: string,
  pushed: string[],
  named: Named,
  depth: number,
): void {
  let rest = all;
  if (SHELLS.has(program)) {
    const at = rest.findIndex((word) => /^(?:-[a-z]{0,10}c|-command|\/c)$/i.test(word));
    // A shell takes one word as the command, cmd and PowerShell take everything that is left.
    const isOneWord = !["cmd", "pwsh", "powershell"].includes(program);
    if (at >= 0) {
      namedIn(isOneWord ? (rest[at + 1] ?? "") : rest.slice(at + 1).join(" "), here, named, depth + 1);
      return;
    }
  }
  if (program === "deno" || program === "tsx") {
    const verb = rest[0] ?? "";
    if (["fmt", "lint", "check", "compile", "cache", "install"].includes(verb) && program === "deno") return;
    if (["run", "test", "bench", "watch"].includes(verb)) rest = rest.slice(1);
  }
  let isTest = program === "deno" && all[0] === "test";
  let isKnown = isTest;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] as string;
    const next = rest[i + 1] ?? "";
    const [option = "", value] = word.split(/=(.*)/s);
    if (!word.startsWith("-") || word === "-") {
      isKnown = notePath(word, here, named, true) && word !== "-" ? true : isKnown;
      // node node_modules/.bin/nyc npm test
      if (/(?:^|[/\\])node_modules[/\\]/.test(word)) readCommand(rest.slice(i), here, pushed, named, depth);
      const before = rest[i - 1] ?? "";
      const mayBeValue = before.startsWith("-") && !before.includes("=") && !HAS_NO_VALUE.test(before);
      // What follows the script is given to it, and is not executed.
      if (!isTest && !mayBeValue) break;
    } else if (option === "--test") isTest = isKnown = true;
    else if (/^(?:--version|--help|-v|-V)$/.test(word)) isKnown = true;
    else if (option === "--run" && program.startsWith("node")) {
      const script = { folder: here, inWorkspace: false, isOptional: false, program: null };
      named.scripts.push({ ...script, name: value ?? next });
      return;
    } else if (!SHELLS.has(program) && (EVALUATES.test(option) || (option === "-r" && program === "php"))) {
      named.isUnclear = true;
      return;
    } else if (word === "-m" && PYTHON.has(program)) {
      const path = resolve(here, next.replaceAll(".", "/"));
      if (path) for (const ending of PYTHON_MODULE) named.paths.add(`${path}${ending}`);
      if (startsCommand(next)) readCommand(rest.slice(i + 1), here, pushed, named, depth);
      else if (!path) named.isUnclear = true;
      return;
    }
  }
  // It reads its commands from somewhere else, as in `curl … | sh`.
  if (!isKnown) named.isUnclear = true;
}

function readPackageManager(
  program: string,
  rest: string[],
  here: string,
  pushed: string[],
  named: Named,
  depth: number,
): void {
  let inWorkspace = false;
  let folder = here;
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] as string;
    // What follows belongs to the script.
    if (word === "--") {
      if (RUNS_PROGRAM.has(words[0] ?? "")) words.push(...rest.slice(i + 1));
      break;
    }
    const [option = ""] = word.split("=", 1);
    const isNpmPick = option === "-w" && program === "npm";
    if (PICKS_PACKAGE.has(option) || isNpmPick) {
      inWorkspace = true;
      if (option === word) i++;
    } else if (PICKS_PACKAGES.has(word)) inWorkspace = true;
    else if (word === "--workspace-root" || word === "-w") folder = "";
    else if (!word.startsWith("-") || RUNS_PROGRAM.has(words[0] ?? "")) words.push(word);
  }
  if (program === "yarn" && words[0] === "workspace") {
    inWorkspace = true;
    words.splice(0, 2);
  } else if (program === "yarn" && words[0] === "workspaces") {
    inWorkspace = true;
    words.splice(0, words[1] === "foreach" ? 2 : 1);
  } else if (program === "pnpm" && words[0] === "recursive") {
    inWorkspace = true;
    words.shift();
  }
  const [first = "", second = ""] = words;
  const isRun = first === "run" || first === "run-script";
  if (program === "bun") {
    // Its own bundler and test runner win over a script of that name.
    if (first === "build" || first === "test") return;
    if (/[./\\]/.test(isRun ? second : first)) {
      readInterpreter("node", rest.slice(rest.indexOf(isRun ? second : first)), folder, pushed, named, depth);
      return;
    }
  }
  if (first === "node") {
    readCommand(rest.slice(rest.indexOf(first)), folder, pushed, named, depth);
    return;
  }
  const script = (name: string, more: Partial<Script> = {}) =>
    named.scripts.push({ folder, name, inWorkspace, isOptional: false, program: null, ...more });
  if (RUNS_PROGRAM.has(first)) {
    // In a workspace, the folder is that of a package HELIX cannot name.
    if (inWorkspace) named.isUnclear = true;
    readCommand(words.slice(1), folder, pushed, named, depth);
  } else if (INSTALLS.has(first) || (program === "yarn" && first === "")) {
    if (words.length <= 1) for (const name of ["install", "prepare"]) script(name, { isOptional: true });
  } else if (isRun) {
    // Yarn and Bun also run a program or a file this way.
    const runsFiles = program === "yarn" || program === "bun";
    if (second) script(second, runsFiles ? { program: words.slice(1) } : {});
  } else if (first && !NOT_SCRIPTS.has(first))
    // Only npm refuses a name that is no script. The others look for a program.
    script(first === "t" || first === "tst" ? "test" : first, program === "npm" ? {} : { program: words });
}

/* ───────────── What an older runner shows ───────────── */

const SCRIPT_LINE = /^([ +-])\s*"([^"]+)"\s*:\s*("(?:[^"\\]|\\.)*")\s*(?:,\s*)?$/;
/** "test": "^1.2.0" is a dependency that is called test. */
const VERSION = /^(?:[\^~<>=*]|\d|workspace:|catalog:|npm:|file:|link:|latest$)/;

/** What the diff of a package.json shows about one script: its command, and whether that is what changed. */
function scriptInPatch(file: ChangedFile, name: string): { changed: boolean; commands: string[] } {
  const wanted = new Set(withHooks(name));
  let changed = false;
  const commands: string[] = [];
  for (const line of (file.patch ?? "").split("\n")) {
    if (line.length > MAX_COMMAND) continue;
    const [, sign, key = "", quoted = '""'] = SCRIPT_LINE.exec(line) ?? [];
    if (!sign || !wanted.has(key)) continue;
    let command: string;
    try {
      command = JSON.parse(quoted) as string;
    } catch {
      continue;
    }
    if (VERSION.test(command)) continue;
    if (sign !== " ") changed = true;
    if (sign !== "-") commands.push(command);
  }
  return { changed, commands };
}

/* ───────────── Following the commands ───────────── */

const withHooks = (name: string) => [`pre${name}`, name, `post${name}`];
const manifestOf = (folder: string) => `${folder ? `${folder}/` : ""}package.json`;
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

interface Package {
  folder: string;
  base: Map<string, string> | null;
  head: Map<string, string> | null;
}

export interface CheckScripts {
  /** Something the commands run was changed. */
  isChanged: boolean;
  /** Commands of the repository of which HELIX cannot tell what they run. Never for a runner that sent no scripts. */
  unfollowed: string[];
}

export function inspectCheckScripts(
  files: readonly ChangedFile[],
  commands: Partial<CheckCommands>,
  sent?: PackageScripts,
): CheckScripts {
  // Without regard to case, because the disk of the runner may not regard it either.
  const byPath = new Map<string, ChangedFile>();
  for (const file of files)
    for (const path of [file.path, file.oldPath]) if (path) byPath.set(path.replaceAll("\\", "/").toLowerCase(), file);

  const packages = new Map<string, Package>();
  for (const { path, base, head } of sent?.packages ?? []) {
    const folder = folderOf(path.replaceAll("\\", "/"));
    const read = (scripts: typeof base) =>
      scripts && new Map(scripts.map(({ name, command }): [string, string] => [name, command]));
    packages.set(folder.toLowerCase(), { folder, base: read(base), head: read(head) });
  }
  // A package.json that changed and was not sent, or a list that had to be cut: a script may be missing from it.
  const isMissing = [...byPath.keys()].some(
    (path) => /(?:^|\/)package\.json$/.test(path) && !path.includes("node_modules/") && !packages.has(folderOf(path)),
  );
  const known = new Map<string, Package | undefined>();
  /** Package managers use the package.json of the folder, or else of the nearest folder above it. */
  const nearest = (folder: string): Package | undefined => {
    if (known.has(folder)) return known.get(folder);
    let at = folder.toLowerCase();
    while (at !== "" && !packages.has(at)) at = folderOf(at);
    known.set(folder, packages.get(at));
    return packages.get(at);
  };

  let isChanged = false;
  let budget = MAX_SCRIPTS;
  let textBudget = MAX_TEXT;

  /** Follows one command. False when some of what it runs stays unknown. */
  const follow = (command: string, startFolder: string): boolean => {
    let isKnown = true;
    const seen = new Set<string>();
    const visit = (named: Named, depth: number): void => {
      if (named.isUnclear) isKnown = false;
      for (const path of named.paths) if (byPath.has(path.toLowerCase())) isChanged = true;
      for (const script of named.scripts) {
        const key = JSON.stringify([script.inWorkspace ? null : script.folder, script.name]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (depth >= MAX_DEPTH || budget-- <= 0) {
          isKnown = false;
          return;
        }
        if (sent) followScript(script, depth);
        if (!sent || isMissing) followPatch(script, depth);
      }
    };
    const nested = (text: string, folder: string, depth: number) => {
      textBudget -= text.length;
      if (textBudget < 0) isKnown = false;
      else visit(namedIn(text, folder, nothing()), depth + 1);
    };

    const followScript = (script: Script, depth: number): void => {
      const own = script.inWorkspace ? undefined : nearest(script.folder);
      const candidates = script.inWorkspace ? [...packages.values()] : own ? [own] : [];
      const names = withHooks(script.name);
      let isFound = false;
      for (const { folder, base, head } of candidates) {
        if (!base?.has(script.name) && !head?.has(script.name)) continue;
        isFound = true;
        // A package that is new to a workspace, or its first script of that name, changes no check that was there.
        if (script.inWorkspace && !base?.has(script.name)) continue;
        for (const name of names) {
          const command = head?.get(name);
          if (command !== base?.get(name)) isChanged = true;
          if (command !== undefined) nested(command, folder, depth);
        }
      }
      if (isFound || script.isOptional) return;
      if (script.program) {
        const named = nothing();
        readCommand(script.program, script.folder, [], named, 0);
        visit(named, depth + 1);
      } else isKnown = false;
    };

    const followPatch = (script: Script, depth: number): void => {
      const manifests = script.inWorkspace
        ? [...byPath].filter(([path]) => /(?:^|\/)package\.json$/.test(path)).slice(0, MAX_SCRIPTS)
        : [[manifestOf(script.folder).toLowerCase(), undefined] as const];
      for (const [path] of manifests) {
        const manifest = byPath.get(path);
        const known = manifest && scriptInPatch(manifest, script.name);
        if (known?.changed) isChanged = true;
        for (const command of known?.commands ?? []) nested(command, folderOf(path), depth);
      }
    };

    visit(namedIn(command, startFolder, nothing()), 0);
    return isKnown;
  };

  const { setupCommand, testCommand, buildCommand, lintCommand, browserCommand } = commands;
  const unfollowed: string[] = [];
  const all = [setupCommand, testCommand, buildCommand, lintCommand, browserCommand].filter(
    (command) => command != null,
  );
  for (const command of all) if (!follow(command, "")) unfollowed.push(command);
  if (!sent) return { isChanged, unfollowed: [] };
  if (sent.isComplete && !isMissing) return { isChanged, unfollowed };
  const usesScripts = (command: string) => namedIn(command, "", nothing()).scripts.length > 0;
  return { isChanged, unfollowed: all.filter((command) => unfollowed.includes(command) || usesScripts(command)) };
}

const nothing = (): Named => ({ paths: new Set(), scripts: [], isUnclear: false, wordsLeft: MAX_COMMAND });

export const changesCheckScript = (
  files: readonly ChangedFile[],
  commands: Partial<CheckCommands>,
  sent?: PackageScripts,
): boolean => inspectCheckScripts(files, commands, sent).isChanged;

/** One sentence for beside the results of the checks, or null when every command could be followed. */
export function describeUnfollowed(commands: readonly string[]): string | null {
  if (commands.length === 0) return null;
  const shown = [...new Set(commands)].map((command) => `"${command.replace(/\s+/g, " ").slice(0, 100)}"`);
  return `HELIX does not know which files ${shown.join(" and ")} ${shown.length === 1 ? "runs" : "run"}.`;
}
