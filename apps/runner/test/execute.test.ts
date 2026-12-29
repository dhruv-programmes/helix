import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS } from "@helix/contracts";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { FIXTURES, World } from "./support/world.ts";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(async () => {
  await world.close();
  expect(world.api.problems).toEqual([]);
});

/** The same run again, with an agent that does something else. */
const agent = (scenario: string) => ({
  kind: "command" as const,
  model: null,
  command: ["node", join(FIXTURES, "agent.mjs"), scenario, "{prompt_file}", "{workdir}"],
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("runs an agent, commits its work and reports what the checks really said", async () => {
  const folder = world.project();
  const base = world.git(folder, "rev-parse", "HEAD");
  await world.start();
  const run = world.api.add(
    world.execute(world.local(folder, { setupCommand: "node --version", lintCommand: "node -e 0" }), "fix"),
  );

  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded", failureReason: null });
  expect(run.started).toEqual([base]);
  const [proposal] = run.proposals;
  expect(proposal).toMatchObject({ agentClaimsSuccess: true, repeatedActions: false });
  expect(proposal?.agentSummary).toContain("Changed the sign in sum.");
  expect(proposal?.files).toEqual([
    expect.objectContaining({
      path: "src/sum.mjs",
      status: "modified",
      additions: 1,
      deletions: 1,
      isTest: false,
      outOfScope: false,
    }),
  ]);
  expect(proposal?.files[0]?.patch).toContain("+export const sum = (a, b) => a + b;");
  expect(proposal?.commits).toEqual([
    expect.objectContaining({ sha: proposal?.headSha, message: "SHOP-1: Totals are wrong", author: "HELIX Agent" }),
  ]);
  expect(proposal?.packageScripts).toMatchObject({ isComplete: true });

  expect(run.checks.map((report) => report.phase)).toEqual(["started", "finished"]);
  expect(run.checks[1]?.checks.map(({ kind, status, exitCode }) => [kind, status, exitCode])).toEqual([
    ["setup", "passed", 0],
    ["lint", "passed", 0],
    ["test", "passed", 0],
  ]);
  expect(run.checks[1]?.checks[2]?.output).toContain("sum(2, 2) is 4");
  expect(run.activities).toContain("Running node check.mjs");

  // The branch waits in the repository, and the working copy is gone.
  const { headBranch } = run.job as { headBranch: string };
  expect(world.git(folder, "rev-parse", headBranch)).toBe(proposal?.headSha);
  await vi.waitFor(() => expect(readdirSync(join(world.work, "work"))).toEqual([]));
});

test("gives the agent the files of the issue, and keeps them out of the change and the checks", async () => {
  const folder = world.project();
  await world.start();
  world.api.files.set("att_1", Buffer.from("a screenshot"));
  const files = [
    { id: "att_1", path: ".helix-files/1-login.png", size: 12 },
    { id: "att_gone", path: ".helix-files/2-trace.har", size: 5 },
    { id: "att_1", path: ".helix-files/../../outside.txt", size: 12 },
  ];
  const testCommand = `node -e "process.exit(require('fs').existsSync('.helix-files') ? 1 : 0)"`;
  const run = world.api.add(world.execute(world.local(folder, { testCommand }), "look", { files }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  const [proposal] = run.proposals;
  expect(proposal?.agentSummary).toContain("Files: 1-login.png\n1-login.png says a screenshot");
  expect(proposal?.agentSummary).toContain("I was told that one is missing.");
  expect(proposal?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
  expect(run.checks.at(-1)?.checks).toMatchObject([{ kind: "test", status: "passed" }]);
  expect(run.events.find((event) => event.title.includes("could not be fetched"))?.detail).toBe(
    ".helix-files/2-trace.har\n.helix-files/../../outside.txt",
  );
  expect(existsSync(join(world.work, "outside.txt"))).toBe(false);
});

test("leaves a repository alone that has a folder of that name", async () => {
  const folder = world.project();
  world.commit(folder, { ".helix-files/ours.txt": "ours\n" });
  await world.start();
  world.api.files.set("att_1", Buffer.from("theirs"));
  const files = [{ id: "att_1", path: ".helix-files/1-login.png", size: 6 }];
  const run = world.api.add(world.execute(world.local(folder), "look", { files }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.proposals[0]?.agentSummary).toContain("Files: ours.txt");
  expect(run.proposals[0]?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
});

test("never touches the checkout, index or branch of a local repository", async () => {
  const folder = world.project();
  world.write(folder, { "README.md": "# Unsaved work\n", "new.txt": "untracked\n" });
  world.write(folder, { "staged.txt": "staged\n" });
  world.git(folder, "add", "staged.txt");
  const look = () => [
    world.git(folder, "status", "--porcelain=v2", "--branch"),
    world.git(folder, "stash", "list"),
    readFileSync(join(folder, ".git", "config"), "utf8"),
    readFileSync(join(folder, "README.md"), "utf8"),
  ];
  const before = look();
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "fix"));
  await world.api.finished(run);
  await world.stop();
  expect(look()).toEqual(before);
  expect(world.git(folder, "worktree", "list").split("\n")).toHaveLength(1);
});

test("does not run what the agent wrote when the run may not run commands", async () => {
  await world.start();
  const permissions = { ...DEFAULT_AGENT_PERMISSIONS, runCommands: false };
  const run = world.api.add(world.execute(world.local(world.project()), "fix", { permissions }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.checks).toHaveLength(1);
  expect(run.checks[0]).toMatchObject({
    phase: "finished",
    checks: [{ kind: "test", status: "skipped", exitCode: null }],
  });
});

test("reports failing tests as failing although the agent claims success", async () => {
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "boast"));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.proposals[0]?.agentClaimsSuccess).toBe(true);
  expect(run.checks.at(-1)).toMatchObject({
    phase: "finished",
    checks: [{ kind: "test", status: "failed", exitCode: 3 }],
    summary: "Failed: Tests.",
  });
});

test("reports an empty proposal and runs no checks when nothing changed", async () => {
  const folder = world.project();
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "nothing"));
  await world.api.finished(run);
  expect(run.activities, "shown as it is, so without the marks").toContain("Looking at sum");
  expect(run.proposals[0]).toMatchObject({ files: [], commits: [], headSha: run.started[0], agentClaimsSuccess: null });
  expect(run.checks).toEqual([]);
  await world.stop();
  expect(world.git(folder, "branch", "--list", "helix/*")).toBe("");
});

test("does not blame the agent for what the setup command left behind", async () => {
  const folder = world.project();
  const setupCommand = `node -e "require('fs').writeFileSync('lock.txt','1');require('fs').appendFileSync('README.md','x')"`;
  await world.start();
  const idle = world.api.add(world.execute(world.local(folder, { setupCommand }), "nothing"));
  await world.api.finished(idle);
  expect(idle.proposals[0]?.files).toEqual([]);
  const busy = world.api.add(world.execute(world.local(folder, { setupCommand }), "fix"));
  await world.api.finished(busy);
  expect(busy.proposals[0]?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
});

test("fails before spending anything when setup does not work or the agent is missing", async () => {
  await world.start();
  const repository = world.local(world.project(), {
    setupCommand: "node -e \"console.log('no registry');process.exit(4)\"",
  });
  const broken = world.api.add(world.execute(repository, "fix"));
  const outcome = await world.api.finished(broken);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "setup_failed" });
  expect(outcome.failureDetail).toContain("no registry");
  const missing = world.api.add({
    ...world.execute(repository, "fix"),
    agent: { kind: "claude_code", model: null, command: [] },
  });
  expect(await world.api.finished(missing)).toMatchObject({ outcome: "failed", failureReason: "agent_missing" });
  expect(missing.started).toEqual([]);
});

