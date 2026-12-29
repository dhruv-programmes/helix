import type { ChangedFile, PackageScripts } from "@helix/contracts";
import type { Git } from "./git.ts";
import type { Redactor } from "./redact.ts";
import { LineReader, wellFormed } from "./text.ts";

/* The limits of the protocol, and one for the whole, so that this can never be why a server refuses a proposal. */
const MAX_PACKAGES = 200;
const MAX_SCRIPTS = 300;
const MAX_NAME = 200;
const MAX_COMMAND = 5_000;
const MAX_PATH = 1_000;
const MAX_TOTAL = 256 * 1024;
/** A package.json is a few kilobytes. A larger one is not read. */
const MAX_FILE = 256 * 1024;

const PACKAGE_JSON = /(?:^|\/)package\.json$/;
const depth = (path: string) => path.split("/").length;

type Scripts = PackageScripts["packages"][number]["head"];

/**
 * The scripts of the package.json files before and after a change. The server compares them, because a diff does not
 * show what "npm test" runs when the line that says so is elsewhere. Read from git and never executed.
 */
export async function readPackageScripts(
  git: Git,
  base: string,
  head: string,
  files: readonly ChangedFile[],
  redactor: Redactor,
): Promise<PackageScripts> {
  let isComplete = true;
  const changed = new Set(
    files
      .flatMap(({ path, oldPath }) => [path, ...(oldPath === null ? [] : [oldPath])])
      .filter((path) => PACKAGE_JSON.test(path)),
  );
  const paths = new Set(changed);
  const reader = new LineReader((line) => {
    // Git puts a name with unusual characters in quotes.
    if (line.startsWith('"') && line.endsWith('package.json"')) isComplete = false;
    else if (PACKAGE_JSON.test(line)) paths.add(line);
  });
  await git.raw(["ls-tree", "-r", "--name-only", head], { onStdout: (chunk) => reader.push(chunk) });
  reader.end();

  // If the list has to be cut, what changed stays on it, and then what is nearest to the root.
  const wanted = [...paths]
    .filter((path) => !/(?:^|\/)node_modules\//.test(path))
    .sort((a, b) => Number(changed.has(b)) - Number(changed.has(a)) || depth(a) - depth(b) || (a < b ? -1 : 1));
  const kept = wanted.filter((path) => path.length <= MAX_PATH && !path.includes("\n")).slice(0, MAX_PACKAGES);
  if (kept.length < wanted.length) isComplete = false;
  if (kept.length === 0) return { packages: [], isComplete };

  const names = kept.flatMap((path) => [`${base}:${path}`, `${head}:${path}`]);
  const found = (await git.raw(["cat-file", "--batch-check"], { input: `${names.join("\n")}\n` })).split("\n");
  const ids = names.map((_, i) => /^([0-9a-f]{40,64}) blob (\d+)$/.exec(found[i] ?? ""));
  const contents = await readBlobs(
    git,
    ids.flatMap((match) => (match && Number(match[2]) <= MAX_FILE ? [match[1] as string] : [])),
  );

  let total = 0;
  /** Undefined when the file is there and its scripts cannot be told. */
  const scriptsOf = (index: number): Scripts | undefined => {
    if (found[index]?.endsWith(" missing")) return null;
    const scripts = parseScripts(contents.get(ids[index]?.[1] ?? ""), redactor);
    total += scripts?.reduce((sum, { name, command }) => sum + name.length + command.length, 0) ?? 0;
    return scripts;
  };
  const packages: PackageScripts["packages"] = [];
  for (const [i, path] of kept.entries()) {
    const [before, after] = [scriptsOf(2 * i), scriptsOf(2 * i + 1)];
    if (before === undefined || after === undefined || total > MAX_TOTAL) isComplete = false;
    else packages.push({ path: wellFormed(path), base: before, head: after });
    if (total > MAX_TOTAL) break;
  }
  return { packages, isComplete };
}

async function readBlobs(git: Git, ids: string[]): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  if (ids.length === 0) return contents;
  const chunks: Buffer[] = [];
  await git.raw(["cat-file", "--batch"], {
    input: `${[...new Set(ids)].join("\n")}\n`,
    onStdout: (chunk) => chunks.push(chunk),
  });
  const out = Buffer.concat(chunks);
  // "<id> blob <size>", the content, and a line break after each.
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf("\n", at);
    const [id = "", , size = ""] = out.toString("utf8", at, end).split(" ");
    const start = end + 1;
    if (end < 0 || !/^\d+$/.test(size)) break;
    contents.set(id, out.toString("utf8", start, start + Number(size)));
    at = start + Number(size) + 1;
  }
  return contents;
}

function parseScripts(text: string | undefined, redactor: Redactor): Exclude<Scripts, null> | undefined {
  if (text === undefined) return undefined;
  let scripts: unknown;
  try {
    scripts = (JSON.parse(text.replace(/^\uFEFF/, "")) as { scripts?: unknown } | null)?.scripts ?? {};
  } catch {
    return undefined;
  }
  if (typeof scripts !== "object" || scripts === null) return undefined;
  const list = Object.entries(scripts)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, command]) => ({ name: wellFormed(name), command: wellFormed(redactor.exact(command)) }));
  const fits = ({ name, command }: { name: string; command: string }) =>
    name.length <= MAX_NAME && command.length <= MAX_COMMAND;
  return list.length <= MAX_SCRIPTS && list.every(fits) ? list : undefined;
}
