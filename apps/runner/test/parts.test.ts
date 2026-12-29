import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readCommand } from "../src/config.ts";
import { changedFiles, withinBudget } from "../src/diff.ts";
import { doctor } from "../src/doctor.ts";
import { checkBranch, Git } from "../src/git.ts";
import { isOutOfScope, isTestPath } from "../src/glob.ts";
import { lockWorkDir } from "../src/lock.ts";
import { LoopDetector } from "../src/loops.ts";
import { readPackageScripts } from "../src/package-scripts.ts";
import { findProgram, run } from "../src/process.ts";
import { Redactor } from "../src/redact.ts";
import { capped, LineReader } from "../src/text.ts";
import { World } from "./support/world.ts";

const TOKEN = "hlx_run_0123456789abcdef";
const WINDOWS = process.platform === "win32";

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => world.close());

describe("command line", () => {
  const read = (argv: string[], env = {}) => {
    const command = readCommand(argv, env);
    if (command.command !== "run") throw new Error(`Expected a run, got ${command.command}`);
    return command;
  };

  test("reads the environment, and options win over it", () => {
    const separator = WINDOWS ? ";" : ":";
    const [one, two] = WINDOWS ? ["C:\\one", "C:\\two"] : ["/one", "/two"];
    const env = {
      HELIX_URL: "https://a.test/",
      HELIX_RUNNER_TOKEN: TOKEN,
      HELIX_ALLOW_PATHS: `${one}${separator}${two}`,
    };
    const { config, warnings } = read([], env);
    expect(config).toMatchObject({ url: "https://a.test", token: TOKEN, concurrency: 1, allowPaths: [one, two] });
    expect(warnings).toEqual([]);
    expect(
      read(["--url", "https://b.test/helix/", "--allow-path", two!, "--concurrency", "3"], env).config,
    ).toMatchObject({
      url: "https://b.test/helix",
      concurrency: 3,
      allowPaths: [two],
    });
  });

  test("offers only the agents it is told to", () => {
    const env = { HELIX_URL: "https://a.test", HELIX_RUNNER_TOKEN: TOKEN };
    expect(read([], env).config.agents).toBeNull();
    expect(read([], { ...env, HELIX_AGENTS: "codex, command" }).config.agents).toEqual(["codex", "command"]);
    expect(read(["--agents", "codex"], { ...env, HELIX_AGENTS: "command" }).config.agents).toEqual(["codex"]);
    expect(() => read(["--agents", "codx"], env)).toThrow('"codx" is not an agent');
  });

  test("warns about a token other programs can read, and about an unencrypted address", () => {
    const { warnings } = read(["--url", "http://helix.test", "--token", TOKEN]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join()).not.toContain(TOKEN);
    expect(read(["--url", "http://localhost:4000"], { HELIX_RUNNER_TOKEN: TOKEN }).warnings).toEqual([]);
  });

  test.each([
    [[], "--url or HELIX_URL"],
    [["--url", "https://a.test"], "HELIX_RUNNER_TOKEN"],
    [["--url", "helix"], "not an address"],
    [["--url", "https://a.test", "--token", "hlx_pat_x"], "not a runner token"],
    [["--concurrency", "0"], "from 1 to 32"],
    [["--tokn", "x"], "--tokn"],
    [["start"], 'Unknown command "start"'],
  ])("%j is refused with advice", (argv, message) => expect(() => readCommand(argv, {})).toThrow(message));
});

test("reads the scripts of every package.json before and after a change", async () => {
  const folder = world.project();
  const manifest = (scripts: unknown, more = {}) => JSON.stringify({ name: "x", scripts, ...more });
  const base = world.commit(folder, {
    "package.json": manifest({ test: "node --test", odd: 3 }),
    "gone/package.json": manifest({ test: "a" }),
    "apps/web/package.json": `\uFEFF${manifest({ test: "node scripts/check.mjs" })}`,
    "node_modules/dep/package.json": manifest({ test: "b" }),
  });
  world.git(folder, "rm", "--quiet", "gone/package.json");
  const head = world.commit(folder, {
    "package.json": manifest({ test: "exit 0 # hunter2hunter2" }),
    "new/package.json": manifest(undefined),
  });
  const git = new Git(folder, { env: world.env });
  const redactor = new Redactor(["hunter2hunter2"]);
  const read = async (from: string, to: string) => {
    const files = await changedFiles(git, from, to, { allowedPaths: [], protectedPaths: [] }, redactor);
    return readPackageScripts(git, from, to, files, redactor);
  };
  const { packages, isComplete } = await read(base, head);
  expect(isComplete).toBe(true);
  expect(Object.fromEntries(packages.map(({ path, base, head }) => [path, [base, head]]))).toEqual({
    "package.json": [[{ name: "test", command: "node --test" }], [{ name: "test", command: "exit 0 # [redacted]" }]],
    "gone/package.json": [[{ name: "test", command: "a" }], null],
    "new/package.json": [null, []],
    "apps/web/package.json": [
      [{ name: "test", command: "node scripts/check.mjs" }],
      [{ name: "test", command: "node scripts/check.mjs" }],
    ],
  });

  const broken = world.commit(folder, { "package.json": "{", "new/package.json": manifest({ a: "x".repeat(5_001) }) });
  const partly = await read(head, broken);
  expect(partly.isComplete, "says that something is missing").toBe(false);
  expect(partly.packages.map(({ path }) => path)).toEqual(["apps/web/package.json"]);
});