test("reports a crash of the agent with what it said", async () => {
  const folder = world.project();
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "crash"));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "agent_error" });
  expect(outcome.failureDetail).toMatch(/exit code 7[\s\S]*no credits left/);
  expect(run.proposals).toEqual([]);
  await world.stop();
  expect(world.git(folder, "branch", "--list", "helix/*")).toBe("");
});

test("pauses without committing, and resumes in the same working copy", async () => {
  const folder = world.project();
  const repository = world.local(folder);
  await world.start();
  const job = world.execute(repository, "work");
  const first = world.api.add(job);
  await world.api.event(first, "ready");
  first.control = "pause";
  expect(await world.api.finished(first)).toMatchObject({ outcome: "paused", failureReason: null });
  expect(first.proposals).toEqual([]);
  expect(world.git(folder, "rev-parse", job.headBranch)).toBe(first.started[0]);
  // The unfinished work also survives a restart of the runner.
  await world.stop();
  expect(existsSync(join(world.work, "work", job.executionId, "notes with spaces.txt"))).toBe(true);

  await world.start();
  const next = world.execute(repository, "continue", {
    executionId: job.executionId,
    headBranch: job.headBranch,
    resume: { sessionRef: null, baseSha: first.started[0]!, headSha: null },
  });
  const second = world.api.add(next);
  expect(await world.api.finished(second)).toMatchObject({ outcome: "succeeded" });
  expect(second.proposals[0]?.files.map((file) => file.path)).toEqual(["notes with spaces.txt", "src/sum.mjs"]);
});

test("builds on the commits of an earlier run when asked to follow up", async () => {
  const folder = world.project();
  await world.start();
  const first = world.api.add(world.execute(world.local(folder), "fix"));
  await world.api.finished(first);
  const headSha = first.proposals[0]!.headSha;
  const resume = { sessionRef: "from-another-machine", baseSha: first.started[0]!, headSha };
  const second = world.api.add(world.execute(world.local(folder), "nothing", { resume }));
  await world.api.finished(second);
  expect(second.started).toEqual(first.started);
  expect(second.proposals[0]).toMatchObject({ headSha, files: [{ path: "src/sum.mjs" }] });
  const titles = second.events.map((event) => event.title);
  expect(titles).toContain(
    "This agent cannot continue an earlier session, so it starts a new one on the existing work",
  );
  expect(titles.some((title) => title.includes("continues its session"))).toBe(false);
});

