import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { World } from "./support/world.ts";

let world: World;
let folder: string;
let base: string;

beforeEach(async () => {
  world = new World();
  folder = world.project();
  base = world.git(folder, "rev-parse", "HEAD");
  // Hooks belong to the person. If HELIX's own commands ran them, every test here would fail.
  for (const hook of ["pre-commit", "commit-msg", "post-checkout", "reference-transaction", "pre-merge-commit"])
    writeFileSync(join(folder, ".git", "hooks", hook), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
});
afterEach(async () => {
  await world.close();
  expect(world.api.problems).toEqual([]);
});

/** A commit on a branch of its own, made without moving the checkout. */
function propose(branch: string, files: Record<string, string>): string {
  const copy = join(world.root, `copy of ${branch.replaceAll("/", "-")}`);
  world.git(folder, "-c", "core.hooksPath=/dev/null", "worktree", "add", "--quiet", "-b", branch, copy, "main");
  world.write(copy, files);
  world.git(copy, "add", "--all");
  world.git(copy, "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", `Work on ${branch}`);
  const sha = world.git(copy, "rev-parse", "HEAD");
  world.git(folder, "worktree", "remove", "--force", copy);
  return sha;
}

const git = (...args: string[]) => world.git(folder, "-c", "core.hooksPath=/dev/null", ...args);

test("verify runs in clean checkouts and tells old failures from new ones", async () => {
  const headSha = propose("helix/one", { "bad.txt": "x\n" });
  writeFileSync(join(folder, "only-here.txt"), "never committed\n");
  const repository = world.local(folder, {
    setupCommand: `node -e "require('fs').writeFileSync('ready.txt','1')"`,
    lintCommand: `node -e "process.exit(require('fs').existsSync('bad.txt')?5:0)"`,
    buildCommand: `node -e "const f=require('fs');process.exit(f.existsSync('ready.txt')&&!f.existsSync('only-here.txt')?0:1)"`,
  });
  await world.start();
  const run = world.api.add(world.job("verify", { repository, baseSha: base, headSha, headBranch: "helix/one" }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.checks.map(({ phase }) => phase)).toEqual(["started", "finished"]);
  const [, finished] = run.checks;
  expect(finished?.headSha).toBe(headSha);
  expect(finished?.checks.map(({ kind, status, exitCode, baseline }) => [kind, status, exitCode, baseline])).toEqual([
    ["setup", "passed", 0, null],
    ["lint", "failed", 5, "passed"],
    ["build", "passed", 0, null],
    ["test", "failed", 3, "failed"],
  ]);
  expect(finished?.summary).toBe("Failed: Lint. Already failing before this change: Tests. Passed: Setup, Build.");
  await world.stop();
  expect(readdirSync(join(world.work, "work"))).toEqual([]);
  expect(existsSync(join(folder, "ready.txt"))).toBe(false);
});

test("verify does not run the checks when setup fails, and says why", async () => {
  const repository = world.local(folder, { setupCommand: 'node -e "process.exit(2)"' });
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  await world.start();
  const run = world.api.add(world.job("verify", { repository, baseSha: base, headSha, headBranch: "helix/one" }));
  await world.api.finished(run);
  expect(run.checks[1]?.checks).toMatchObject([
    { kind: "setup", status: "failed", exitCode: 2, baseline: "failed" },
    { kind: "test", status: "skipped", exitCode: null, baseline: null },
  ]);
});

test("verify stops a command that takes too long and records it as failed", async () => {
  const repository = world.local(folder, {
    testCommand: 'node -e "console.log(1);setInterval(()=>{},1000)"',
    commandTimeoutMinutes: 1,
  });
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  await world.start({ minuteMs: 700 });
  const run = world.api.add(world.job("verify", { repository, baseSha: base, headSha, headBranch: "helix/one" }));
  await world.api.finished(run);
  expect(run.checks[1]?.checks[0]).toMatchObject({
    kind: "test",
    status: "failed",
    exitCode: null,
    baseline: "failed",
  });
  expect(run.checks[1]?.checks[0]?.output).toContain("stopped after 1 minute");
});

test("verify explains a commit this runner does not have", async () => {
  await world.start();
  const headSha = "0123456789abcdef0123456789abcdef01234567";
  const run = world.api.add(
    world.job("verify", { repository: world.local(folder), baseSha: base, headSha, headBranch: "helix/one" }),
  );
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "setup_failed" });
  expect(outcome.failureDetail).toContain("does not have commit 0123456789");
  expect(run.checks).toEqual([]);
});

test("push on a local repository makes sure the branch is there, and never moves it", async () => {
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  git("branch", "helix/elsewhere", "main");
  await world.start();
  const push = async (headBranch: string) => {
    const run = world.api.add(world.job("push", { repository: world.local(folder), headBranch, headSha }));
    return world.api.finished(run);
  };
  expect(await push("helix/one")).toMatchObject({ outcome: "succeeded" });
  expect(await push("helix/new")).toMatchObject({ outcome: "succeeded" });
  expect(git("rev-parse", "helix/new")).toBe(headSha);
  expect((await push("helix/elsewhere")).failureDetail).toContain("has moved");
  expect(git("rev-parse", "helix/elsewhere")).toBe(base);
});

