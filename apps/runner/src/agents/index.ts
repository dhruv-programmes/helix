import { AGENT_KIND_LABEL, AGENT_KINDS, type AgentKind, type runnerCapabilitySchema } from "@helix/contracts";
import type { z } from "zod";
import { agentEnv, type Env } from "../env.ts";
import { findProgram, type Program, run } from "../process.ts";
import { CappedText, firstLine } from "../text.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { command } from "./command.ts";
import { cursor } from "./cursor.ts";
import type { AgentAdapter } from "./types.ts";

export const adapters: Record<AgentKind, AgentAdapter> = { claude_code: claudeCode, codex, cursor, command };

export type Capability = z.infer<typeof runnerCapabilitySchema>;

const VERSION_TIMEOUT_MS = 20_000;

export async function findAgent(
  kind: AgentKind,
  argv: readonly string[],
  env: Env,
  cwd: string,
): Promise<Program | null> {
  const adapter = adapters[kind];
  if (adapter.find) return adapter.find(env);
  const name = adapter.program ?? argv[0];
  return name ? findProgram(name, env, cwd) : null;
}

async function detect(kind: AgentKind, env: Env, cwd: string): Promise<Capability> {
  if (kind === "command") return { kind, available: true, version: null, note: "Runs the command set on the agent" };
  const unavailable = (note: string): Capability => ({ kind, available: false, version: null, note });
  const program = await findAgent(kind, [], env, cwd);
  if (!program) return unavailable(`Not found on this machine's PATH. ${adapters[kind].install}`);
  // Apart, because a warning is not a version.
  const output = new CappedText(2000, 0);
  const errors = new CappedText(2000, 0);
  try {
    const result = await run(program, ["--version"], {
      cwd,
      env: agentEnv(env, kind),
      timeoutMs: VERSION_TIMEOUT_MS,
      onStdout: (chunk) => output.push(chunk.toString("utf8")),
      onStderr: (chunk) => errors.push(chunk.toString("utf8")),
    });
    if (result.stopped) return unavailable(`${AGENT_KIND_LABEL[kind]} did not answer --version within 20 seconds`);
    if (result.code !== 0)
      return unavailable(
        `--version failed: ${firstLine(errors.toString()) || firstLine(output.toString()) || `exit code ${result.code}`}`,
      );
    const note = (await adapters[kind].check?.(program, agentEnv(env, kind))) ?? null;
    return { kind, available: true, version: firstLine(output.toString(), 100) || null, note };
  } catch (error) {
    return unavailable(`Could not be started: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** One after the other, because each of these starts a sizeable program. */
export async function detectAgents(
  env: Env,
  cwd: string,
  allowed: readonly AgentKind[] | null = null,
): Promise<Capability[]> {
  const found: Capability[] = [];
  for (const kind of AGENT_KINDS)
    found.push(
      allowed && !allowed.includes(kind)
        ? { kind, available: false, version: null, note: "Turned off on this runner with --agents" }
        : await detect(kind, env, cwd),
    );
  return found;
}