test("tells an agent that cannot resume what is there, and claims no session for it", async () => {
  await world.start();
  const repository = world.local(world.project());
  const first = world.api.add(world.execute(repository, "session"));
  await world.api.finished(first);
  const { headSha } = first.proposals[0]!;
  const run = (resumeAt: string | null) =>
    world.api.add(
      world.execute(repository, "session", {
        resume: { sessionRef: "s-known", baseSha: first.started[0]!, headSha: resumeAt },
      }),
    );
  // The machine knows the session, but the command has no way to go back to it.
  const building = run(headSha);
  await world.api.finished(building);
  const said = JSON.stringify(building.events);
  expect(said).toContain("Told: you do not have the earlier session. It has what was committed earlier");
  expect(said).not.toContain("continues its session");

  const answered = run(null);
  await world.api.finished(answered);
  expect(answered.started).toEqual(first.started);
  expect(JSON.stringify(answered.events)).toContain("Told: nothing");
});

test("an answer without commits to go on from starts at the base branch as it is now", async () => {
  const folder = world.project();
  await world.start();
  const first = world.api.add(world.execute(world.local(folder), "nothing"));
  await world.api.finished(first);
  const tip = world.commit(folder, { "schema.sql": "create table orders ();\n" });
  const resume = { sessionRef: "session-1", baseSha: null, headSha: null };
  const answered = world.api.add(world.execute(world.local(folder), "fix", { resume }));
  await world.api.finished(answered);
  expect(first.started).not.toEqual([tip]);
  expect(answered.started).toEqual([tip]);
  expect(answered.proposals[0]?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
});

test("cancel stops the agent and everything it started", async () => {
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "family"));
  const event = await world.api.event(run, "grandchild ");
  const pid = Number(/grandchild (\d+)/.exec(`${event.title}\n${event.detail}`)?.[1]);
  expect(isAlive(pid)).toBe(true);
  run.control = "cancel";
  expect(await world.api.finished(run)).toMatchObject({ outcome: "canceled" });
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 10_000 });
  expect(run.proposals).toEqual([]);
});

/** The pids in the first event that says "left 12 34". Whatever happens, they do not outlive the test. */
async function leftBy(run: ReturnType<World["api"]["add"]>): Promise<number[]> {
  const event = await world.api.event(run, "left ");
  const pids = /left (\d+) (\d+)/.exec(`${event.title}\n${event.detail}`)!.slice(1).map(Number);
  onTestFinished(() => {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid);
  });
  return pids;
}

// A program in a process group of its own gets away on POSIX, where the group is all there is to go by.
describe.runIf(process.platform === "win32")("on Windows", () => {
  test.each(["succeeded", "canceled"])(
    "nothing an agent left in the background outlives a run that %s",
    async (end) => {
      const folder = world.project();
      if (end === "canceled") world.commit(folder, { "stay.txt": "" });
      // Somebody else's program with the same name and nothing to do with the run.
      const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
      onTestFinished(() => void stranger.kill());
      await world.start();
      const run = world.api.add(world.execute(world.local(folder), "leave"));
      const pids = await leftBy(run);
      if (end === "canceled") {
        expect(pids.map(isAlive)).toEqual([true, true]);
        run.control = "cancel";
      }
      expect(await world.api.finished(run)).toMatchObject({ outcome: end });
      expect(pids.map(isAlive)).toEqual([false, false]);
      expect(isAlive(stranger.pid!)).toBe(true);
    },
  );

  test("a folder that was in use when its run ended goes with the next start", async () => {
    const folder = world.project();
    await world.start();
    const job = world.execute(world.local(folder), "work");
    const run = world.api.add(job);
    await world.api.event(run, "ready");
    const copy = join(world.work, "work", job.executionId);
    // Somebody has a terminal open in there.
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore", cwd: copy });
    onTestFinished(() => void holder.kill());
    run.control = "cancel";
    expect(await world.api.finished(run)).toMatchObject({ outcome: "canceled" });
    await vi.waitFor(() => expect(world.log.join()).toContain("They are removed on the next start"), 20_000);
    await world.stop();
    expect(existsSync(copy)).toBe(true);
    const gone = new Promise((done) => holder.once("exit", done));
    holder.kill();
    await gone;
    await world.start();
    await vi.waitFor(() => expect(existsSync(copy)).toBe(false), 20_000);
    // It was canceled, so its work does not come back as a branch.
    expect(world.git(folder, "branch", "--list", "helix/*")).toBe("");
  });

  test("nothing a check left in the background outlives it, and its result stays its own", async () => {
    const folder = world.project();
    const brief = join(world.root, "brief.txt");
    writeFileSync(brief, "Fix the totals.");
    const testCommand = `node "${join(FIXTURES, "agent.mjs")}" leave "${brief}" .`;
    await world.start();
    const run = world.api.add(world.execute(world.local(folder, { testCommand }), "fix"));
    const pids = await leftBy(run);
    expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
    expect(pids.map(isAlive)).toEqual([false, false]);
    expect(run.checks.at(-1)?.checks).toMatchObject([{ status: "passed", exitCode: 0 }]);
  });
});

