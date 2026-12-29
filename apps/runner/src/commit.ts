import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { changedSince } from "./diff.ts";
import type { Git } from "./git.ts";
import { wellFormed } from "./text.ts";

/**
 * Commits what changed in a working copy since `before`. `problem` says what could not be added, `failure` that
 * nothing could be committed at all.
 */
export async function commitChanges(
  git: Git,
  before: Map<string, string>,
  message: string,
): Promise<{ headSha: string; problem: string | null; failure: string | null }> {
  let problem: string | null = null;
  let failure: string | null = null;
  // Left behind when an agent was stopped in the middle of a git command. Nothing else works in this copy any more.
  await rm(resolve(git.cwd, await git.text("rev-parse", "--git-path", "index.lock")), { force: true });
  const paths = await changedSince(git, before);
  if (paths.length > 0) {
    // One file git cannot read, such as "nul" on Windows, must not cost the rest of the work.
    const add = [
      "--literal-pathspecs",
      "add",
      "--all",
      "--ignore-errors",
      "--pathspec-from-file=-",
      "--pathspec-file-nul",
    ];
    const added = await git.exec(add, { input: paths.join("\0") });
    if (added.code !== 0) problem = added.stderr;
    const { code, stdout, stderr } = await git.exec(["commit", "--quiet", "--file=-"], { input: wellFormed(message) });
    // Adding a file can turn out to change nothing, for example when only its line endings differ.
    if (code !== 0 && !(await git.succeeds("diff", "--cached", "--quiet"))) failure = stderr || stdout;
  }
  return { headSha: await git.text("rev-parse", "HEAD"), problem, failure };
}
