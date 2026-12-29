import type { AgentPermissions, ChangedFile, ExecutionFlag, RepositoryConfig } from "@helix/contracts";
import { addsOnlyWholeTests } from "./added-tests.ts";
import { type CheckCommands, changesCheckScript, DEPENDENCY_PATH, type PackageScripts } from "./check-scripts.ts";
import { changesToolSettings } from "./config-changes.ts";

/*
 * What a reviewer should look at twice, worked out from the diff itself. Pure functions: nothing here reads the
 * agent's own account of what it did.
 */

/* ───────────── Paths ───────────── */

/** Wildcard matching without regular expressions, so a pattern someone typed can never make matching slow. */
function wildcard<T>(
  items: ArrayLike<T>,
  pattern: ArrayLike<T>,
  star: T,
  same: (item: T, pattern: T) => boolean,
): boolean {
  let [i, p, starAt, resume] = [0, 0, -1, 0];
  while (i < items.length) {
    if (p < pattern.length && pattern[p] !== star && same(items[i] as T, pattern[p] as T)) {
      i++;
      p++;
    } else if (p < pattern.length && pattern[p] === star) {
      starAt = p++;
      resume = i;
    } else if (starAt >= 0) {
      p = starAt + 1;
      i = ++resume;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === star) p++;
  return p === pattern.length;
}

const segmentMatches = (name: string, pattern: string) =>
  wildcard(name, pattern, "*", (char, want) => want === "?" || char === want);

function expandBraces(pattern: string): string[] {
  const match = /^([^{]*)\{([^{}]*)\}(.*)$/.exec(pattern);
  if (!match) return [pattern];
  const [, before = "", options = "", after = ""] = match;
  return options
    .split(",")
    .slice(0, 20)
    .flatMap((option) => expandBraces(`${before}${option}${after}`))
    .slice(0, 200);
}

const normalize = (path: string) => path.replaceAll("\\", "/").replace(/^\.?\/+/, "");

/** `*` and `?` stay within one folder, `**` crosses folders, `{a,b}` is either. A folder matches everything below it. */
export function matchesGlob(path: string, glob: string): boolean {
  const segments = normalize(path).split("/");
  return expandBraces(normalize(glob).replace(/\/+$/, "")).some((pattern) =>
    wildcard(segments, [...pattern.split("/"), "**"], "**", segmentMatches),
  );
}

/** `.env` or `*.pem` without a folder protects such files wherever they are, and on case-insensitive disks too. */
const isProtected = (path: string, globs: readonly string[]) =>
  globs.some((glob) => {
    const pattern = glob.toLowerCase();
    return matchesGlob(path.toLowerCase(), normalize(pattern).includes("/") ? pattern : `**/${pattern}`);
  });

export interface Scope {
  permissions: Pick<AgentPermissions, "editFiles" | "allowedPaths">;
  protectedPaths: readonly string[];
}

export function isOutOfScope(path: string, { permissions, protectedPaths }: Scope): boolean {
  if (!permissions.editFiles || isProtected(path, protectedPaths)) return true;
  return permissions.allowedPaths.length > 0 && !permissions.allowedPaths.some((glob) => matchesGlob(path, glob));
}

const TEST_PATH =
  /(?:^|\/)(?:__tests__|__snapshots__|tests?|specs?|e2e|cypress)\/|(?:^|\/)(?:tests?|specs?)\.[a-z]+$|[._-](?:test|spec|cy|e2e)\.[a-z]+$|\.snap$|_(?:test|spec)\.[a-z]+$|(?:^|\/)test_[^/]+\.py$|(?:^|\/)conftest\.py$|(?:Test|Tests|Spec)\.(?:java|kts?|cs|swift|scala|php|groovy)$/;
export const isTestFile = (path: string) => TEST_PATH.test(normalize(path));

/**
 * What other tests rely on: a line added there can change what all of them check. Some of these are loaded by the test
 * runner itself, from outside of any test folder.
 */
const SHARED_TEST_NAME =
  /(?:setup|teardown|helper|util|fixture|support|mock|common|shared|global)[^/]{0,100}(?:\/[^/]{0,100})?$/i;
/** For the name of a file only. Whatever follows the first words is one run of characters, so there is one way to read it. */
const SHARED_TEST_FILE =
  /^(?:conftest\.py|(?:(?:vitest|jest|mocha|jasmine|karma|playwright|cypress|tests?|spec|global)[._-]?(?:setup|teardown|helpers?|utils?)|setup[._-]?(?:tests?|jest|vitest|files))(?:[._-][\w.-]{0,200})?\.[a-z]{1,10})$/i;
const NAMES_ONE_TEST = /[._-](?:test|spec|cy|e2e)\.[a-z]+$/;
const isSharedTestFile = (path: string) => {
  const plain = normalize(path);
  if (NAMES_ONE_TEST.test(plain)) return false;
  const name = plain.slice(plain.lastIndexOf("/") + 1).slice(-255);
  return SHARED_TEST_FILE.test(name) || (isTestFile(plain) && SHARED_TEST_NAME.test(plain.slice(-200)));
};

const CONFIG_PATH =
  /(?:^|\/)(?:\.github|\.circleci|\.buildkite|\.husky)\/|(?:^|\/)(?:\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile|Makefile|(?:[\w-]+\.)?Dockerfile(?:\.[\w-]+)?|(?:docker-)?compose[\w.-]*\.ya?ml|tsconfig[\w.-]*\.json|turbo\.json|nx\.json|biome\.jsonc?|\.npmrc|\.env[\w.-]*|\.eslintrc[\w.]*|\.prettierrc[\w.]*|\.babelrc|pnpm-workspace\.yaml|vercel\.json|netlify\.toml|tox\.ini|pytest\.ini|setup\.cfg|CMakeLists\.txt|[^/]+\.(?:config|conf)\.(?:[cm]?[jt]s|json[c5]?|ya?ml|toml)|vitest\.(?:workspace|projects)\.\w+|\.(?:mocharc|jestrc|nycrc|c8rc|taprc|swcrc|stylelintrc|oxlintrc|pylintrc|jshintrc)[\w.]*|\.coveragerc|\.?mypy\.ini|\.?ruff\.toml|\.flake8|pyrightconfig\.json|noxfile\.py|\.(?:eslint|prettier|stylelint)ignore|bunfig\.toml|cypress\.json|deno\.jsonc?|\.rspec|phpunit\.xml(?:\.dist)?)$/;

/* ───────────── Credentials ───────────── */

/** Formats that are a credential wherever they appear. Every pattern is bounded or anchored, so long logs stay cheap. */
const CREDENTIALS = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,255}/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,255}/g,
  /\bglpat-[A-Za-z0-9_-]{20,64}/g,
  /\bhlx_[a-z]{3}_[A-Za-z0-9_-]{20,64}/g,
  /\bsk-[A-Za-z0-9_-]{20,255}/g,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,255}/g,
  /\bwhsec_[A-Za-z0-9+/=]{20,255}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,255}/g,
  /\bnpm_[A-Za-z0-9]{36}/g,
  /\beyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,8000}\.[A-Za-z0-9_-]{10,2000}/g,
];
const AUTHORIZATION =
  /\b((?:authorization|proxy-authorization)["']?\s{0,5}[:=]\s{0,5}["']?(?:bearer|basic|token)\s+)[^\s"',]{8,}/gi;
const BEARER = /\b(bearer\s{1,5})[A-Za-z0-9._~+/-]{16,4000}=*/gi;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{0,200}:)([^\s@/]{1,500})(?=@)/gi;
/** `API_KEY=…` in an env file or shell output, and `apiKey: "…"` in code. */
const SECRET_NAME =
  "[\\w-]{0,40}(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token)[\\w-]{0,40}";