test("a talking agent is stopped with its next report, long before the next heartbeat", async () => {
  await world.start({ heartbeatMs: 60_000 });
  const run = world.api.add(world.execute(world.local(world.project()), "talk"));
  await world.api.event(run, "Still reading.");
  run.control = "cancel";
  expect(await world.api.finished(run)).toMatchObject({ outcome: "canceled" });
  expect(run.calls).not.toContain("heartbeat");
});

test("stopping the checks keeps the commits that were proposed", async () => {
  const folder = world.project();
  await world.start();
  const testCommand = "node -e \"console.log('checking');setInterval(() => {}, 60000)\"";
  const job = world.execute(world.local(folder, { testCommand }), "fix");
  const run = world.api.add(job);
  await world.api.until(() => run.checks.some((report) => report.phase === "started"));
  run.control = "cancel";
  expect(await world.api.finished(run)).toMatchObject({ outcome: "canceled" });
  expect(world.git(folder, "rev-parse", job.headBranch)).toBe(run.proposals[0]?.headSha);
});

test("a lost lease stops the work at once, and the next attempt carries on with it", async () => {
  const folder = world.project();
  await world.start();
  const job = world.execute(world.local(folder), "family");
  const run = world.api.add(job);
  const event = await world.api.event(run, "grandchild ");
  const pid = Number(/grandchild (\d+)/.exec(`${event.title}\n${event.detail}`)?.[1]);
  run.stale = true;
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 20_000 });
  writeFileSync(join(world.work, "work", job.executionId, "notes with spaces.txt"), "half done\n");
  const resume = { sessionRef: null, baseSha: run.started[0]!, headSha: null };
  const again = world.api.add({
    ...job,
    jobId: "job_again",
    leaseToken: "lease-again",
    resume,
    agent: agent("continue"),
  });
  expect(await world.api.finished(again)).toMatchObject({ outcome: "succeeded" });
  expect(again.proposals[0]?.files.map((file) => file.path)).toEqual(["notes with spaces.txt", "src/sum.mjs"]);
  expect(run.finish).toBeNull();
  expect(run.calls).not.toContain("finish");
});

test.each([
  ["heartbeat", "family", 40],
  ["events", "chatter", 60_000],
])("a token refused by the %s ends the agent and the runner", async (route, scenario, heartbeatMs) => {
  await world.start({ heartbeatMs });
  const job = world.execute(world.local(world.project()), scenario);
  const run = world.api.add(job);
  const event = await world.api.event(run, "grandchild ");
  const pid = Number(/grandchild (\d+)/.exec(`${event.title}\n${event.detail}`)?.[1]);
  world.api.intercept = (name) => (name === route || name === "finish" ? 401 : null);
  await expect(world.ended()).rejects.toThrow("Refused");
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 10_000 });
  expect(world.log.join("\n")).toContain("HELIX no longer accepts this runner's token, so job");
  expect(run.finish).toBeNull();
  // Whoever connects the runner again finds the work where it was.
  expect(existsSync(join(world.work, "work", job.executionId))).toBe(true);
});

test("an agent works on while HELIX has a problem of its own", async () => {
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "family"));
  const event = await world.api.event(run, "grandchild ");
  const pid = Number(/grandchild (\d+)/.exec(`${event.title}\n${event.detail}`)?.[1]);
  let failures = 0;
  world.api.intercept = () => {
    failures += 1;
    return 500;
  };
  await world.api.until(() => failures > 10);
  expect(isAlive(pid)).toBe(true);
  world.api.intercept = () => null;
  run.control = "cancel";
  expect(await world.api.finished(run)).toMatchObject({ outcome: "canceled" });
});

test("saves what a paused run had changed when nobody resumed it for a week", async () => {
  const folder = world.project();
  await world.start();
  const job = world.execute(world.local(folder), "work");
  const first = world.api.add(job);
  await world.api.event(first, "ready");
  first.control = "pause";
  await world.api.finished(first);
  await world.stop();
  const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(join(world.work, "state", `${job.executionId}.json`), longAgo, longAgo);

  await world.start();
  await vi.waitFor(() => expect(existsSync(join(world.work, "work", job.executionId))).toBe(false));
  const resume = { sessionRef: null, baseSha: first.started[0]!, headSha: null };
  const second = world.api.add({
    ...job,
    jobId: "job_again",
    leaseToken: "lease-again",
    resume,
    agent: agent("continue"),
  });
  expect(await world.api.finished(second)).toMatchObject({ outcome: "succeeded" });
  expect(second.proposals[0]?.files.map((file) => file.path)).toEqual(["notes with spaces.txt", "src/sum.mjs"]);
});

