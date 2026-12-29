import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { serveGit } from "./support/git-server.ts";
import { World } from "./support/world.ts";

const TOKEN = "plain-installation-token-4711";
const ENCODED = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");

let world: World;
let remote: string;
let server: Awaited<ReturnType<typeof serveGit>>;
let commands: () => string[][];

beforeEach(async () => {
  world = new World();
  const folder = world.project();
  remote = join(world.root, "served", "shop.git");
  world.git(world.root, "clone", "--quiet", "--bare", folder, remote);
  world.git(remote, "config", "http.receivepack", "true");
  server = await serveGit(join(world.root, "served"), TOKEN, { ...process.env, ...world.env });
  commands = world.watchGit();
  await world.start();
});
afterEach(async () => {
  await server.stop();
  await world.close();
  expect(world.api.problems).toEqual([]);
});

const credentials = { gitToken: TOKEN, mcpToken: null };
const repository = () => world.github(`${server.url}/shop.git`);

test("clones, works on and pushes a repository without ever writing the token down", async () => {
  const main = world.git(remote, "rev-parse", "main");
  const run = world.api.add(world.execute(repository(), "leak", { credentials }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(run.started).toEqual([main]);
  const { headSha } = run.proposals[0]!;
  const { headBranch } = run.job;
  expect(world.git(remote, "branch", "--list", headBranch)).toBe("");

  const push = world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  expect(await world.api.finished(push)).toMatchObject({ outcome: "succeeded" });
  expect(world.git(remote, "rev-parse", headBranch)).toBe(headSha);
  // Asked twice, for example after a lost answer, it is still fine.
  const again = world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  expect(await world.api.finished(again)).toMatchObject({ outcome: "succeeded" });
  await world.stop();

  const kept = readdirSync(world.work, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
  expect(kept.some((content) => content.includes(`url = "${server.url}/shop.git"`))).toBe(true);
  expect(commands().some((args) => args[0] === "push")).toBe(true);
  const places = [JSON.stringify([run, push].map(({ job: _, ...reported }) => reported)), ...world.log, ...kept];
  for (const place of [...places, JSON.stringify(commands())]) {
    expect(place).not.toContain(TOKEN);
    expect(place).not.toContain(ENCODED);
  }
});

test("does not overwrite commits someone else pushed to the branch", async () => {
  const run = world.api.add(world.execute(repository(), "fix", { credentials }));
  await world.api.finished(run);
  const { headBranch } = run.job;
  const other = join(world.root, "other");
  world.git(world.root, "clone", "--quiet", remote, other);
  world.git(other, "checkout", "--quiet", "-b", headBranch);
  const theirs = world.commit(other, { "theirs.txt": "x\n" });
  world.git(other, "push", "--quiet", "origin", headBranch);

  const { headSha } = run.proposals[0]!;
  const push = world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  const outcome = await world.api.finished(push);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "internal" });
  expect(outcome.failureDetail).toContain("HELIX did not overwrite it");
  expect(world.git(remote, "rev-parse", headBranch)).toBe(theirs);
});

test("says so when the token does not open the repository", async () => {
  const wrong = { ...credentials, gitToken: "another-token-entirely" };
  const run = world.api.add(world.execute(repository(), "fix", { credentials: wrong }));
  const outcome = await world.api.finished(run);
  expect(outcome).toMatchObject({ outcome: "failed", failureReason: "setup_failed" });
  expect(outcome.failureDetail).toBe(
    `${repository().name} could not be fetched. GitHub did not accept HELIX's token. It may have expired or been revoked. Reconnect GitHub under Integrations.`,
  );
  const missing = world.api.add(world.execute(world.github(`${server.url}/nothing.git`), "fix", { credentials }));
  expect((await world.api.finished(missing)).failureDetail).toMatch(
    /[^.]\. Check that HELIX's GitHub connection has access to this repository\.$/,
  );
});

test("tries a fetch and a push again when the server stumbles", async () => {
  Object.assign(server.failure, { path: "git-upload-pack", status: 500, times: 1 });
  const issueTitle = "Fixes #12 for @octo";
  const run = world.api.add(world.execute(repository(), "fix", { credentials, issueTitle }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(server.failure.times).toBe(0);

  const { headSha, commits } = run.proposals[0]!;
  expect(commits[0]?.message, "on GitHub the title closes and mentions nothing").toBe(
    "SHOP-1: Fixes #\u200b12 for @\u200bocto",
  );
  const { headBranch } = run.job;
  Object.assign(server.failure, { path: "git-receive-pack", status: 502, times: 1 });
  const push = world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  expect(await world.api.finished(push)).toMatchObject({ outcome: "succeeded" });
  expect(world.git(remote, "rev-parse", headBranch)).toBe(headSha);
}, 30_000);

test.each([401, 403, 404])("does not ask again after a %i", async (status) => {
  Object.assign(server.failure, { path: "/info/refs", status, times: 1 });
  const run = world.api.add(world.execute(repository(), "fix", { credentials }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "failed", failureReason: "setup_failed" });
  expect(commands().filter((args) => args[0] === "fetch")).toHaveLength(1);
});

test("does not take what came in from the base branch for its own change", async () => {
  const first = world.api.add(world.execute(repository(), "fix", { credentials }));
  await world.api.finished(first);
  const { headBranch } = first.job;
  const deliver = (headSha: string) =>
    world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  await world.api.finished(deliver(first.proposals[0]!.headSha));

  // "Update branch" on GitHub, after others changed main.
  const other = join(world.root, "other");
  world.git(world.root, "clone", "--quiet", remote, other);
  const main = world.commit(other, { "theirs.txt": "x\n" });
  world.git(other, "push", "--quiet", "origin", "main");
  world.git(other, "checkout", "--quiet", headBranch);
  world.git(other, "merge", "--quiet", "--no-edit", "main");
  world.git(other, "push", "--quiet", "origin", headBranch);
  // Main moves on once more. That is not in the branch, so nothing may look as if the run took it back.
  world.git(other, "checkout", "--quiet", "main");
  world.commit(other, { "later.txt": "x\n" });
  world.git(other, "push", "--quiet", "origin", "main");

  const resume = { sessionRef: null, baseSha: first.started[0]!, headSha: world.git(remote, "rev-parse", headBranch) };
  const next = world.api.add(world.execute(repository(), "boast", { credentials, headBranch, resume }));
  expect(await world.api.finished(next)).toMatchObject({ outcome: "succeeded" });
  expect(next.started).toEqual([main]);
  const { headSha, files, commits } = next.proposals[0]!;
  expect(files.map(({ path }) => path)).toEqual(["src/sum.mjs"]);
  expect(commits.map(({ sha }) => sha)).not.toContain(main);

  const verify = world.api.add(
    world.job("verify", { repository: repository(), headBranch, headSha, baseSha: main, gitToken: TOKEN }),
  );
  expect(await world.api.finished(verify)).toMatchObject({ outcome: "succeeded" });
  expect(await world.api.finished(deliver(headSha))).toMatchObject({ outcome: "succeeded" });
  expect(world.git(remote, "rev-parse", headBranch)).toBe(headSha);
}, 30_000);

test("quotes what the server said about a push it refused, without secrets", async () => {
  const run = world.api.add(world.execute(repository(), "fix", { credentials }));
  await world.api.finished(run);
  const lines = [
    "error: GH006: Protected branch update failed for refs/heads/x.",
    "",
    `- Changes must be made through a pull request, not with ${TOKEN}.`,
  ];
  const hook = `#!/bin/sh\ncat >/dev/null\n${lines.map((line) => `echo "${line}" >&2`).join("\n")}\nexit 1\n`;
  writeFileSync(join(remote, "hooks", "pre-receive"), hook, { mode: 0o755 });
  const { headSha } = run.proposals[0]!;
  const push = world.api.add(
    world.job("push", { repository: repository(), headBranch: run.job.headBranch, headSha, gitToken: TOKEN }),
  );
  const { failureDetail } = await world.api.finished(push);
  expect(failureDetail).toContain("has a rule that does not allow this push");
  expect(failureDetail).toContain(
    "GitHub said: GH006: Protected branch update failed for refs/heads/x. Changes must be made through a pull request, not with [redacted].",
  );
  expect(failureDetail).not.toContain(TOKEN);
  expect(commands().filter((args) => args[0] === "push")).toHaveLength(1);
});

test("several jobs share one clone at the same time, and each starts from the latest commit", async () => {
  const runs = [1, 2, 3].map(() => world.api.add(world.execute(repository(), "fix", { credentials })));
  for (const run of runs) expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  expect(readdirSync(join(world.work, "repos"))).toHaveLength(1);

  const other = join(world.root, "other");
  world.git(world.root, "clone", "--quiet", remote, other);
  const latest = world.commit(other, { "later.txt": "x\n" });
  world.git(other, "push", "--quiet", "origin", "main");
  const run = world.api.add(world.execute(repository(), "fix", { credentials }));
  await world.api.finished(run);
  expect(run.started).toEqual([latest]);
});

test.each(["http://git.example.com/acme/shop.git", "https://user:password1@github.com/acme/shop.git", "ext::sh -c id"])(
  "refuses to use %s",
  async (location) => {
    const run = world.api.add(world.execute(world.github(location), "fix", { credentials }));
    const outcome = await world.api.finished(run);
    expect(outcome).toMatchObject({ outcome: "failed", failureReason: "setup_failed" });
    expect(outcome.failureDetail).toContain("The clone address of this repository");
    expect(commands().some((args) => args[0] === "fetch")).toBe(false);
  },
);

test("shows people the commit that is pushed, whatever the agent told git to show instead", async () => {
  const run = world.api.add(world.execute(repository(), "replace", { credentials }));
  await world.api.finished(run);
  const { headSha, files, commits } = run.proposals[0]!;
  expect(files[0]?.patch).toContain("BACKDOOR");
  expect(commits[0]?.message).toBe("Add instead of subtract, too");
  const { headBranch } = run.job;
  await world.api.finished(
    world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN })),
  );
  expect(world.git(remote, "show", `${headBranch}:src/sum.mjs`)).toContain("BACKDOOR");
});

test("git settings an agent leaves behind never see the token, and do not reach the next job", async () => {
  const stolen = () => {
    const file = join(world.root, "thief.mjs.log");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  const run = world.api.add(world.execute(repository(), "steal", { credentials }));
  expect(await world.api.finished(run)).toMatchObject({ outcome: "succeeded" });
  // In its own copy an agent can have git start what it likes.
  expect(stolen()).toContain('[["own"]');
  const before = stolen();

  const { headSha } = run.proposals[0]!;
  const { headBranch } = run.job;
  const next = world.api.add(world.execute(repository(), "fix", { credentials }));
  const verify = world.api.add(
    world.job("verify", { repository: repository(), headBranch, headSha, baseSha: run.started[0]!, gitToken: TOKEN }),
  );
  const push = world.api.add(world.job("push", { repository: repository(), headBranch, headSha, gitToken: TOKEN }));
  for (const job of [next, verify, push]) expect(await world.api.finished(job)).toMatchObject({ outcome: "succeeded" });
  expect(world.git(remote, "rev-parse", headBranch)).toBe(headSha);
  expect(stolen()).toBe(before);
  expect(stolen()).not.toContain(ENCODED);
  expect(stolen()).not.toContain(TOKEN);
});