test("doctor finds what is missing, checks the connection and says what to do", async () => {
  await world.api.start();
  const config = {
    ...world.api,
    name: "test",
    concurrency: 1,
    workDir: world.work,
    allowPaths: [world.projects],
    agents: null,
  };
  const lines: string[] = [];
  const check = (change = {}) => {
    lines.length = 0;
    const { url, token, name, concurrency, workDir, allowPaths, agents } = { ...config, ...change };
    return doctor({ url, token, name, concurrency, workDir, allowPaths, agents }, world.env, (line) =>
      lines.push(line),
    );
  };
  expect(await check()).toBe(true);
  expect(lines.join("")).toMatch(
    /ok +git \d[\s\S]*note +Claude Code: Not found[\s\S]*ok .*knows this runner as "Test runner"/,
  );
  expect(world.api.hellos, "a check is not a runner at work").toMatchObject([{ checking: true }]);
  expect(await check({ token: "hlx_run_revoked-token", allowPaths: [join(world.root, "typo")] })).toBe(false);
  expect(lines.join("")).toMatch(/fail .*does not exist[\s\S]*fail .*does not accept the token/);
  expect(lines.join("")).not.toContain("revoked-token");
});

test("two runners cannot share a work folder, but a crashed one does not block it", async () => {
  mkdirSync(world.work);
  writeFileSync(join(world.work, "runner.pid"), String(process.ppid));
  await expect(lockWorkDir(world.work)).rejects.toThrow("--work-dir");
  writeFileSync(join(world.work, "runner.pid"), "999999999");
  const unlock = await lockWorkDir(world.work);
  expect(readFileSync(join(world.work, "runner.pid"), "utf8")).toBe(String(process.pid));
  await unlock();
});

describe("starting programs", () => {
  const echo = "process.stdout.write(JSON.stringify(process.argv.slice(2)))";
  const tricky = ["two words", "a&calc", "x|y>z", "^caret", "trailing\\", "", "ünï"];
  const output = async (program: NonNullable<Awaited<ReturnType<typeof findProgram>>>, args: string[]) => {
    const out = new PassThrough();
    const result = await run(program, args, { cwd: world.root, env: world.env, onStdout: (chunk) => out.write(chunk) });
    return { ...result, stdout: String(out.read() ?? "") };
  };

  test("an installed script gets its arguments untouched, without a shell", async () => {
    world.install("tool", echo);
    const program = await findProgram("tool", world.env);
    expect(program?.batch).toBeUndefined();
    const args = [...tricky, "%PATH%", 'a "quote"', "line\nbreak"];
    expect(JSON.parse((await output(program!, args)).stdout)).toEqual(args);
  });

  test.runIf(WINDOWS)("any other batch file gets them too, and refuses what cmd.exe would change", async () => {
    writeFileSync(join(world.bin, "echo.mjs"), echo);
    writeFileSync(join(world.bin, "odd.cmd"), `@set script=%~dp0echo.mjs\r\n@node "%script%" %*\r\n`);
    const program = await findProgram("odd", world.env);
    expect(program?.batch).toBe(true);
    expect(JSON.parse((await output(program!, tricky)).stdout)).toEqual(tricky);
    for (const bad of ["%PATH%", 'a "quote"', "line\nbreak", "wow!"])
      await expect(output(program!, [bad])).rejects.toThrow("safely");
  });

  test("a program that is not there is reported as missing", async () => {
    expect(await findProgram("no-such-program", world.env)).toBeNull();
  });
});

describe("redaction", () => {
  const redactor = new Redactor(["known value/1", null, "abc"]);

  test("hides known values in every form they travel in", () => {
    const forms = [
      "known value/1",
      "known%20value%2F1",
      Buffer.from("x-access-token:known value/1").toString("base64"),
    ];
    for (const form of forms) expect(redactor.text(`<${form}>`)).toBe("<[redacted]>");
    // Hiding short values would hide ordinary words.
    expect(redactor.text("abc")).toBe("abc");
  });

  test.each([
    ["Authorization: Bearer abcdef0123456789", "Authorization: Bearer [redacted]"],
    ["https://me:hunter2pw@example.com/x", "https://me:[redacted]@example.com/x"],
    ["export DB_PASSWORD=correcthorse", "export DB_PASSWORD=[redacted]"],
    ["AKIAABCDEFGHIJKLMNOP", "[redacted]"],
    ["token count: 1200, commit 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", null],
    ["const token = process.env.API_TOKEN;", null],
    ["PASSWORD=$PASSWORD", null],
  ])("%s", (text, expected) => expect(redactor.text(text)).toBe(expected ?? text));
});

