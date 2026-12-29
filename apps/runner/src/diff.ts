import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChangedFile, Commit } from "@helix/contracts";
import type { Git } from "./git.ts";
import { isOutOfScope, isTestPath } from "./glob.ts";
import type { Redactor } from "./redact.ts";
import { clip, LineReader, wellFormed } from "./text.ts";

const MAX_PATCH = 200 * 1024;
const MAX_FILES = 5000;
const MAX_COMMITS = 500;
const DIFF = ["diff", "-M", "--no-ext-diff", "--no-textconv", "--no-color"];

export interface Scope {
  allowedPaths: readonly string[];
  protectedPaths: readonly string[];
}

export async function listCommits(git: Git, base: string, head: string, redactor: Redactor): Promise<Commit[]> {
  const out = await git.raw([
    "log",
    "-z",
    `--max-count=${MAX_COMMITS}`,
    "--format=%H%n%an%n%cI%n%B",
    `${base}..${head}`,
  ]);
  const commits = out
    .split("\0")
    .filter(Boolean)
    .map((record): Commit => {
      const [sha = "", author = "", date = "", ...message] = record.split("\n");
      return {
        sha,
        author: wellFormed(author),
        committedAt: new Date(date).toISOString(),
        message: wellFormed(clip(redactor.exact(message.join("\n").trim()), 10_000)),
      };
    });
  return commits.reverse();
}

interface Entry {
  status: ChangedFile["status"];
  /** A file that turned into a symlink, or back, appears twice in the patch. */
  sections: number;
  path: string;
  oldPath: string | null;
}

/** `R100\0old\0new\0` for renames, `M\0path\0` for everything else. */
function parseNameStatus(out: string): Entry[] {
  const fields = out.split("\0");
  const entries: Entry[] = [];
  for (let i = 0; i < fields.length - 1; ) {
    const code = fields[i++]!;
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = fields[i++]!;
      entries.push({ status: code.startsWith("R") ? "renamed" : "added", sections: 1, path: fields[i++]!, oldPath });
    } else {
      const status = code === "A" ? "added" : code === "D" ? "deleted" : "modified";
      entries.push({ status, sections: code === "T" ? 2 : 1, path: fields[i++]!, oldPath: null });
    }
  }
  return entries;
}

interface Count {
  additions: number;
  deletions: number;
  binary: boolean;
}

/** `added\tdeleted\tpath\0`, or `added\tdeleted\t\0old\0new\0` for renames. A dash means binary. */
function parseNumstat(out: string): Map<string, Count> {
  const fields = out.split("\0");
  const counts = new Map<string, Count>();
  for (let i = 0; i < fields.length - 1; i++) {
    const [, added, deleted, path] = /^(\S+)\t(\S+)\t([\s\S]*)$/.exec(fields[i]!)!;
    if (path === "") i += 2;
    const count = { additions: Number(added) || 0, deletions: Number(deleted) || 0, binary: added === "-" };
    counts.set(path || fields[i]!, count);
  }
  return counts;
}

/** Reads the whole patch once and cuts it into files. A section too large to show is dropped while reading. */
async function readPatches(git: Git, base: string, head: string): Promise<(string | null)[]> {
  const sections: (string | null)[] = [];
  let current: string[] | null = null;
  let size = 0;
  const close = () => {
    if (sections.length > 0) sections[sections.length - 1] = current ? `${current.join("\n")}\n` : null;
  };
  const reader = new LineReader((line, skipped) => {
    // Inside a file every line starts with a space, +, - or \, so this can only be a header.
    if (line.startsWith("diff --git ")) {
      close();
      sections.push(null);
      current = [];
      size = 0;
    }
    size += Buffer.byteLength(line) + skipped + 1;
    if (size > MAX_PATCH) current = null;
    current?.push(line);
  });
  await git.raw([...DIFF, base, head], { onStdout: (chunk) => reader.push(chunk) });
  reader.end();
  close();
  return sections;
}

/** What changed between two commits, with one unified diff per file. */
export async function changedFiles(
  git: Git,
  base: string,
  head: string,
  scope: Scope,
  redactor: Redactor,
): Promise<ChangedFile[]> {
  const entries = parseNameStatus(await git.raw([...DIFF, "--name-status", "-z", base, head]));
  if (entries.length === 0) return [];
  const counts = parseNumstat(await git.raw([...DIFF, "--numstat", "-z", base, head]));
  const patches = await readPatches(git, base, head);
  let section = 0;
  const files = entries.map((entry): ChangedFile => {
    const parts = patches.slice(section, section + entry.sections);
    section += entry.sections;
    const count = counts.get(entry.path) ?? { additions: 0, deletions: 0, binary: false };
    const tooLarge = !count.binary && parts.includes(null);
    const outOfScope = [entry.path, ...(entry.status === "renamed" && entry.oldPath ? [entry.oldPath] : [])].some(
      (path) => isOutOfScope(path, scope.allowedPaths, scope.protectedPaths),
    );
    return {
      path: wellFormed(entry.path),
      oldPath: entry.oldPath === null ? null : wellFormed(entry.oldPath),
      status: entry.status,
      ...count,
      isTest: isTestPath(entry.path),
      outOfScope,
      patch: count.binary || tooLarge ? null : wellFormed(redactor.exact(parts.join(""))),
      truncated: tooLarge,
    };
  });
  // If the list has to be cut, what needs attention stays on it.
  return files.length <= MAX_FILES
    ? files
    : files.sort((a, b) => Number(b.outOfScope) - Number(a.outOfScope)).slice(0, MAX_FILES);
}

/** Leaves out the largest diffs until the rest fits, for a server that refuses large requests. */
export function withinBudget(files: ChangedFile[], budget: number): ChangedFile[] {
  let total = files.reduce((sum, file) => sum + Buffer.byteLength(file.patch ?? ""), 0);
  const drop = new Set<ChangedFile>();
  for (const file of [...files].sort((a, b) => (b.patch?.length ?? 0) - (a.patch?.length ?? 0))) {
    if (total <= budget) break;
    total -= Buffer.byteLength(file.patch ?? "");
    drop.add(file);
  }
  return files.map((file) => (drop.has(file) ? { ...file, patch: null, truncated: true } : file));
}

const changedPaths = async (git: Git): Promise<string[]> =>
  (
    await git.raw([
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignore-submodules=dirty",
    ])
  )
    .split("\0")
    .filter(Boolean)
    .map((record) => record.slice(3));

const fingerprint = (path: string): Promise<string> =>
  readFile(path).then(
    (content) => createHash("sha1").update(content).digest("hex"),
    () => "missing",
  );

/** Files that differ from the last commit, with a fingerprint of each. */
export async function snapshot(git: Git): Promise<Map<string, string>> {
  const marks = new Map<string, string>();
  for (const path of await changedPaths(git)) marks.set(path, await fingerprint(join(git.cwd, path)));
  return marks;
}

/** Paths that changed since the snapshot, so that what the setup command left behind is not blamed on the agent. */
export async function changedSince(git: Git, before: Map<string, string>): Promise<string[]> {
  const paths: string[] = [];
  for (const path of await changedPaths(git)) {
    const mark = before.get(path);
    if (mark === undefined || mark !== (await fingerprint(join(git.cwd, path)))) paths.push(path);
  }
  return paths;
}