test("work that was saved on the branch outlives an attempt that fails at once", async () => {
  const folder = world.project();
  await world.start();
  const job = world.execute(world.local(folder), "work");
  const first = world.api.add(job);
  await world.api.event(first, "ready");
  first.control = "pause";
  await world.api.finished(first);
  await world.stop();
  const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(join(world.work, "state", `${job.executionId}.json`), longAgo, longAgo);
  await world.start();
  await vi.waitFor(() => expect(existsSync(join(world.work, "work", job.executionId))).toBe(false));

  const resume = { sessionRef: null, baseSha: first.started[0]!, headSha: null };
  const again = (n: number, change: object) =>
    world.api.finished(
      world.api.add({ ...job, jobId: `job_again_${n}`, leaseToken: `lease-again-${n}`, resume, ...change }),
    );
  // Once before the agent gets to work, and once after it.
  const failures = [
    { repository: world.local(folder, { setupCommand: "node -e process.exit(3)" }), agent: agent("fix") },
    { agent: agent("crash") },
  ];
  for (const [n, change] of failures.entries()) {
    const outcome = await again(n, change);
    expect(outcome).toMatchObject({ outcome: "failed" });
    expect(outcome.failureDetail).toContain(`is on the branch ${job.headBranch}`);
    expect(outcome.unfinished?.files.map((file) => file.path)).toEqual(["notes with spaces.txt"]);
  }
  await world.stop();
  expect(world.git(folder, "show", `${job.headBranch}:notes with spaces.txt`)).toBe("half done");
});

test("commits the work of an agent that was stopped in the middle of a git command", async () => {
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "interrupted"));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded", failureReason: null });
  expect(run.proposals[0]?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
});

test("keeps the folder of finished work that could not be committed, and says where it is", async () => {
  const folder = world.project();
  const job = world.execute(world.local(folder), "fix");
  const copy = join(world.work, "work", job.executionId);
  world.watchGit({ command: "commit", cwd: copy, args: ["config", "core.bare", "true"] });
  await world.start();
  const outcome = await world.api.finished(world.api.add(job));
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "internal" });
  expect(outcome.failureDetail).toContain(`They are still in ${copy} on this runner.`);
  await world.stop();
  expect(readFileSync(join(copy, "src/sum.mjs"), "utf8")).toContain("a + b");
});

test("a copy whose work cannot be saved stays until it can", async () => {
  const folder = world.project();
  await world.start();
  const job = world.execute(world.local(folder), "work");
  const run = world.api.add(job);
  await world.api.event(run, "ready");
  run.control = "pause";
  await world.api.finished(run);
  await world.stop();
  const record = join(world.work, "state", `${job.executionId}.json`);
  const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
  utimesSync(record, longAgo, longAgo);
  const copy = join(world.work, "work", job.executionId);

  // The repository is on a drive that is not connected.
  renameSync(folder, `${folder} away`);
  await world.start();
  await vi.waitFor(() => expect(world.log.join("\n")).toContain("could not be saved, so its folder stays"));
  await world.stop();
  expect(existsSync(join(copy, "notes with spaces.txt"))).toBe(true);

  renameSync(`${folder} away`, folder);
  await world.start();
  await vi.waitFor(() => expect(existsSync(copy)).toBe(false), { timeout: 10_000 });
  expect(world.git(folder, "show", `${job.headBranch}:notes with spaces.txt`)).toBe("half done");
});

test("tells the agent when the commits its brief speaks of are not on this machine", async () => {
  const folder = world.project();
  await world.start();
  const baseSha = world.git(folder, "rev-parse", "HEAD");
  const resume = { sessionRef: null, baseSha, headSha: "d".repeat(40) };
  const prompt = "Fix the totals. The working copy already contains the changes from that run.";
  const run = world.api.add(world.execute(world.local(folder), "session", { resume, prompt }));
  await world.api.finished(run);
  expect(run.started).toEqual([baseSha]);
  expect(JSON.stringify(run.events)).toContain("Warned: the commits of the earlier run are not on this machine");
});

test("stopping the runner pauses a running agent", async () => {
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "work"));
  await world.api.event(run, "ready");
  await world.stop();
  expect(run.finish).toMatchObject({
    outcome: "paused",
    failureDetail: "The runner was stopped. The run goes on once it is back.",
  });
});

