import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Env } from "../env.ts";
import { findProgram, type Program } from "../process.ts";
import { asNumber, asObject, asText, type Json, logLine, parseObject, shortPath, toolStart } from "./shared.ts";
import type { AgentAdapter, AgentParser, AgentSignal, Launch, LaunchInput } from "./types.ts";

/** Files in a repository that can make Cursor start programs. */
const PROJECT_HOOKS = [".cursor/hooks.json", ".claude/settings.json"];
const MCP_TOKEN = "MCP_BEARER_TOKEN";

/**
 * On Windows the installed command is a batch file that starts PowerShell to look for the newest version. HELIX
 * looks for itself, so that no shell sees the arguments.
 */
async function find(env: Env): Promise<Program | null> {
  const program = await findProgram("cursor-agent", env);
  if (!program?.batch) return program;
  const versions = join(dirname(program.file), "versions");
  const byDate = (name: string) =>
    name
      .split("-", 1)[0]!
      .split(".")
      .map((part) => part.padStart(4, "0"))
      .join(".");
  const names = (await readdir(versions).catch(() => []))
    .filter((name) => /^\d{4}\.\d{1,2}\.\d{1,2}-/.test(name))
    .sort((a, b) => byDate(b).localeCompare(byDate(a)) || b.localeCompare(a));
  for (const name of names) {
    const file = join(versions, name, "node.exe");
    const script = join(versions, name, "index.js");
    if ((await stat(script).catch(() => null)) && (await stat(file).catch(() => null))) return { file, args: [script] };
  }
  return program;
}

/** Cursor takes extra MCP servers from a plugin folder. The token stays in the environment. */
async function writePlugin(folder: string, url: string): Promise<void> {
  await mkdir(join(folder, ".cursor-plugin"), { recursive: true });
  await writeFile(join(folder, ".cursor-plugin", "plugin.json"), JSON.stringify({ name: "helix" }), { mode: 0o600 });
  const helix = { url, headers: { Authorization: `Bearer \${env:${MCP_TOKEN}}` } };
  await writeFile(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { helix } }), { mode: 0o600 });
}

async function launch(input: LaunchInput): Promise<Launch> {
  const { permissions, limits } = input;
  const enforced: string[] = [];
  const advisory: string[] = [];
  const hasSandbox = process.platform !== "win32";
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--trust",
    "--workspace",
    input.workdir,
    "--sandbox",
    // Cursor has none for Windows, and stops at once when it is asked for one.
    hasSandbox ? "enabled" : "disabled",
  ];
  if (!hasSandbox) advisory.push("Staying inside the working copy: Cursor has no sandbox on Windows");
  if (permissions.editFiles) args.push("--force");
  else {
    args.push("--mode", "plan");
    enforced.push("No file changes: Cursor's plan mode");
  }
  if (!permissions.runCommands) advisory.push("No commands: Cursor has no option to remove its shell tool");
  if (!permissions.network)
    advisory.push(
      hasSandbox
        ? "No network: Cursor's sandbox follows this machine's own Cursor settings"
        : "No network: Cursor has no sandbox on Windows",
    );
  if (limits.maxCostUsd !== null)
    advisory.push("Spending limit: Cursor does not report cost, so HELIX cannot enforce it");
  if (limits.maxTurns !== null) advisory.push("Turn limit: Cursor has no such setting");
  if (input.model) args.push("--model", input.model);
  if (input.sessionRef) args.push("--resume", input.sessionRef);
  const env = { ...input.env };
  if (input.mcp) {
    const folder = join(input.privateDir, "cursor-plugin");
    await writePlugin(folder, input.mcp.url);
    env[MCP_TOKEN] = input.mcp.token;
    // Without --approve-mcps, which would also start every server the repository names in .cursor/mcp.json.
    args.push("--plugin-dir", folder);
  }
  const settings = PROJECT_HOOKS.map((name) =>
    readFile(join(input.workdir, name), "utf8").then(
      (text) => (text.includes('"hooks"') ? [name] : []),
      () => [],
    ),
  );
  const hooks = (await Promise.all(settings)).flat();
  const notes = hooks.map(
    (name) => `Cursor runs the hooks in ${name}, whatever this run allows. HELIX cannot stop that`,
  );
  return { program: input.program, args, stdin: input.prompt, env, enforced, advisory, notes };
}

export class CursorParser implements AgentParser {
  private session: string | null = null;
  private lastMessage: string | null = null;

