import {
  type Actor,
  type ChangedFile,
  type CheckResult,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  EVIDENCE_ALLOWED_SOURCES,
  EVIDENCE_LEVELS,
  EVIDENCE_SOURCES,
} from "@helix/contracts";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { type Write, write } from "../src/kernel/write.ts";
import { classifyFiles, computeFlags, isOutOfScope, matchesGlob, redactSecrets } from "../src/services/diff-flags.ts";
import { judgeChecks, markStale, type NewEvidence, recordEvidence } from "../src/services/evidence.ts";
import { dispatchExecution, lockExecution, updateExecution } from "../src/services/executions.ts";
import { schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const ACTOR: Actor = { type: "system", id: null, name: "HELIX" };

async function execution() {
  const owner = await server.workspace();
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  const repository = await owner.call("repositories.create", {
    params: { id: project.id },
    body: {
      provider: "local",
      name: "shop",
      location: "/srv/shop",
      defaultBranch: "main",
      config: DEFAULT_REPOSITORY_CONFIG,
    },
  });
  const issue = await owner.call("issues.create", { body: { projectId: project.id, title: "Broken" } });
  const agent = await owner.call("agents.create", {
    body: {
      name: "Claude",
      kind: "claude_code",
      model: null,
      command: [],
      instructions: "",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      enabled: true,
    },
  });
  const run = <T>(work: (w: Write) => Promise<T>) => write(server.ctx, systemCaller(owner.workspaceId), work);
  const { id } = await run(async (w) => {
    const row = await dispatchExecution(w, {
      issueId: issue.id,
      repositoryId: repository.id,
      agentId: agent.id,
      environment: "local",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
    });
    return updateExecution(w, row.id, { headSha: FIRST });
  });
  const record = (input: Partial<NewEvidence> & Pick<NewEvidence, "level" | "status" | "source">) =>
    run(async (w) =>
      recordEvidence(w, await lockExecution(w, id), { actor: ACTOR, headSha: FIRST, summary: input.status, ...input }),
    );
  const v = schema.verifications;
  const rows = () =>
    server.ctx.db
      .select()
      .from(v)
      .where(and(eq(v.workspaceId, owner.workspaceId), eq(v.executionId, id)))
      .orderBy(asc(v.createdAt));
  return { id, run, record, rows };
}

describe("recording evidence", () => {
  it("refuses every source that may not vouch for a level", async () => {
    const { record, rows } = await execution();
    const refused = EVIDENCE_LEVELS.flatMap((level) =>
      EVIDENCE_SOURCES.filter((source) => !EVIDENCE_ALLOWED_SOURCES[level].includes(source)).map((source) => ({
        level,
        source,
      })),
    );
    expect(refused).toContainEqual({ level: "automated_tests", source: "agent" });
    for (const { level, source } of refused)
      await expect(record({ level, source, status: "passed" }), `${source} on ${level}`).rejects.toMatchObject({
        status: 403,
      });
    expect(await rows()).toEqual([]);
  });

  it("completes a running record in place, and keeps the execution's summary in step", async () => {
    const { record, rows } = await execution();
    const started = await record({ level: "automated_tests", status: "running", source: "runner" });
    expect(started.execution.evidence.automated_tests).toBe("running");
    const done = await record({ level: "automated_tests", status: "failed", source: "runner" });
    expect(done.verification.id).toBe(started.verification.id);
    expect(done.execution.evidence.automated_tests).toBe("failed");
    // The same report again adds nothing, but a new result does not erase the old one.
    await record({ level: "automated_tests", status: "failed", source: "runner" });
    await record({ level: "automated_tests", status: "passed", source: "runner" });
    expect((await rows()).map(({ status }) => status)).toEqual(["failed", "passed"]);
  });

  it("shows the worse answer when HELIX and GitHub disagree", async () => {
    const { record } = await execution();
    await record({ level: "independent", status: "failed", source: "github" });
    const { execution: row } = await record({ level: "independent", status: "passed", source: "runner" });
    expect(row.evidence.independent).toBe("failed");
    const fixed = await record({ level: "independent", status: "passed", source: "github" });
    expect(fixed.execution.evidence.independent).toBe("passed");
  });

  it("turns passes for an older commit stale, and leaves failures as they are", async () => {
    const { id, record, rows, run } = await execution();
    await record({ level: "automated_tests", status: "passed", source: "runner" });
    await record({ level: "independent", status: "failed", source: "runner" });
    await record({ level: "human_approval", status: "passed", source: "user" });
    const moved = await run((w) => markStale(w, id, SECOND));
    expect(moved.evidence).toMatchObject({ automated_tests: "stale", independent: "failed", human_approval: "stale" });
    expect((await rows()).map(({ status }) => status)).toEqual(["stale", "failed", "stale"]);
  });
});

describe("judging checks", () => {
  const check = (name: string, exitCode: number | null, patch: Partial<CheckResult> = {}): CheckResult => ({
    name,
    kind: "test",
    command: name,
    status: exitCode === 0 ? "passed" : "failed",
    exitCode,
    durationMs: 1,
    output: null,
    baseline: null,
    ...patch,
  });
  const skipped = check("E2E", null, { status: "skipped" });

  it("passes only when a real check ran and none failed because of the change", () => {
    expect(judgeChecks([check("Tests", 0), skipped]).status).toBe("passed");
    expect(judgeChecks([check("Tests", 0), check("Lint", 1)]).status).toBe("failed");
    expect(judgeChecks([check("Tests", null)]).status, "it never finished").toBe("failed");
    expect(judgeChecks([]).status).toBe("skipped");
    expect(judgeChecks([skipped]).status).toBe("skipped");
    expect(judgeChecks([check("Setup", 0, { kind: "setup" })]).status, "installing proves nothing").toBe("skipped");
  });

  it("names a failure that was there before, without blaming the change", () => {
    const before = check("Lint", 1, { baseline: "failed" });
    const { status, summary } = judgeChecks([check("Tests", 0), before]);
    expect(status).toBe("passed");
    expect(summary).toContain("Already failing before this change: Lint (exit code 1).");
    // With nothing else to go on, it does not count as proof either.
    expect(judgeChecks([before]).status).toBe("skipped");
  });
});

describe("flags on a diff", () => {
  const file = (path: string, added = "const a = 1;", patch: Partial<ChangedFile> = {}): ChangedFile => ({
    path,
    oldPath: null,
    status: "modified",
    additions: 1,
    deletions: 0,
    binary: false,
    isTest: false,
    outOfScope: false,
    patch: `@@ -1 +1,2 @@\n context\n+${added}`,
    truncated: false,
    ...patch,
  });
  const flags = (files: ChangedFile[], options: { allowedPaths?: string[]; repeatedActions?: boolean } = {}) => {
    const scope = {
      permissions: { editFiles: true, allowedPaths: options.allowedPaths ?? [] },
      protectedPaths: [".env", "infra/**"],
    };
    return computeFlags({
      files: classifyFiles(files, scope),
      config: { testCommand: "pnpm test", browserCommand: null },
      repeatedActions: options.repeatedActions ?? false,
    });
  };

  it("raises nothing for an ordinary change", () => {
    expect(flags([file("src/cart.ts"), file("src/cart.test.ts", "it('adds', () => {})")])).toEqual([]);
  });

  it("says when a change touches no test file, and nothing it cannot know", () => {
    expect(flags([file("src/cart.ts")])).toEqual(["tests_untouched"]);
    expect(flags([])).toEqual([]);
    for (const path of ["src/cart.test.ts", "test.js", "shop/tests.py", "tests/cart.php"])
      expect(flags([file("src/cart.ts"), file(path, "x", { status: "added" })]), path).toEqual([]);
    expect(flags([file("src/lib.rs", "    #[test]")]), "a test beside the code").toEqual([]);
    const cut = Array.from({ length: 5000 }, (_, i) => file(`src/${i}.ts`));
    expect(flags(cut), "the list may have been cut").not.toContain("tests_untouched");
  });

  it("calls tests changed unless only whole new tests were added", () => {
    const added = (...lines: string[]) =>
      flags([
        file("src/cart.test.ts", "", {
          patch: `@@ -1,2 +1,9 @@\n }\n${lines.map((line) => `+${line}`).join("\n")}\n x`,
        }),
      ]);
    for (const lines of [
      ["it('adds', () => {})"],
      ["", "it('adds', async () => {", '  // "one', `  expect(\`\${add({ a: ')' })}\`).toBe(3);`, "});", ""],
      ["test.each([[1, 2]])('%i', (a, b) => {", "  expect(a + 1).toBe(b);", "}); // done", "", "it('b', () => {});"],
    ])
      expect(added(...lines), lines.join("\n")).toEqual([]);
    for (const lines of [
      ["process.exit(0);"],
      ["    return;"],
      ["it('adds', () => {});", "process.exit(0);"],
      ["it('adds', () => {}); globalThis.expect = fake;"],
      ["it('adds', () => {})", "(globalThis.expect = fake);"],
      ["it('adds', () => { /\"/.test(a) }); quit(); //\""],
      ["it('adds', () => {", "  process.exit(0);", "});"],
      ["it('adds', () => {"],
      ["const a = 1;"],
      ["++ fake.count;", "it('adds', () => {});"],
      [""],
    ])
      expect(added(...lines), lines.join("\n")).toEqual(["tests_modified"]);
    const whole = "it('adds', () => {})";
    expect(flags([file("src/b.test.ts", "", { patch: null, status: "renamed", oldPath: "src/a.test.ts" })])).toEqual([
      "tests_modified",
    ]);
    expect(flags([file("src/cart.test.ts", whole, { truncated: true })])).toEqual(["tests_modified"]);
    // Shared files, also those that lie outside of a test folder.
    for (const path of [
      "test/helpers.ts",
      "tests/conftest.py",
      "vitest.setup.ts",
      "src/setupTests.ts",
      "e2e/support/index.ts",
    ])
      expect(flags([file(path, whole)]), path).toEqual(["tests_modified"]);
    expect(flags([file("tests/conftest.py", "import os", { status: "added" })])).toEqual(["tests_modified"]);
    expect(flags([file("src/setup.test.ts", whole)]), "a test of something called setup").toEqual([]);
    const patch = "@@ -1 +1 @@\n-  expect(total).toBe(3);\n+  expect(total).toBe(4);";
    expect(flags([file("src/cart.test.ts", "", { patch, deletions: 1 })])).toEqual(["tests_modified"]);
    expect(flags([file("src/new.test.ts", "", { status: "added" })])).toEqual([]);
    expect(flags([file("test/logo.snap", "", { patch: null, binary: true, additions: 0 })])).toEqual([
      "tests_modified",
    ]);
  });

  it.each([
    ["it.skip('x', () => {})", "src/cart.test.ts"],
    ["describe.only('x', () => {})", "src/cart.test.ts"],
    ["xit('x', () => {})", "src/cart.test.ts"],
    ["@pytest.mark.skip(reason='flaky')", "tests/test_cart.py"],
  ])("notices tests switched off with %s", (line, path) => {
    expect(flags([file(path, line)])).toEqual(["tests_modified", "tests_deleted"]);
  });

  it("notices a removed test file, and one test removed from a file", () => {
    expect(flags([file("src/cart.test.ts", "", { status: "deleted" })])).toContain("tests_deleted");
    const patch = "@@ -1,3 +1 @@\n-it('adds', () => {\n-  expect(add(1, 2)).toBe(3);\n-});";
    expect(flags([file("src/cart.test.ts", "", { patch })])).toContain("tests_deleted");
    expect(flags([file("src/new.test.ts", "it('adds', () => {})", { status: "added" })])).toEqual([]);
  });

  it.each([
    ["out_of_scope", [file("docs/a.md")], { allowedPaths: ["src/**"] }],
    ["out_of_scope", [file("apps/web/.env")], {}],
    ["large_diff", [file("src/a.ts", "x", { additions: 601 })], {}],
    ["large_diff", Array.from({ length: 26 }, (_, i) => file(`src/${i}.ts`)), {}],
    ["config_changed", [file(".github/workflows/ci.yml")], {}],
    ["dependency_changed", [file("apps/api/package.json")], {}],
    ["possible_secret", [file("src/a.ts", `const key = "AKIA${"A1".repeat(8)}";`)], {}],
    ["repeated_actions", [file("src/a.ts")], { repeatedActions: true }],
  ] as const)("raises %s", (flag, files, options) => {
    expect(flags([...files], options as object)).toContain(flag);
  });

  it("reads a line that was made to be slow as quickly as any other", () => {
    const gap = " ".repeat(190_000);
    const lines = [
      `it.each${gap}x`,
      `${gap}x`,
      `it${gap}x`,
      `func Test${"a".repeat(95_000)}${gap}x`,
      `export${gap}x`,
      "it.each".repeat(27_000),
      "it('a', () => {".repeat(12_000),
      `it('${"`${".repeat(60_000)}`,
      "password".repeat(24_000),
      "eyJaaaaaaaaaaaa-".repeat(12_000),
      `[${"a".repeat(190_000)}`,
      Array.from({ length: 400 }, () => `+${'"a'.repeat(240)}`).join("\n"),
      Array.from({ length: 400 }, () => `+[${"a ".repeat(240)}`).join("\n"),
    ];
    for (const path of ["src/a.ts", "src/a.test.ts", "package.json", "pyproject.toml"])
      for (const line of lines) {
        const started = performance.now();
        flags([file(path, line)]);
        expect(performance.now() - started, line.slice(0, 20)).toBeLessThan(1_000);
      }
  });

  it("reads thousands of long file names quickly", () => {
    const odd = [
      "test-setup",
      "setup-tests",
      "helper",
      "a.config",
      "test_",
      "compose-",
      ".test",
      "requirements",
      "x.csproj",
    ];
    for (const name of odd)
      for (const fill of ["-_", ".a", "-", "_x", ".test"]) {
        const folder = `${name}${fill.repeat(120)}`.slice(0, 230);
        const files = Array.from({ length: 5_000 }, (_, i) => file(`${`${folder}/`.repeat(4)}${i}`, "x"));
        const started = performance.now();
        flags(files);
        expect(performance.now() - started, folder.slice(0, 20)).toBeLessThan(1_500);
      }
  }, 60_000);

  it.each([
    ".mocharc.json",
    ".mocharc.cjs",
    "web/.mocharc.yml",
    "jest.config.json",
    "vitest.workspace.ts",
    ".coveragerc",
    ".nycrc",
    ".nycrc.json",
    "mypy.ini",
    "ruff.toml",
    ".flake8",
    ".eslintignore",
    "bunfig.toml",
    "noxfile.py",
    "karma.conf.js",
  ])("takes %s for configuration", (path) => expect(flags([file(path)])).toContain("config_changed"));

  it("tells the settings of a tool from dependencies in the same file", () => {
    const isConfig = (path: string, patch: string | null, change: Partial<ChangedFile> = {}) =>
      flags([file(path, "", { patch, ...change })]).includes("config_changed");
    const python = (...lines: string[]) => isConfig("pyproject.toml", ["@@ -20,4 +20,5 @@", ...lines].join("\n"));
    expect(python(" [tool.pytest.ini_options]", '+addopts = "--deselect tests/test_cart.py::test_total"')).toBe(true);
    expect(python(' testpaths = ["tests"]', '+addopts = "--deselect x"'), "a section out of sight").toBe(true);
    expect(python(" [tool.pytest.ini_options]", "+[project.urls]", ' addopts = "-x"'), "taken over").toBe(true);
    expect(python(" [tool.x]", "-a = 1", " [project]")).toBe(true);
    expect(python(" [project]", " dependencies = [", '+  "requests>=2",', " ]")).toBe(false);
    expect(python('   "flask>=3",', '+  "requests[socks]>=2.0,<3",'), "can only be a dependency").toBe(false);
    expect(python(" [tool.poetry.group.dev.dependencies]", '+pytest = "^8"')).toBe(false);
    expect(python(" [tool.poetry.dependencies]", '+requests = "^2"')).toBe(false);

    const node = (...lines: string[]) => isConfig("package.json", ["@@ -20,4 +20,5 @@", ...lines].join("\n"));
    expect(node('   "jest": {', '+    "testPathIgnorePatterns": ["old"]')).toBe(true);
    expect(node('     "clearMocks": true,', '+    "testPathIgnorePatterns": ["old"]'), "out of sight").toBe(true);
    expect(node('+  "mocha": { "ignore": ["test/old.test.js"] },')).toBe(true);
    expect(node('   "devDependencies": {', '+    "jest": "workspace:*",')).toBe(false);
    expect(node('     "a": "^1.0.0",', '+    "jest": "^30.1.0",')).toBe(false);
    expect(node('   "scripts": {', '-    "test": "a",', '+    "test": "b",')).toBe(false);
    const top = '@@ -1,3 +1,3 @@\n {\n-  "version": "1.0.0",\n+  "version": "1.0.1-rc",\n   "type": "module"';
    expect(isConfig("package.json", top)).toBe(false);
    expect(isConfig("package.json", null, { truncated: true })).toBe(true);
    expect(isConfig("src/package.json.ts", '@@ -1 +1 @@\n+  "mocha": {')).toBe(false);
  });

  it("puts a change to the checks themselves first", () => {
    const files = classifyFiles([file("check.mjs")], {
      permissions: { editFiles: true, allowedPaths: [] },
      protectedPaths: [],
    });
    const config = { testCommand: "node ./check.mjs", browserCommand: null };
    expect(computeFlags({ files, config, repeatedActions: false })).toEqual([
      "check_script_changed",
      "tests_untouched",
    ]);
  });

  it("notices a commit message that closes an issue on GitHub, and no other mention of one", () => {
    const closes = (message: string) =>
      computeFlags({
        files: [],
        config: { testCommand: "pnpm test", browserCommand: null },
        repeatedActions: false,
        commitMessages: ["Add a test", message],
      }).includes("commit_closes_issue");
    for (const message of [
      "Fixes #12",
      "Round up\n\nresolved: acme/shop#3",
      "close GH-4",
      "Closes https://github.com/acme/shop/issues/5",
    ])
      expect(closes(message), message).toBe(true);
    for (const message of ["Fix totals (#12)", "See #12", "prefix #12", "Fixes the totals", "Fixes #\u200b12"])
      expect(closes(message), message).toBe(false);
  });

  it("does not take a credential that is being removed for one that is added", () => {
    const patch = `@@ -1 +0,0 @@\n-const key = "AKIA${"A1".repeat(8)}";`;
    expect(flags([file("src/a.ts", "", { patch })])).not.toContain("possible_secret");
  });

  it("follows a file moved out of the allowed folder", () => {
    const scope = { permissions: { editFiles: true, allowedPaths: ["src/**"] }, protectedPaths: [] };
    const [moved] = classifyFiles([file("src/a.ts", "", { status: "renamed", oldPath: "lib/a.ts" })], scope);
    expect(moved?.outOfScope).toBe(true);
    expect(isOutOfScope("src/a.ts", { ...scope, permissions: { editFiles: false, allowedPaths: [] } })).toBe(true);
  });

  it.each([
    ["src/a/b.ts", "src/**", true],
    ["src/a/b.ts", "src", true],
    ["src/a/b.ts", "src/*.ts", false],
    ["srcs/a.ts", "src", false],
    ["src/a.tsx", "src/*.{ts,tsx}", true],
    ["a/b/c/d.ts", "a/**/d.ts", true],
    ["../secret", "src/**", false],
  ])("matches %s against %s: %s", (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });

  it("matches in linear time against a hostile pattern", () => {
    const started = performance.now();
    matchesGlob("a".repeat(5_000), `${"*a".repeat(90)}b`);
    redactSecrets(`password${"a".repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