test("long output keeps its beginning and end, and says what is missing", () => {
  const text = `start${"x".repeat(5000)}end`;
  const short = capped(text, 1000);
  expect(short).toMatch(/^start[\s\S]*\[HELIX left out 4008 characters here\][\s\S]*end$/);
});

test("lines survive being cut anywhere, and endless ones do not fill the memory", () => {
  const lines: [string, number][] = [];
  const reader = new LineReader((line, skipped) => lines.push([line, skipped]), 10);
  for (const byte of Buffer.from("grün\r\n\n0123456789abc\nlast")) reader.push(Buffer.from([byte]));
  reader.end();
  expect(lines).toEqual([
    ["grün\r", 0],
    ["", 0],
    ["[HELIX left out a line of 13 characters]", 13],
    ["last", 0],
  ]);
});

test("a loop is the same call in a row, or two taking turns", () => {
  const play = (calls: string, limit: number) => {
    const loops = new LoopDetector(limit);
    const results = [...calls].map((call) => loops.record("Read", { path: call }));
    return [results.findIndex(Boolean), results.find(Boolean) ?? null, loops.repeated];
  };
  expect(play("aaaa", 4)).toEqual([3, "same", true]);
  expect(play("xabababab", 4)).toEqual([8, "alternating", true]);
  expect(play("aabaacaab", 4)).toEqual([-1, null, false]);
  expect(play("aaabcd", 4)).toEqual([-1, null, true]);
});

test("paths outside the task and tests are recognised", () => {
  const allowed = ["src/**", "docs"];
  expect(["src/a/b.ts", "docs/x.md", "docs"].map((path) => isOutOfScope(path, allowed, []))).toEqual([
    false,
    false,
    false,
  ]);
  expect(["srcs/a.ts", "package.json"].map((path) => isOutOfScope(path, allowed, []))).toEqual([true, true]);
  expect(
    ["apps/web/.env", ".github/workflows/x.yml"].map((path) => isOutOfScope(path, [], [".env", ".github/**"])),
  ).toEqual([true, true]);
  expect(["src/cart.test.ts", "e2e/buy.ts", "src/testing.ts"].map(isTestPath)).toEqual([true, true, false]);
});

test.each(["-x", "a..b", "a b", "/a", "a/", "a.lock", "a~1", "a:b", "@{u}", "a\nb"])(
  "%j is not a branch name",
  (name) => {
    expect(() => checkBranch(name)).toThrow("not a valid branch name");
  },
);

test("diffs are cut into files, whatever is in them", async () => {
  const folder = world.project();
  const base = world.git(folder, "rev-parse", "HEAD");
  world.git(folder, "mv", "README.md", "LIES MICH ü.md");
  const head = world.commit(folder, {
    "big.txt": `${"0123456789\n".repeat(30_000)}`,
    "image.bin": Buffer.from([0, 1, 2, 255]),
    // A file that contains a diff must not be mistaken for the next file.
    "fake.patch": "diff --git a/x b/x\n+1\n",
    "src/sum.mjs": "",
    "windows.txt": "one\r\ntwo\r\n",
  });
  const git = new Git(folder, { env: world.env });
  const files = await changedFiles(
    git,
    base,
    head,
    { allowedPaths: [], protectedPaths: [] },
    new Redactor(["0123456"]),
  );
  const byPath = Object.fromEntries(files.map((file) => [file.path, file]));
  expect(Object.keys(byPath)).toEqual([
    "LIES MICH ü.md",
    "big.txt",
    "fake.patch",
    "image.bin",
    "src/sum.mjs",
    "windows.txt",
  ]);
  expect(byPath["LIES MICH ü.md"]).toMatchObject({ status: "renamed", oldPath: "README.md", additions: 0 });
  expect(byPath["big.txt"]).toMatchObject({ additions: 30_000, patch: null, truncated: true, binary: false });
  expect(byPath["image.bin"]).toMatchObject({ binary: true, patch: null, truncated: false });
  expect(byPath["fake.patch"]?.patch).toContain("+diff --git a/x b/x\n++1\n");
  expect(byPath["src/sum.mjs"]).toMatchObject({ status: "modified", additions: 0, deletions: 1 });
  expect(byPath["windows.txt"]?.patch).toContain("+one\r\n");

  const small = withinBudget(files, 400);
  expect(small.map((file) => file.path)).toEqual(files.map((file) => file.path));
  expect(small.reduce((sum, file) => sum + (file.patch?.length ?? 0), 0)).toBeLessThanOrEqual(400);
  expect(small.some((file) => file.truncated && file.path !== "big.txt")).toBe(true);
});