function mergeJob(headSha: string, method: "merge" | "squash") {
  const message = "Fix the totals (#7)\n\nWith a second paragraph.";
  return world.job("merge", {
    repository: world.local(folder),
    pullRequestId: "pr_1",
    baseBranch: "main",
    headBranch: "helix/one",
    headSha,
    method,
    message,
  });
}

test.each([
  ["squash", 1],
  ["merge", 2],
] as const)("merges into the base branch with %s, away from the person's checkout", async (method, parents) => {
  const headSha = propose("helix/one", { "src/sum.mjs": "export const sum = (a, b) => a + b;\n" });
  git("checkout", "--quiet", "-b", "mine");
  world.write(folder, { "README.md": "unsaved\n" });
  const status = git("status", "--porcelain=v2", "--branch");
  await world.start();
  const run = world.api.add(mergeJob(headSha, method));
  const outcome = await world.api.finished(run);
  expect(outcome.outcome).toBe("succeeded");
  expect(outcome.mergeSha).toBe(git("rev-parse", "main"));
  expect(git("log", "-1", "--format=%B", "main")).toBe("Fix the totals (#7)\n\nWith a second paragraph.");
  expect(git("log", "-1", "--format=%P", "main").split(" ")).toEqual([base, headSha].slice(0, parents));
  expect(git("show", "main:src/sum.mjs")).toContain("a + b");
  expect(git("status", "--porcelain=v2", "--branch")).toBe(status);
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("unsaved\n");
});

test("reports a conflict and leaves the base branch alone", async () => {
  const headSha = propose("helix/one", { "src/sum.mjs": "export const sum = (a, b) => a + b;\n" });
  world.write(folder, { "src/sum.mjs": "export const sum = (...all) => all.length;\n" });
  git("commit", "--quiet", "--all", "-m", "Something else");
  const main = git("rev-parse", "main");
  git("checkout", "--quiet", "-b", "mine");
  await world.start();
  for (const method of ["squash", "merge"] as const) {
    const outcome = await world.api.finished(world.api.add(mergeJob(headSha, method)));
    expect(outcome).toMatchObject({ outcome: "failed", mergeSha: null });
    expect(outcome.failureDetail).toBe("helix/one conflicts with main in src/sum.mjs. Nothing was merged.");
    expect(outcome.mergeProblem).toEqual({ kind: "conflict" });
  }
  expect(git("rev-parse", "main")).toBe(main);
});

test("refuses to move a branch the person has checked out, and records the merge once they made it", async () => {
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  await world.start();
  const outcome = await world.api.finished(world.api.add(mergeJob(headSha, "merge")));
  expect(outcome.outcome).toBe("failed");
  expect(outcome.failureDetail, "the command comes first, where nothing cuts it off").toMatch(
    /^Run "git merge helix\/one" yourself/,
  );
  expect(outcome.failureDetail).toContain("main is checked out in");
  expect(outcome.mergeProblem).toMatchObject({ kind: "checked_out", path: expect.stringContaining("shop") });
  expect(git("rev-parse", "main")).toBe(base);
  expect(git("status", "--porcelain")).toBe("");

  git("merge", "--quiet", "helix/one");
  const again = await world.api.finished(world.api.add(mergeJob(headSha, "squash")));
  expect(again).toMatchObject({ outcome: "succeeded", mergeSha: git("rev-parse", "main") });
});

test("pushes and merges while agents take up every other place", async () => {
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  git("checkout", "--quiet", "-b", "mine");
  await world.start();
  const repository = world.local(folder);
  // Two is this runner's limit. The third agent has to wait.
  const agents = [1, 2, 3].map(() => world.api.add(world.execute(repository, "work")));
  await Promise.all(agents.slice(0, 2).map((run) => world.api.event(run, "ready")));
  const push = world.api.add(world.job("push", { repository, headBranch: "helix/one", headSha }));
  const merge = world.api.add(mergeJob(headSha, "merge"));
  expect(await world.api.finished(push)).toMatchObject({ outcome: "succeeded" });
  expect(await world.api.finished(merge)).toMatchObject({
    outcome: "succeeded",
    mergeSha: git("rev-parse", "main"),
  });
  expect(agents.map((run) => run.finish)).toEqual([null, null, null]);
  expect(agents[2]?.calls, "the short slot never takes an agent").toEqual([]);
});

test("merges again when the base branch moves in the middle of a merge", async () => {
  const headSha = propose("helix/one", { "a.txt": "x\n" });
  const theirs = propose("someone-else", { "b.txt": "x\n" });
  git("checkout", "--quiet", "-b", "mine");
  const commands = world.watchGit({
    command: "update-ref",
    cwd: folder,
    args: ["update-ref", "refs/heads/main", theirs],
  });
  await world.start();
  const outcome = await world.api.finished(world.api.add(mergeJob(headSha, "merge")));
  expect(outcome.mergeSha).toBe(git("rev-parse", "main"));
  expect(git("log", "-1", "--format=%P", "main").split(" ")).toEqual([theirs, headSha]);
  expect(commands().filter((args) => args[0] === "update-ref" && args.includes("refs/heads/main"))).toHaveLength(2);
});