test("closing the runner while the finished work is committed leaves it for the next attempt", async () => {
  const folder = world.project();
  // Adding a file takes a moment, as in a large repository.
  world.git(
    folder,
    "config",
    "filter.slow.clean",
    'node -e "setTimeout(() => process.stdin.pipe(process.stdout), 3000)"',
  );
  world.git(folder, "config", "filter.slow.smudge", "cat");
  world.write(folder, { ".git/info/attributes": "src/sum.mjs filter=slow\n" });
  await world.start();
  const job = world.execute(world.local(folder), "fix");
  const run = world.api.add(job);
  const copy = join(world.work, "work", job.executionId);
  const isFixed = () => readFileSync(join(copy, "src/sum.mjs"), "utf8").includes("a + b");
  await vi.waitFor(() => expect(existsSync(join(copy, ".git/index.lock")) && isFixed()).toBe(true), {
    timeout: 20_000,
    interval: 5,
  });
  await world.stop();
  expect(run.proposals).toEqual([]);
  expect(run.finish).toBeNull();
  expect(isFixed()).toBe(true);

  world.write(folder, { ".git/info/attributes": "" });
  world.write(copy, { ".git/info/attributes": "" });
  await world.start();
  const resume = { sessionRef: null, baseSha: run.started[0]!, headSha: null };
  const again = world.api.add({
    ...job,
    jobId: "job_again",
    leaseToken: "lease-again",
    resume,
    agent: agent("nothing"),
  });
  await world.api.finished(again);
  expect(again.proposals[0]?.files.map((file) => file.path)).toEqual(["src/sum.mjs"]);
});

test("a paused run keeps its work when HELIX cannot be told that it goes on", async () => {
  const folder = world.project();
  await world.start();
  const job = world.execute(world.local(folder), "work");
  const first = world.api.add(job);
  await world.api.event(first, "ready");
  first.control = "pause";
  await world.api.finished(first);
  const notes = join(world.work, "work", job.executionId, "notes with spaces.txt");
  const resume = { sessionRef: null, baseSha: first.started[0]!, headSha: null };
  const again = (n: number) =>
    world.api.add({
      ...job,
      jobId: `job_again_${n}`,
      leaseToken: `lease-again-${n}`,
      resume,
      agent: agent("continue"),
    });

  // The runner is closed while HELIX is restarting.
  let asked = 0;
  world.api.intercept = (route) => {
    if (route !== "started") return null;
    asked++;
    return 503;
  };
  const second = again(1);
  await world.api.until(() => asked > 1);
  await world.stop();
  expect(second.finish).toBeNull();
  expect(existsSync(notes)).toBe(true);

  // HELIX refuses for good, so the run ends, and what it had goes along.
  world.api.intercept = (route) => (route === "started" ? 400 : null);
  await world.start();
  const outcome = await world.api.finished(again(2));
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "internal" });
  expect(outcome.failureDetail).toContain(`is on the branch ${job.headBranch}`);
  expect(outcome.unfinished?.files.map((file) => file.path)).toEqual(["notes with spaces.txt"]);
  expect(world.git(folder, "show", `${job.headBranch}:notes with spaces.txt`)).toBe("half done");
});

test("stops at the time limit", async () => {
  const folder = world.project();
  await world.start({ minuteMs: 1500 });
  const limits = { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 1 };
  const run = world.api.add(world.execute(world.local(folder), "work", { limits }));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "timeout" });
  const { headBranch } = run.job;
  expect(outcome.failureDetail).toBe(
    `The agent was stopped after 1 minute. What it had changed until then is on the branch ${headBranch} in ${folder}, unchecked.`,
  );
  // Nobody has to pay for the same work twice.
  expect(world.git(folder, "show", `${headBranch}:notes with spaces.txt`)).toBe("half done");
  expect(run.proposals).toEqual([]);
  // HELIX hears which commit it is and what is in it, so that a new run can go on from there.
  const headSha = world.git(folder, "rev-parse", headBranch);
  expect(outcome.unfinished).toMatchObject({ headSha, commits: [{ sha: headSha }] });
  expect(outcome.unfinished?.files.map((file) => file.path)).toContain("notes with spaces.txt");
  const resume = { sessionRef: null, baseSha: run.started[0]!, headSha };
  const next = world.api.add(world.execute(world.local(folder), "nothing", { resume }));
  await world.api.finished(next);
  expect(next.proposals[0]).toMatchObject({ headSha });
});

test("ends a run although HELIX refuses the work it left", async () => {
  const finishes: number[] = [];
  world.api.intercept = (route) => (route === "finish" && finishes.push(1) <= 2 ? 413 : null);
  await world.start({ minuteMs: 1500 });
  const limits = { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 1 };
  const run = world.api.add(world.execute(world.local(world.project()), "work", { limits }));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "timeout" });
  expect(outcome.unfinished).toBeUndefined();
  expect(finishes).toHaveLength(3);
});

