import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Env, readEnv } from "../env.ts";
import { type Program, run } from "../process.ts";
import {
  asList,
  asNumber,
  asObject,
  asText,
  type Json,
  logLine,
  parseObject,
  shortPath,
  toolStart,
  withGuides,
} from "./shared.ts";
import type { AgentAdapter, AgentParser, AgentSignal, Launch, LaunchInput } from "./types.ts";

/** Named without the HELIX prefix, which no agent ever receives. Codex keeps it away from the commands it runs. */
const MCP_TOKEN = "MCP_BEARER_TOKEN";
const SIGN_IN = "Run `codex login` on the runner's machine, or set CODEX_API_KEY or OPENAI_API_KEY for the runner.";

/** Asks Codex itself. It answers from its own files, without the network. */
async function isSignedIn(program: Program, env: Env): Promise<boolean> {
  const { code } = await run(program, ["login", "status"], { cwd: process.cwd(), env, timeoutMs: 20_000 });
  return code === 0;
}

const settingsOf = (env: Env): Promise<string> =>
  readFile(join(readEnv(env, "CODEX_HOME") ?? join(homedir(), ".codex"), "config.toml"), "utf8").catch(() => "");

/** Which Windows sandbox this person chose. Without a choice Codex refuses every command and edit. */
const windowsSandbox = (settings: string): string | null =>
  /^\s*(?:windows\.)?sandbox\s*=\s*["'](elevated|unelevated)["']/m.exec(settings)?.[1] ?? null;

async function launch(input: LaunchInput): Promise<Launch> {
  const { permissions, limits } = input;
  const sandbox = permissions.editFiles ? "workspace-write" : "read-only";
  const settings = await settingsOf(input.env);
  const chosen = process.platform === "win32" ? windowsSandbox(settings) : null;
  /** Without administrator rights, Windows only lets Codex ask programs to stay off the network. */
  const isWeak = process.platform === "win32" && chosen !== "elevated";
  const enforced = [
    permissions.editFiles
      ? `Commands can only write inside the working copy and the temporary folder: Codex's sandbox`
      : "No file changes: Codex's read-only sandbox",
  ];
  const advisory: string[] = [];
  const notes: string[] = [];
  const config = [
    `sandbox_mode=${JSON.stringify(sandbox)}`,
    `approval_policy="never"`,
    `sandbox_workspace_write.network_access=${permissions.network}`,
    `web_search=${permissions.network ? '"live"' : '"disabled"'}`,
  ];
  if (process.platform === "win32" && !chosen) config.push('windows.sandbox="unelevated"');
  // A folder Codex trusts can start programs of its own, from .codex/config.toml, outside the sandbox.
  const folders = new Set([input.workdir, input.workdir.toLowerCase()]);
  const untrusted = [...folders].map((folder) => `${JSON.stringify(folder)}={trust_level="untrusted"}`);
  config.push(`projects={${untrusted.join(",")}}`);
  if (!permissions.network) {
    enforced.push("No web search");
    if (isWeak) advisory.push("No network for commands: Codex's Windows sandbox only asks programs to stay offline");
    else enforced.push("No network for commands: Codex's sandbox");
  } else if (!permissions.editFiles) notes.push("Codex has no network for commands in read-only mode");
  if (!permissions.runCommands) {
    config.push("features.shell_tool=false", "features.unified_exec=false");
    enforced.push("No commands: Codex's shell tool is off");
    notes.push("Codex reads files through its shell tool, so it can do little with commands off");
  }
  if (limits.maxCostUsd !== null)
    advisory.push("Spending limit: Codex does not report cost, so HELIX cannot enforce it");
  if (limits.maxTurns !== null) advisory.push("Turn limit: Codex has no such setting");
  if (isWeak) notes.push("Codex's stronger Windows sandbox can be set up once by running codex yourself");
  notes.push("MCP servers in this machine's own Codex settings stay available to it");
  const env = { ...input.env };
  // Codex reads neither of these by itself. Somebody who signed in stays signed in, so that their plan is used.
  const key = readEnv(env, "OPENAI_API_KEY");
  if (key && !readEnv(env, "CODEX_API_KEY") && !(await isSignedIn(input.program, env))) env.CODEX_API_KEY = key;
  const server = readEnv(env, "OPENAI_BASE_URL");
  if (server) config.push(`openai_base_url=${JSON.stringify(server)}`);
  // The code an agent runs has no business with the keys the agent signs in with.
  config.push('shell_environment_policy.exclude=["*KEY*","*TOKEN*","*SECRET*","*PASSWORD*"]');
  // Those patterns also match how git is told its settings, and without these names every git command fails.
  for (const [name, value] of Object.entries(env))
    if (/^GIT_CONFIG_KEY_\d+$/.test(name)) config.push(`shell_environment_policy.set.${name}=${JSON.stringify(value)}`);
  if (input.mcp) {
    env[MCP_TOKEN] = input.mcp.token;
    config.push(
      `mcp_servers.helix.url=${JSON.stringify(input.mcp.url)}`,
      `mcp_servers.helix.bearer_token_env_var=${JSON.stringify(MCP_TOKEN)}`,
      `mcp_servers.helix.default_tools_approval_mode="approve"`,
    );
  }
  const args = ["exec", "--json", "-s", sandbox, "-C", input.workdir];
  if (input.model) args.push("-m", input.model);
  for (const entry of config) args.push("-c", entry);
  if (input.sessionRef) args.push("resume", input.sessionRef);
  args.push("-");
  // Codex does not load this from a folder it does not trust.
  const stdin = withGuides(input, ["AGENTS.md"]);
  return { program: input.program, args, stdin, env, enforced, advisory, notes };
}

/** Splits a command line by the rules of a POSIX shell, which is how Codex writes them. Null when it does not add up. */
function words(line: string): string[] | null {
  const out: string[] = [];
  const pattern = /\s+|'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|([^\s'"\\]+)/gy;
  let word: string | null = null;
  let end = 0;
  for (const match of line.matchAll(pattern)) {
    end = match.index + match[0].length;
    const [, single, double, escaped, plain] = match;
    const part = single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped ?? plain;
    if (part !== undefined) word = (word ?? "") + part;
    else if (word !== null) {
      out.push(word);
      word = null;
    }
  }
  if (word !== null) out.push(word);
  return end === line.length ? out : null;
}

/** Codex shows the shell it wraps commands in. People care about what is inside. */
function unwrap(command: string): string {
  const parts = words(command);
  const [shell = "", ...rest] = parts ?? [];
  const isShell = /(?:(?:ba|z)?sh|powershell|pwsh)(?:\.exe)?$/i.test(shell);
  return isShell && /^-(?:l?c|command)$/i.test(rest.at(-2) ?? "") ? (rest.at(-1) ?? command) : command;
}

export class CodexParser implements AgentParser {
  private lastMessage: string | null = null;
  private turns = 0;
  private readonly started = new Set<string>();

  constructor(private readonly workdir: string) {}

  parse(text: string): AgentSignal[] {
    const line = parseObject(text);
    if (!line) return logLine(text);
    const item = asObject(line.item);
    switch (line.type) {
      case "thread.started":
        return asText(line.thread_id) ? [{ type: "session", id: String(line.thread_id) }] : [];
      case "turn.started":
      case "item.updated":
        return [];
      case "item.started":
        return this.start(item);
      case "item.completed":
        return this.complete(item);
      case "turn.completed":
        this.turns += 1;
        return [{ type: "result", summary: this.lastMessage, failure: null }, this.usage(asObject(line.usage))];
      case "turn.failed":
        return [this.failed(asText(asObject(line.error).message))];
      case "error":
        return [this.trouble(asText(line.message) ?? "Codex reported an error")];
      default:
        return logLine(text);
    }
  }

  /** Codex also reports an error while it reconnects. If it gives up, a failed turn follows. */
  private trouble(text: string): AgentSignal {
    return { type: /^reconnecting/i.test(text) ? "retry" : "error", text };
  }

  private failed(message: string | null): AgentSignal {
    const said = message ?? "Codex stopped with an error";
    const detail = /\b401\b|unauthorized/i.test(said)
      ? `${said}\nCodex is not signed in, or its key is not accepted. ${SIGN_IN}`
      : said;
    return { type: "result", summary: this.lastMessage, failure: { reason: "agent_error", detail } };
  }

  private usage(usage: Json): AgentSignal {
    return {
      type: "usage",
      inputTokens: asNumber(usage.input_tokens),
      outputTokens: asNumber(usage.output_tokens),
      costUsd: null,
      turns: this.turns,
    };
  }

  private start(item: Json): AgentSignal[] {
    const id = asText(item.id) ?? "";
    const signal = this.describe(id, item);
    if (!signal || this.started.has(id)) return [];
    this.started.add(id);
    return [signal];
  }

  private describe(id: string, item: Json): AgentSignal | null {
    if (item.type === "command_execution")
      return toolStart(id, "shell", { command: unwrap(asText(item.command) ?? "") }, this.workdir);
    if (item.type === "file_change") {
      const path = asText(asList(item.changes)[0]?.path) ?? "";
      // Codex does not say what changed, so two edits of one file look alike. The id keeps them apart.
      return toolStart(id, "edit", { path, id }, this.workdir);
    }
    if (item.type === "mcp_tool_call")
      return toolStart(
        id,
        `${asText(item.server) ?? "mcp"}.${asText(item.tool) ?? "tool"}`,
        item.arguments,
        this.workdir,
      );
    if (item.type === "web_search") return toolStart(id, "websearch", { query: item.query }, this.workdir);
    if (item.type === "collab_tool_call")
      return toolStart(id, "agent", { description: asText(item.prompt) ?? asText(item.tool), id }, this.workdir);
    return null;
  }

  private complete(item: Json): AgentSignal[] {
    const id = asText(item.id) ?? "";
    if (item.type === "agent_message") {
      const text = asText(item.text) ?? "";
      this.lastMessage = text || this.lastMessage;
      return text.trim() ? [{ type: "message", text }] : [];
    }
    if (item.type === "error") return [this.trouble(asText(item.message) ?? "Codex reported an error")];
    if (item.type === "reasoning" || item.type === "todo_list") return [];
    // Quick tools are only reported once they are done.
    const out = this.start(item);
    if (out.length === 0 && !this.started.delete(id)) return logLine(JSON.stringify(item));
    this.started.delete(id);
    const failed = item.status === "failed" || item.status === "declined";
    const exitCode = asNumber(item.exit_code);
    const ok = !failed && (exitCode === null || exitCode === 0);
    const output = asText(item.aggregated_output) ?? asText(asObject(item.error).message);
    const files =
      item.type === "file_change" && ok ? asList(item.changes).flatMap((change) => asText(change.path) ?? []) : [];
    out.push({ type: "tool_end", id, ok, output, exitCode, files: files.map((path) => shortPath(path, this.workdir)) });
    return out;
  }
}

export const codex: AgentAdapter = {
  program: "codex",
  install: `Install the Codex CLI. ${SIGN_IN}`,
  async check(program, env) {
    if (readEnv(env, "CODEX_API_KEY") || readEnv(env, "OPENAI_API_KEY")) return null;
    // A model provider of the person's own brings its own way to sign in.
    if (/^\s*model_provider\s*=/m.test(await settingsOf(env))) return null;
    return (await isSignedIn(program, env)) ? null : `Not signed in. ${SIGN_IN}`;
  },
  launch,
  parser: (workdir) => new CodexParser(workdir),
  resumes: true,
  mustReport: true,
};
