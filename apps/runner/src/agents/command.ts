import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ClaudeParser } from "./claude-code.ts";
import type { AgentAdapter, Launch, LaunchInput } from "./types.ts";

/**
 * Any program that takes a prompt. `{prompt_file}` and `{workdir}` are replaced inside single arguments, so a
 * path with spaces stays one argument. Without `{prompt_file}` the prompt arrives on standard input.
 */
async function launch(input: LaunchInput): Promise<Launch> {
  const { permissions, limits } = input;
  const template = input.command.slice(1);
  const usesFile = template.some((argument) => argument.includes("{prompt_file}"));
  const promptFile = join(input.privateDir, "prompt.md");
  if (usesFile) await writeFile(promptFile, input.prompt, { mode: 0o600 });
  const args = template.map((argument) =>
    argument.replaceAll("{prompt_file}", promptFile).replaceAll("{workdir}", input.workdir),
  );
  const advisory = [
    ...(permissions.editFiles
      ? []
      : ["No file changes: HELIX discards new files and fails the run if tracked files change"]),
    ...(permissions.runCommands ? [] : ["No commands: HELIX cannot limit what a custom command runs"]),
    ...(permissions.network ? [] : ["No network: HELIX cannot limit what a custom command reaches"]),
    ...(limits.maxTurns === null ? [] : ["Turn limit: depends on the custom command"]),
    ...(limits.maxCostUsd === null
      ? []
      : ["Spending limit: applies only if the custom command reports total_cost_usd"]),
  ];
  const env = { ...input.env };
  if (input.mcp) Object.assign(env, { MCP_SERVER_URL: input.mcp.url, MCP_BEARER_TOKEN: input.mcp.token });
  return { program: input.program, args, stdin: usesFile ? "" : input.prompt, env, enforced: [], advisory, notes: [] };
}

export const command: AgentAdapter = {
  program: null,
  install: "Set the command of this agent in HELIX to a program that is installed on the runner's machine.",
  launch,
  // Lines in Claude Code's stream format are understood. Anything else is shown as output.
  parser: (workdir) => new ClaudeParser(workdir),
  // Nothing in its command says which session to continue.
  resumes: false,
  mustReport: false,
};