test.each([
  ["loop", "loop_detected", "same call 4 times"],
  ["alternate", "loop_detected", "same two calls 4 times"],
  ["spend", "budget_exceeded", "$1.25 of $1.00"],
])("stops an agent in the scenario %s", async (scenario, reason, detail) => {
  await world.start();
  const limits = { ...DEFAULT_EXECUTION_LIMITS, maxRepeats: 4, maxCostUsd: 1 };
  const run = world.api.add(world.execute(world.local(world.project()), scenario, { limits }));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: reason });
  expect(outcome.failureDetail).toContain(detail);
  expect(run.proposals).toEqual([]);
});

test("names the limit a person set and all that was used of it, also after a pause", async () => {
  await world.start({ minuteMs: 1500 });
  const set = { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 30, maxCostUsd: 2 };
  const whole = {
    limits: set,
    usage: { inputTokens: null, outputTokens: null, costUsd: 0.9, turns: null, toolCalls: 3 },
    minutes: 29.2,
  };
  const limits = { ...set, maxMinutes: 1, maxCostUsd: 1.1 };
  const repository = world.local(world.project());
  const spent = world.api.add(world.execute(repository, "spend", { limits, whole }));
  expect((await world.api.finished(spent)).failureDetail).toContain("The agent reported $2.15 of $2.00 allowed.");
  const slow = world.api.add(world.execute(repository, "work", { limits, whole }));
  expect((await world.api.finished(slow)).failureDetail).toContain(
    "The agent was stopped after 30 minutes in all, of 30 minutes allowed.",
  );
});

test("does not wait for what an agent left running after its answer", async () => {
  await world.start({ minuteMs: 1500 });
  const run = world.api.add(world.execute(world.local(world.project()), "linger"));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.proposals[0]).toMatchObject({ agentClaimsSuccess: true, agentSummary: "Fixed.\n\nOutcome: solved" });
});

test.each([
  ["offline", "got no answer from its model server for 5 minutes"],
  ["refused", "refused Claude Code's sign-in (401)"],
])("says what is wrong when an agent is %s", async (scenario, detail) => {
  await world.start({ minuteMs: 300 });
  const run = world.api.add(world.execute(world.local(world.project()), scenario));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "agent_error" });
  expect(outcome.failureDetail).toContain(detail);
  expect(run.activities.join()).toContain("Trying again, attempt");
});

test("keeps secrets out of everything it reports, stores or logs", async () => {
  const folder = world.project();
  const credentials = {
    gitToken: "plain-git-token-4711",
    mcpToken: "plain-mcp-token-0815",
  };
  const patterns = ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345"];
  const secrets = [
    ...Object.values(credentials).filter((value) => !value.startsWith("http")),
    world.api.token,
    "lease-token-1",
    "do-not-pass-this-on",
  ];
  const prompt = `Fix the totals.\n${[credentials.gitToken, credentials.mcpToken, world.api.token, "lease-token-1", ...patterns].join("\n")}`;
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "leak", { credentials, prompt }));
  await world.api.finished(run);
  await world.stop();

  const environment = run.events
    .map((event) => event.detail ?? "")
    .find((detail) => detail.includes('"PATH"') || detail.includes('"Path"'));
  expect(environment).toBeDefined();
  expect(environment).not.toMatch(/HELIX_/);
  // On Windows the agent has a small temporary folder of its own, because Codex's sandbox works through all of it.
  if (process.platform === "win32") expect(environment).toMatch(/"TEMP":\s*"[^"]*private[^"]*tmp"/);
  // Every call carries the lease token, as it should. It must not be anywhere else.
  const reported = JSON.stringify(
    [run.events, run.proposals, run.checks, run.finish, run.activities, world.log],
    (key, value: unknown) => (key === "leaseToken" ? undefined : value),
  );
  for (const secret of secrets) expect(reported).not.toContain(secret);
  // In a diff a reviewer has to see a credential the change adds. In output nobody does.
  expect(JSON.stringify(run.events)).not.toContain(patterns[0]);
  expect(run.proposals[0]?.files.find((file) => file.path === "README.md")?.patch).toContain(patterns[0]);
  expect(readFileSync(join(folder, ".git", "config"), "utf8")).not.toContain(credentials.gitToken);
  expect(readdirSync(join(world.work, "private"))).toEqual([]);
});

test("marks files outside the allowed paths, and protected ones", async () => {
  await world.start();
  const repository = world.local(world.project(), { protectedPaths: ["src/**"] });
  const permissions = { ...DEFAULT_AGENT_PERMISSIONS, allowedPaths: ["src/**", "*.md"] };
  const run = world.api.add(world.execute(repository, "spread", { permissions }));
  await world.api.finished(run);
  expect(
    run.proposals[0]?.files.map(({ path, oldPath, status, outOfScope }) => [path, oldPath, status, outOfScope]),
  ).toEqual([
    ["GUIDE.md", "README.md", "renamed", false],
    ["secret stuff/keys.txt", null, "added", true],
    ["src/sum.mjs", null, "modified", true],
  ]);
});