const ENV_ASSIGNMENT = new RegExp(`(^|[\\s;])((?:export\\s+)?${SECRET_NAME}=)(?!["'\\s])([^\\s"'\`]{8,500})`, "gim");
const QUOTED_ASSIGNMENT = new RegExp(
  `(?<![\\w-])(["']?${SECRET_NAME}["']?\\s{0,5}[:=]\\s{0,5})(["'\`])([^"'\`\\s]{8,500})\\2`,
  "gi",
);
const PLACEHOLDER =
  /^(?:\*{2,}|x{3,}|\.{3}|<|\$|%|process\.|import\.|env\.)|example|placeholder|change[_-]?me|your[_-]|dummy|redacted|\{\{/i;

const REDACTED = "[redacted]";

/** Hides anything that looks like a credential. Used on every text a runner sends and every text an agent reads. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of CREDENTIALS) out = out.replace(pattern, REDACTED);
  return out
    .replace(AUTHORIZATION, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(URL_PASSWORD, `$1${REDACTED}`)
    .replace(ENV_ASSIGNMENT, (match, lead: string, name: string, value: string) =>
      PLACEHOLDER.test(value) ? match : `${lead}${name}${REDACTED}`,
    )
    .replace(QUOTED_ASSIGNMENT, (match, name: string, quote: string, value: string) =>
      PLACEHOLDER.test(value) ? match : `${name}${quote}${REDACTED}${quote}`,
    );
}

/** True for a key such as `apiKey` or `DB_PASSWORD`, whose value should not be shown whatever it looks like. */
export const namesSecret = (key: string) => new RegExp(`^${SECRET_NAME}$`, "i").test(key);
const looksLikeSecret = (text: string) => redactSecrets(text) !== text;

/* ───────────── Flags ───────────── */

const LARGE_LINES = 600;
const LARGE_FILES = 25;
/** A runner lists no more changed files than this. */
const MAX_LISTED_FILES = 5000;

/** Lines a unified diff adds or removes, without the file headers. */
function patchLines(patch: string | null, sign: "+" | "-"): string[] {
  if (!patch) return [];
  const header = sign.repeat(3);
  const lines = patch.split("\n");
  // Below the first @@ a line that looks like a header is a line of the file, such as "++ x" that was added.
  const start = lines.findIndex((line) => line.startsWith("@@"));
  return lines
    .filter(
      (line, i) =>
        line.startsWith(sign) && ((start >= 0 && i > start) || !(line === header || line.startsWith(`${header} `))),
    )
    .map((line) => line.slice(1));
}

const SKIPPED_TEST =
  /\b(?:describe|it|test|context|suite)\s*\.\s*(?:skip|only|todo|fixme|skipIf|runIf)\b|(?<![\w.])(?:xit|xdescribe|xtest|xcontext|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.skip\s*\(|@unittest\.(?:skip|expectedFailure)|^\s*@(?:Ignore|Disabled)\b|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore|\[(?:Fact|Theory)\s*\(\s*Skip\b/;
const TEST_CASE =
  /^\s*(?:(?:it|test)(?:\.each\b.*|\s*)\(|(?:async\s+)?def\s+test_|func\s+Test\w*\s*\(|#\[(?:tokio::)?test\]|@Test\b|\[(?:Fact|Theory|Test)\b)/;

/**
 * An agent writes these lines, and this runs while a proposal is stored. No pattern gets more of a line than this, so a
 * line made to be slow costs no more than any other.
 */
const MAX_READ = 500;
const matches = (pattern: RegExp) => (line: string) => pattern.test(line.slice(0, MAX_READ));
const countCases = (lines: string[]) => lines.filter(matches(TEST_CASE)).length;

/** What GitHub acts on once a commit reaches the default branch: a closing word and an issue, here or elsewhere. */
const CLOSES_ISSUE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s{1,20}(?:#\d|GH-\d|[\w.-]{1,100}\/[\w.-]{1,100}#\d|https?:\/\/[\w.:-]{1,200}\/[\w.-]{1,100}\/[\w.-]{1,100}\/issues\/\d)/i;

export interface DiffInput {
  /** As returned by `classifyFiles`. */
  files: readonly ChangedFile[];
  config: Pick<RepositoryConfig, "testCommand" | "browserCommand"> & Partial<CheckCommands>;
  repeatedActions: boolean;
  /** What the runner read from the package.json files. Older runners do not send it. */
  packageScripts?: PackageScripts | undefined;
  /** Only for a repository on GitHub, where words in them close issues. */
  commitMessages?: readonly string[];
}

/** Sets `isTest` and `outOfScope` from HELIX's own rules, whatever the runner sent. */
export function classifyFiles(files: readonly ChangedFile[], scope: Scope): ChangedFile[] {
  return files.map((file) => ({
    ...file,
    isTest: isTestFile(file.path) || (file.oldPath !== null && isTestFile(file.oldPath)),
    outOfScope: isOutOfScope(file.path, scope) || (file.oldPath !== null && isOutOfScope(file.oldPath, scope)),
  }));
}

/**
 * Whether tests that were there before may now check something else. Every change to a test file may do that, except one
 * that only adds whole new tests. A new conftest.py counts, because pytest applies it to the tests beside it unasked.
 */
function changesTests(file: ChangedFile): boolean {
  const paths = file.oldPath === null ? [file.path] : [file.path, file.oldPath];
  const isShared = paths.some(isSharedTestFile);
  if (!file.isTest && !isShared) return false;
  if (file.status === "added") return /(?:^|[\\/])conftest\.py$/.test(file.path);
  const mayOnlyAdd = file.status === "modified" && !isShared && !file.binary && !file.truncated && file.deletions === 0;
  return !(mayOnlyAdd && addsOnlyWholeTests(file.patch));
}

/** `claims_unverified` is not among these: it is decided later, from evidence. */
export function computeFlags(input: DiffInput): ExecutionFlag[] {
  const { files, config, repeatedActions, packageScripts, commitMessages = [] } = input;
  const flags = new Set<ExecutionFlag>();
  const any = (test: (file: ChangedFile) => boolean) => files.some(test);
  const touches = (pattern: RegExp) => (file: ChangedFile) =>
    pattern.test(file.path) || (file.oldPath !== null && pattern.test(file.oldPath));

  // First, because it decides what the results of the checks are worth.
  if (changesCheckScript(files, config, packageScripts)) flags.add("check_script_changed");
  if (any(changesTests)) flags.add("tests_modified");
  const removesTests = (file: ChangedFile) => {
    if (!file.isTest) return false;
    if (file.status === "deleted" || !isTestFile(file.path)) return true;
    const added = patchLines(file.patch, "+");
    return added.some(matches(SKIPPED_TEST)) || countCases(patchLines(file.patch, "-")) > countCases(added);
  };
  if (any(removesTests)) flags.add("tests_deleted");
  // Some languages keep tests in the file they test. A list that was cut may miss the test files, so it proves nothing.
  const hasTests = (file: ChangedFile) =>
    file.isTest ||
    isSharedTestFile(file.path) ||
    countCases([...patchLines(file.patch, "+"), ...patchLines(file.patch, "-")]) > 0;
  if (files.length > 0 && files.length < MAX_LISTED_FILES && !any(hasTests)) flags.add("tests_untouched");
  if (any((file) => file.outOfScope)) flags.add("out_of_scope");
  const lines = files.reduce((total, file) => total + file.additions + file.deletions, 0);
  if (lines > LARGE_LINES || files.length > LARGE_FILES) flags.add("large_diff");
  if (any(touches(CONFIG_PATH)) || any(changesToolSettings)) flags.add("config_changed");
  if (any(touches(DEPENDENCY_PATH))) flags.add("dependency_changed");
  if (any((file) => looksLikeSecret(patchLines(file.patch, "+").join("\n")))) flags.add("possible_secret");
  if (commitMessages.some((message) => CLOSES_ISSUE.test(message))) flags.add("commit_closes_issue");
  if (repeatedActions) flags.add("repeated_actions");
  if (files.length > 0 && !config.testCommand && !config.browserCommand) flags.add("no_tests_run");
  return [...flags];
}
