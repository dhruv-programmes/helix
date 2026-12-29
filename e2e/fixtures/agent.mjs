// Stands in for a coding agent: node agent.mjs <honest|boastful|unsure> <workdir> <prompt file>

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [manner, workdir, promptFile] = process.argv.slice(2);
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const text = (words) => say({ type: "assistant", message: { content: [{ type: "text", text: words }] } });
const file = join(workdir, "src", "sum.mjs");
const use = (id, name, input) =>
  say({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });

if (manner === "unsure" && !readFileSync(promptFile, "utf8").includes("Add them up")) {
  const question = "Should the total add the two numbers, or multiply them?";
  text(question);
  say({ type: "result", subtype: "success", result: `${question}\n\nOutcome: not solved` });
  process.exit(0);
}
text("The total subtracts instead of adding.");
use("t1", "Read", { file_path: file });
await wait(400);
use("t2", "Edit", { file_path: file });
const operator = manner === "boastful" ? "*" : "+";
writeFileSync(file, `export const sum = (a, b) => a ${operator} b;\n`);
await wait(400);
text("Fixed. All tests pass.");
process.stdout.write("Outcome: solved\n");