test("collects commits the agent made on a branch of its own, plus what it left behind", async () => {
  const folder = world.project();
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "commitItself"));
  await world.api.finished(run);
  const [proposal] = run.proposals;
  expect(proposal?.agentClaimsSuccess).toBe(false);
  expect(proposal?.commits.map((commit) => commit.message)).toEqual([
    "Add instead of subtract",
    "SHOP-1: Totals are wrong",
  ]);
  expect(proposal?.files.map((file) => [file.path, file.status])).toEqual([
    ["check.mjs", "deleted"],
    ["src/sum.mjs", "modified"],
  ]);
  expect(world.git(folder, "rev-parse", (run.job as { headBranch: string }).headBranch)).toBe(proposal?.headSha);
});

test("ends a run that edits although it was only allowed to look", async () => {
  const folder = world.project();
  await world.start();
  const permissions = { ...DEFAULT_AGENT_PERMISSIONS, editFiles: false };
  const run = world.api.add(world.execute(world.local(folder), "fix", { permissions }));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "policy_violation" });
  expect(outcome.failureDetail).toContain("src/sum.mjs");
  expect(run.proposals).toEqual([]);
});

test("the agent cannot push", async () => {
  const folder = world.project();
  const remote = join(world.root, "remote.git");
  world.git(world.root, "init", "--quiet", "--bare", remote);
  world.git(folder, "remote", "add", "origin", "https://127.0.0.1:9/shop.git");
  await world.start();
  const run = world.api.add(world.execute(world.local(folder), "push"));
  await world.api.finished(run);
  const output = run.events.map((event) => `${event.title}\n${event.detail ?? ""}`).join("\n");
  expect(output).toMatch(/helix-does-not-push/);
  expect(output).toMatch(/push ended with 128/);
});

test("refuses local repositories outside the allowed folders, also through a link or a parent", async () => {
  const folder = world.project();
  const elsewhere = join(world.root, "elsewhere");
  world.git(world.root, "clone", "--quiet", folder, elsewhere);
  world.git(world.root, "init", "--quiet");
  world.write(world.projects, { "inside/file.txt": "part of a repository further up\n" });
  await world.start();
  symlinkSync(elsewhere, join(world.projects, "link"), "junction");
  symlinkSync(join(world.root, "gone"), join(world.projects, "dangling"), "junction");
  for (const location of [
    elsewhere,
    join(world.projects, "..", "elsewhere"),
    join(world.projects, "inside"),
    // Nothing is said about what exists elsewhere, also not through a link.
    join(world.root, "missing"),
    join(world.projects, "link", "missing"),
    join(world.projects, "dangling"),
  ]) {
    const run = world.api.add(world.execute(world.local(location), "fix"));
    const outcome = await world.api.finished(run);
    // Another machine may have the folder, so this one only declines.
    expect(outcome).toMatchObject({ outcome: "declined", failureReason: "setup_failed" });
    expect(outcome.failureDetail).toContain("--allow-path");
  }
});

test("says so when an allowed folder has nothing at the address", async () => {
  await world.start();
  for (const location of [join(world.projects, "missing"), join(world.projects, "missing", "deeper")]) {
    const run = world.api.add(world.execute(world.local(location), "fix"));
    expect(await world.api.finished(run)).toMatchObject({
      outcome: "declined",
      failureReason: "setup_failed",
      failureDetail: `There is no folder at ${location} on this runner's machine.`,
    });
  }
});

test("leaves a branch of the same name alone when it holds someone's commits", async () => {
  const folder = world.project();
  const job = world.execute(world.local(folder), "fix");
  world.git(folder, "checkout", "--quiet", "-b", job.headBranch);
  const theirs = world.commit(folder, { "mine.txt": "mine\n" });
  world.git(folder, "checkout", "--quiet", "main");
  await world.start();
  const run = world.api.add(job);
  expect((await world.api.finished(run)).failureDetail).toContain("already exists");
  await world.stop();
  expect(world.git(folder, "rev-parse", job.headBranch)).toBe(theirs);
});

test("delivers every event once HELIX is reachable again, and shrinks a proposal it finds too large", async () => {
  let refusals = 3;
  let tooLarge = 1;
  world.api.intercept = (route) => {
    if (route === "events" && refusals-- > 0) return 503;
    if (route === "proposal" && tooLarge-- > 0) return 413;
    return null;
  };
  await world.start();
  const run = world.api.add(world.execute(world.local(world.project()), "fix"));
  await world.api.finished(run);
  expect(run.events[0]?.seq).toBe(0);
  expect(run.proposals).toHaveLength(1);
});

test("ends with a clear message when HELIX refuses the token or moved elsewhere", async () => {
  await world.api.start();
  for (const [status, message] of [
    [401, "Refused"],
    [302, "Set --url to the address HELIX really has"],
  ] as const) {
    world.api.intercept = () => status;
    await expect(world.run()).rejects.toThrow(message);
  }
});