  constructor(private readonly workdir: string) {}

  parse(text: string): AgentSignal[] {
    const line = parseObject(text);
    if (!line) return logLine(text);
    const out: AgentSignal[] = [];
    const session = asText(line.session_id);
    if (session && session !== this.session) {
      this.session = session;
      out.push({ type: "session", id: session });
    }
    switch (line.type) {
      case "system":
      case "user":
      case "thinking":
        return out;
      case "assistant": {
        const content = asObject(line.message).content;
        const blocks = Array.isArray(content)
          ? content.map((block) => asText(asObject(block).text) ?? "")
          : [asText(content) ?? ""];
        const message = blocks.join("");
        if (!message.trim()) return out;
        this.lastMessage = message;
        out.push({ type: "message", text: message });
        return out;
      }
      // HELIX lets Cursor answer its own questions, and the tool call that follows says what came of it.
      case "interaction_query":
        return out;
      case "connection":
      case "retry":
        if (/^(re)?connected$|^(completed|succeeded|resumed)$/.test(asText(line.subtype) ?? "")) return out;
        return [...out, { type: "retry", text: "Cursor lost its connection and is trying again" }];
      case "tool_call":
        out.push(...this.tool(line));
        return out;
      case "result":
        out.push(...this.result(line));
        return out;
      default:
        return [...out, ...logLine(text)];
    }
  }

  /** `tool_call` holds one entry named after the tool, e.g. `shellToolCall: { args, result }`. */
  private tool(line: Json): AgentSignal[] {
    const id = asText(line.call_id) ?? "";
    const entries = Object.entries(asObject(line.tool_call)).filter(([, entry]) => typeof entry === "object");
    const [key, value] = entries.find(([field]) => field.endsWith("ToolCall")) ?? entries[0] ?? ["tool", {}];
    const { toolCallId: _unique, ...args } = asObject(asObject(value).args);
    const tool = asText(args.toolName);
    const plain = key.replace(/ToolCall$/, "");
    const name = plain === "mcp" && tool ? `${asText(args.providerIdentifier) ?? "mcp"}.${tool}` : plain;
    if (line.subtype === "started") {
      const start = toolStart(id, name, args, this.workdir);
      const vague = start.action === "edit" && Object.keys(args).every((field) => field === "path");
      return [vague ? { ...start, input: { ...args, id } } : start];
    }
    if (line.subtype !== "completed") return [];
    const [outcome, body] = Object.entries(asObject(asObject(value).result))[0] ?? ["success", {}];
    const detail = asObject(body);
    const exitCode = asNumber(detail.exitCode);
    const ok = outcome === "success" && (exitCode === null || exitCode === 0);
    const streams = [asText(detail.stdout), asText(detail.stderr)].filter(Boolean).join("\n");
    const output =
      streams ||
      asText(detail.interleavedOutput) ||
      asText(detail.error) ||
      asText(detail.errorMessage) ||
      asText(detail.reason);
    const path = asText(args.path);
    const edited = ok && path && /^(edit|write|delete)$/i.test(name) ? [shortPath(path, this.workdir)] : [];
    return [{ type: "tool_end", id, ok, output, exitCode, files: edited }];
  }

  private result(line: Json): AgentSignal[] {
    const said = asText(line.result);
    // Cursor puts everything it said into this, without a space in between.
    const last = this.lastMessage;
    const summary = last && said?.trimEnd().endsWith(last.trimEnd()) ? last : said;
    const failed = line.is_error === true || (asText(line.subtype) ?? "success") !== "success";
    const detail = said || "Cursor stopped with an error";
    const out: AgentSignal[] = [
      { type: "result", summary, failure: failed ? { reason: "agent_error", detail } : null },
    ];
    const usage = asObject(line.usage);
    const input = asNumber(usage.inputTokens);
    if (input !== null) {
      const cached = (asNumber(usage.cacheReadTokens) ?? 0) + (asNumber(usage.cacheWriteTokens) ?? 0);
      out.push({
        type: "usage",
        inputTokens: input + cached,
        outputTokens: asNumber(usage.outputTokens),
        costUsd: null,
        turns: null,
      });
    }
    return out;
  }
}

export const cursor: AgentAdapter = {
  program: "cursor-agent",
  install: "Install the Cursor CLI and run `cursor-agent login`, or set CURSOR_API_KEY.",
  find,
  launch,
  parser: (workdir) => new CursorParser(workdir),
  resumes: true,
  mustReport: true,
};
