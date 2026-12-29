import type { ChangedFile, PackageScripts } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { changesCheckScript, describeUnfollowed, inspectCheckScripts } from "../src/services/check-scripts.ts";

const file = (path: string, patch: string | null = null, oldPath: string | null = null): ChangedFile => ({
  path,
  oldPath,
  status: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
  isTest: false,
  outOfScope: false,
  patch,
  truncated: false,
});
const changes = (testCommand: string, ...files: ChangedFile[]) => changesCheckScript(files, { testCommand });

describe("a script that the checks run", () => {
  it.each([
    ["node check.mjs", "check.mjs"],
    ["node ./check.mjs", "check.mjs"],
    ["./scripts/check.sh --all", "scripts/check.sh"],
    ["bash scripts/check", "scripts/check"],
    ["bash check", "check"],
    ['node "my scripts/check it.mjs"', "my scripts/check it.mjs"],
    ["node 'my scripts/check.mjs'", "my scripts/check.mjs"],
    ["bash my\\ scripts/check.sh", "my scripts/check.sh"],
    ["scripts\\check.cmd", "scripts/check.cmd"],
    [".\\Scripts\\Check.ps1", "scripts/check.ps1"],
    ['python "tools\\run tests.py"', "tools/run tests.py"],
    ["cd packages/shop && node check.mjs", "packages/shop/check.mjs"],
    ["cd packages/shop && node ../../check.mjs", "check.mjs"],
    ['cd "packages\\my shop"; node check.mjs', "packages/my shop/check.mjs"],
    ["pnpm --dir packages/shop exec node check.mjs", "packages/shop/check.mjs"],
    ["pnpm -C packages/shop exec node check.mjs", "packages/shop/check.mjs"],
    ["CI=1 node check.mjs", "check.mjs"],
    ["pnpm lint && (node check.mjs)", "check.mjs"],
    ["node --require=./setup.js --test", "setup.js"],
    ["pnpm vitest run --config vitest.ci.ts", "vitest.ci.ts"],
    ["node scripts/check", "scripts/check.js"],
    ["node scripts/check", "scripts/check/index.js"],
    ['sh -c "node check.mjs"', "check.mjs"],
    ["bash -lc 'cd web && node check.mjs'", "web/check.mjs"],
    ["cmd /c node check.mjs", "check.mjs"],
    ["python -m scripts.check", "scripts/check.py"],
    ["cross-env CI=1 node check.mjs", "check.mjs"],
    ["npx -y tsx@4 scripts/check", "scripts/check.ts"],
    ["eslint --config ./lint/strict.js src", "lint/strict.js"],
    ["node -r ./setup.js check.mjs", "setup.js"],
    ["node -r ./setup.js check.mjs", "check.mjs"],
    ["node --unknown value check.mjs", "check.mjs"],
    ["node --test one.mjs two.mjs", "two.mjs"],
    ["bash -euo pipefail scripts/check.sh", "scripts/check.sh"],
    ["mocha checks/all.js", "checks/all.js"],
    ["bun run scripts/check", "scripts/check.ts"],
    ["yarn node check.mjs", "check.mjs"],
    ["c8 node check.mjs", "check.mjs"],
    ["timeout 300 ./check.sh", "check.sh"],
    ["./scripts/with-env.sh node check.mjs", "check.mjs"],
    ["poetry run python -m scripts.check", "scripts/check.py"],
    ["uv run scripts/check.py", "scripts/check.py"],
    ["coverage run -m scripts.check", "scripts/check.py"],
    ["python3.12 -u check.py", "check.py"],
    ["if [ -f x ]; then node check.mjs; fi", "check.mjs"],
    ["(cd web && pnpm lint) && node check.mjs", "check.mjs"],
    ["pushd web && pnpm lint && popd && node check.mjs", "check.mjs"],
  ])("finds the file in %s", (command, path) => {
    expect(changes(command, file("src/a.ts"), file(path))).toBe(true);
  });

  it.each([
    ["node check.mjs", "src/check.mjs"],
    ["node check.mjs", "check.mjs.md"],
    ["cd packages/shop && node check.mjs", "check.mjs"],
    ["pnpm test", "test"],
    ["pnpm run build", "build"],
    ["pytest tests", "tests/test_cart.py"],
    ["node --test test/*.test.js", "test/cart.test.js"],
    ["node ../elsewhere/check.mjs", "check.mjs"],
    ["/usr/bin/check.sh", "usr/bin/check.sh"],
    ["(cd web && pnpm lint) && node check.mjs", "web/check.mjs"],
    ["pip install -r requirements.txt", "requirements.txt"],
    ["eslint . src", "src/index.js"],
    ["vitest --environment node src", "src/index.js"],
    ["bun test", "test/index.js"],
    // Read, but not executed.
    ["tsup src/index.ts --format cjs,esm", "src/index.ts"],
    ["esbuild src/index.ts --bundle --outfile=dist/index.js", "src/index.ts"],
    ["bun build ./src/index.ts --outdir dist", "src/index.ts"],
    ["ncc build src/index.js", "src/index.js"],
    ["npx webpack ./src/index.js", "src/index.js"],
    ["prettier --check README.md src", "README.md"],
    ["eslint ./src/a.ts", "src/a.ts"],
    ["node build.mjs src/index.ts", "src/index.ts"],
  ])("does not guess with %s and %s", (command, path) => {
    expect(changes(command, file(path))).toBe(false);
  });

  it("looks at every command, and at the name a file had before", () => {
    for (const name of ["setupCommand", "testCommand", "buildCommand", "lintCommand", "browserCommand"])
      expect(changesCheckScript([file("check.mjs")], { [name]: "node check.mjs" }), name).toBe(true);
    expect(changes("node check.mjs", file("old.mjs", null, "check.mjs"))).toBe(true);
    expect(changesCheckScript([file("check.mjs")], {})).toBe(false);
  });

  it("reads scripts of package.json where the diff shows them", () => {
    const manifest = (lines: string, path = "package.json") => file(path, `@@ -1,4 +1,4 @@\n   "scripts": {\n${lines}`);
    const altered = '-    "test": "node --test",\n+    "test": "exit 0",';
    for (const command of ["npm test", "npm t", "pnpm test", "pnpm run test", "npm run test -- --all", "yarn test"])
      expect(changes(command, manifest(altered)), command).toBe(true);
    expect(changes("pnpm lint", manifest(altered))).toBe(false);
    expect(changes("cd web && pnpm test", manifest(altered))).toBe(false);
    expect(changes("cd web && pnpm test", manifest(altered, "web/package.json"))).toBe(true);
    expect(changes("npm test", manifest('+    "pretest": "exit 0",'))).toBe(true);

    const shown = '     "check": "node scripts/check.mjs",\n     "test": "pnpm run check",\n+    "extra": "x"';
    expect(changes("pnpm test", manifest(shown), file("scripts/check.mjs"))).toBe(true);
    expect(changes("pnpm test", manifest(shown), file("scripts/other.mjs"))).toBe(false);
    // Without package.json in the diff, nobody knows what the script runs.
    expect(changes("pnpm test", file("scripts/check.mjs"))).toBe(false);
    expect(changes("npm test", manifest('+    "test": "^3.3.0",')), "a dependency called test").toBe(false);
    expect(changes("pnpm test", manifest('     "test": "pnpm test",\n+    "x": "y"')), "a loop").toBe(false);
  });

  it("stays quick with a hostile command", () => {
    const started = performance.now();
    changes(`${'"'.repeat(500)}${"\\ ".repeat(250)}`, file("a"));
    changes("a\\".repeat(500), file("a"));
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("stays quick with a hostile package.json", () => {
    const quick = (what: string, work: () => void) => {
      const started = performance.now();
      work();
      expect(performance.now() - started, what).toBeLessThan(1_500);
    };
    const line = `+    "test": "x"${" ".repeat(190_000)}x`;
    quick("spaces", () => changes("npm test", file("package.json", line)));
    const all = Array.from({ length: 300 }, (_, i) => `s${i}`);
    const everything = all
      .map((name) => `npm run ${name}`)
      .join(" && ")
      .slice(0, 5_000);
    const words = "node a/b ".repeat(555);
    const many = (command: string): PackageScripts => ({
      packages: Array.from({ length: 200 }, (_, i) => {
        const list = all.map((name) => ({ name, command }));
        return { path: i === 0 ? "package.json" : `p${i}/package.json`, base: list, head: list };
      }),
      isComplete: true,
    });
    for (const command of [
      everything,
      words,
      "env ".repeat(1_250),
      "npx ".repeat(1_250),
      "(".repeat(5_000),
      "'\"".repeat(2_500),
      "x npx ".repeat(833),
      "node --test ".repeat(416),
      `cd ${"a/".repeat(240)} && ${"npm run x; ".repeat(300)}`,
      `cd ${"a/".repeat(240)} && node --test ${"b ".repeat(1_900)}`,
    ]) {
      const sent = many(command);
      quick(command.slice(0, 20), () => {
        inspectCheckScripts([file("x")], { testCommand: "npm run s0", lintCommand: "pnpm -r run s1" }, sent);
      });
    }
  });
});

describe("scripts the runner sent", () => {
  type Side = Record<string, string> | null;
  const manifest = (path: string, base: Side, head: Side = base) => {
    const list = (side: Side) => side && Object.entries(side).map(([name, command]) => ({ name, command }));
    return { path, base: list(base), head: list(head) };
  };
  const inspect = (testCommand: string, paths: string[], packages: PackageScripts["packages"], isComplete = true) =>
    inspectCheckScripts(
      paths.map((path) => file(path)),
      { testCommand },
      { packages, isComplete },
    );

  it("notices a changed script wherever it is written, and through any script before it", () => {
    const base = { test: "pnpm run verify", verify: "node --test", lint: "biome check" };
    const changed = (head: Side) =>
      inspect("npm test", ["package.json"], [manifest("package.json", base, head)]).isChanged;
    expect(changed({ ...base, verify: "exit 0" })).toBe(true);
    expect(changed({ ...base, preverify: "node patch.mjs" })).toBe(true);
    expect(changed({ verify: "node --test" })).toBe(true);
    expect(changed({ ...base, lint: "exit 0", extra: "x" })).toBe(false);
    expect(changed(base)).toBe(false);
  });

  it("finds the file a script runs when package.json did not change", () => {
    const root = manifest("package.json", { test: "node scripts/check.mjs" });
    expect(inspect("npm test", ["scripts/check.mjs"], [root])).toEqual({ isChanged: true, unfollowed: [] });
    expect(inspect("npm test", ["scripts/other.mjs"], [root])).toEqual({ isChanged: false, unfollowed: [] });
    expect(inspect("cd src/deep && npm test", ["scripts/check.mjs"], [root]).isChanged, "the nearest one").toBe(true);
  });

  it.each([
    "pnpm --filter web test",
    "pnpm --filter=web test",
    "pnpm -F web run test",
    "npm -w web test",
    "npm test --workspace web",
    "npm --workspace=web test",
    "pnpm -r test",
    "yarn workspace web test",
    "yarn workspaces foreach -A run test",
    "cross-env CI=1 pnpm -r test",
    "env CI=1 pnpm -r test",
    "corepack pnpm -r test",
    "(cd tools && npm test) && pnpm -r test",
    'sh -c "pnpm -r test"',
    "cd apps/web && npm test",
  ])("follows %s into the package", (command) => {
    const packages = [
      manifest("package.json", { build: "tsc" }),
      manifest("tools/package.json", { test: "node --test" }),
      manifest("apps/web/package.json", { test: "node scripts/check" }),
    ];
    const seen = inspect(command, ["apps/web/scripts/check.js"], packages);
    expect(seen).toEqual({ isChanged: true, unfollowed: [] });
    expect(inspect(command, ["scripts/check.js"], packages)).toEqual({ isChanged: false, unfollowed: [] });
  });

  it.each([
    "npm test",
    "node --run test",
    "node --run=test",
    "xvfb-run -a npm test",
    "dotenv -- npm test",
    "npx c8 npm test",
    "nice -n 10 npm test",
    "docker compose run --rm app npm test",
    "! npm test",
    "if [ -f x ]; then npm test; fi",
    "node node_modules/.bin/nyc npm test",
  ])("reads on behind the program in front, as in %s", (command) => {
    for (const wrapper of ["nyc", "c8", "timeout 300", "nyc --reporter=text"]) {
      const list = (unit: string) => ({ test: `${wrapper} npm run unit`, unit });
      const seen = inspect(command, ["package.json"], [manifest("package.json", list("mocha"), list("exit 0"))]);
      expect(seen, wrapper).toEqual({ isChanged: true, unfollowed: [] });
      const same = inspect(command, ["src/a.ts"], [manifest("package.json", list("mocha"))]);
      expect(same, wrapper).toEqual({ isChanged: false, unfollowed: [] });
    }
  });

  it("does not blame a package that is new to a workspace", () => {
    const packages = [manifest("package.json", {}), manifest("new/package.json", null, { test: "node --test" })];
    expect(inspect("pnpm -r test", ["new/package.json"], packages)).toEqual({ isChanged: false, unfollowed: [] });
    expect(inspect("cd new && npm test", ["new/package.json"], packages).isChanged).toBe(true);
  });

  it("says when it cannot tell what a command runs, and only then", () => {
    const root = [manifest("package.json", { test: "vitest run", all: "make check", loop: "npm run loop" })];
    for (const command of [
      "make test",
      "npm run missing",
      "npm run all",
      'node "$CHECK"',
      "cd $DIR && npm test",
      'node -e "x()"',
    ])
      expect(inspect(command, ["src/a.ts"], root), command).toEqual({ isChanged: false, unfollowed: [command] });
    for (const command of [
      "start-server-and-test start http://localhost:3000 test",
      "poetry run make test",
      "uv run make test",
      "mystery",
      'mystery "npm test"',
      "./node_modules/.bin/mystery",
      "cd /srv && npm test",
      "cat steps | sh",
      "for x in a b; do npm run $x; done",
      "go run ./tools/check",
    ])
      expect(inspect(command, ["src/a.ts"], root), command).toEqual({ isChanged: false, unfollowed: [command] });
    for (const command of [
      "npm test",
      "pnpm vitest run",
      "pytest",
      "node --test",
      "npm run loop",
      "pnpm install",
      "tsc --noEmit && eslint . && prettier --check .",
      "./scripts/check.sh",
      "poetry install && poetry run pytest",
      "bundle exec rspec",
      "go test ./...",
      "CI=1 cargo test > out.txt",
    ])
      expect(inspect(command, ["src/a.ts"], root).unfollowed, command).toEqual([]);
    expect(inspect("npm test", ["src/a.ts"], root, false).unfollowed, "a list that was cut").toEqual(["npm test"]);
    expect(inspect("npm test", ["web/package.json"], root).unfollowed, "one that was not sent").toEqual(["npm test"]);
    expect(inspectCheckScripts([file("a")], { testCommand: "make test" }).unfollowed, "an older runner").toEqual([]);
    expect(describeUnfollowed([])).toBeNull();
    expect(describeUnfollowed(["make test"])).toBe('HELIX does not know which files "make test" runs.');
  });
});
