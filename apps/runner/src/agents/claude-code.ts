import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findProgram, run } from "../process.ts";
import { CappedText } from "../text.ts";
import {
  asList,
  asNumber,
  asObject,
  asText,
  type Json,
  logLine,
  parseObject,
  toolStart,
  withGuides,
} from "./shared.ts";
import type { AgentAdapter, AgentParser, AgentSignal, Launch, LaunchInput } from "./types.ts";

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const COMMAND_TOOLS = ["Bash", "PowerShell", "Monitor", "BashOutput", "KillShell"];
const WEB_TOOLS = ["WebFetch", "WebSearch"];

/**
 * Claude Code can cut commands off from the network on macOS, and on Linux when these two tools are installed. Many
 * containers do not allow the first one to work, so it is tried.
 */
async function hasSandbox(input: LaunchInput): Promise<boolean> {
  if (process.platform === "darwin") return true;
  if (process.platform !== "linux") return false;
  const [bwrap, socat] = await Promise.all([findProgram("bwrap", input.env), findProgram("socat", input.env)]);
  if (!bwrap || !socat) return false;
  const args = ["--unshare-all", "--ro-bind", "/", "/", "--proc", "/proc", "true"];
  const tried = await run(bwrap, args, { cwd: input.privateDir, env: input.env, timeoutMs: 5_000 });
  return tried.code === 0;
}

const SIGN_IN = "Run `claude` there once to sign in, or set ANTHROPIC_API_KEY for the runner and restart it.";

async function launch(input: LaunchInput): Promise<Launch> {
  const { permissions, limits } = input;
  const allowed = [
    ...(permissions.runCommands ? COMMAND_TOOLS : []),
    ...(permissions.network ? WEB_TOOLS : []),
    ...(input.mcp ? ["mcp__helix"] : []),
  ];
  const denied = [
    ...(permissions.editFiles ? [] : EDIT_TOOLS),
    ...(permissions.runCommands ? [] : COMMAND_TOOLS),
    ...(permissions.network ? [] : WEB_TOOLS),
  ];
  // The editing tools are not in the list above, because that would allow them everywhere on this machine.
  const enforced = permissions.editFiles
    ? ["Editing tools only work inside the working copy, unless this machine's own Claude Code settings allow more"]
    : [];
  const advisory: string[] = [];
  const notes: string[] = [];
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  // A repository's own settings can start programs, whatever this run allows. Hooks are left out altogether: the ones
  // of the person whose machine this is were not written for runs nobody watches.
  args.push("--setting-sources", "user");
  const settings: Record<string, unknown> = { disableAllHooks: true };
  // Not "plan" for a run that may only look: there Claude Code asks a second model about every command, and ends with an
  // error after a good answer when that one does not reply. Without its editing tools it cannot edit in either.
  args.push("--permission-mode", permissions.editFiles ? "acceptEdits" : "default");
  if (allowed.length > 0) args.push("--allowedTools", allowed.join(","));
  if (denied.length > 0) args.push("--disallowedTools", denied.join(","));
  if (!permissions.editFiles)
    enforced.push("No file changes: editing tools removed, and whatever a command changes is discarded");
  if (!permissions.runCommands) enforced.push("No commands: command tools removed");
  else if (permissions.editFiles) advisory.push("Commands can write outside the working copy");
  if (!permissions.network) {
    enforced.push("No web tools");
    if (permissions.runCommands) {
      if (await hasSandbox(input)) {
        settings.sandbox = { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false };
        enforced.push("No network for commands: Claude Code's sandbox");
      } else advisory.push("No network for commands: Claude Code has no sandbox on this machine");
    }
  }
  args.push("--settings", JSON.stringify(settings));
  if (limits.maxTurns !== null) {
    args.push("--max-turns", String(limits.maxTurns));
    enforced.push(`At most ${limits.maxTurns} turns`);
  }
  if (limits.maxCostUsd !== null) {
    args.push("--max-budget-usd", String(limits.maxCostUsd));
    enforced.push(`At most $${limits.maxCostUsd}, by Claude Code's own estimate`);
    if (input.sessionRef)
      notes.push("Claude Code only tells its cost at the end, so what it spent before a pause is not in this limit");
  }
  if (input.model) args.push("--model", input.model);
  if (input.sessionRef) args.push("--resume", input.sessionRef);
  // Strict, so that servers configured for the person's own use are not available to a HELIX run.
  args.push("--strict-mcp-config");
  if (input.mcp) {
    const file = join(input.privateDir, "mcp.json");
    const helix = { type: "http", url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } };
    await writeFile(file, JSON.stringify({ mcpServers: { helix } }), { mode: 0o600 });
    args.push("--mcp-config", file);
  }
  // Without the repository's settings, Claude Code does not load these by itself.
  const stdin = withGuides(input, ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]);
  // A command left running in the background, such as a server, would keep Claude Code waiting long after its answer.
  const env = { ...input.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" };
  return { program: input.program, args, stdin, env, enforced, advisory, notes };
}

interface Tokens {
  input: number;
  output: number;
}

function tokensOf(value: unknown): Tokens | null {
  const usage = asObject(value);
  const input = asNumber(usage.input_tokens);
  if (input === null) return null;
  const cached = (asNumber(usage.cache_read_input_tokens) ?? 0) + (asNumber(usage.cache_creation_input_tokens) ?? 0);
  return { input: input + cached, output: asNumber(usage.output_tokens) ?? 0 };
}

/** Its own words are for somebody who sits at the terminal it runs in. */
function explain(said: string): string {
  if (/not logged in|\/login\b/i.test(said)) return `Claude Code is not signed in on this runner. ${SIGN_IN}`;
  if (/invalid api key|\b401\b|authentication_failed/i.test(said))
    return `${said}\nThe model service refused Claude Code's key. ${SIGN_IN}`;
  return said;
}

/** What Claude Code says each time a request did not go through. */
function retryOf(line: Json): AgentSignal {
  const status = asNumber(line.error_status);
  const attempt = asNumber(line.attempt);
  const cause = [asText(line.error)?.replaceAll("_", " "), status].filter(Boolean).join(", ");
  const of = asNumber(line.max_retries);
  const count = attempt === null ? "" : `, attempt ${attempt}${of === null ? "" : ` of ${of}`}`;
  const text = `The model service did not answer${cause ? ` (${cause})` : ""}. Trying again${count}`;
  // Asking again does not repair a key.
  const refused = (status === 401 || status === 403) && (attempt ?? 0) >= 3;
  return refused
    ? { type: "retry", text, giveUp: `The model service refused Claude Code's sign-in (${status}). ${SIGN_IN}` }
    : { type: "retry", text };
}

/** How much of the account's allowance is left concerns its owner, and the people reading this only once it is in the way. */
function allowanceOf(info: Json): AgentSignal[] {
  const status = asText(info.status);
  if (!status || status === "allowed") return [];
  const seconds = asNumber(info.resetsAt);
  const until =
    seconds === null ? "" : `, until ${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const text = status.includes("warning")
    ? `Claude's usage limit for the account on this runner is almost reached${until}`
    : `Claude's usage limit for the account on this runner is reached${until}`;
  return [{ type: "log", text }];
}

function resultOf(line: Json): AgentSignal {
  const text = asText(line.result);
  const subtype = asText(line.subtype) ?? "";
  // is_error decides. Claude Code can report a failed request with the subtype "success".
  if (line.is_error !== true && !subtype.startsWith("error")) return { type: "result", summary: text, failure: null };
  const errors = Array.isArray(line.errors) ? line.errors.filter((error) => typeof error === "string").join("\n") : "";
  // The errors first: the text can be a good answer that something else came after.
  const detail = explain(errors || text || `Claude Code stopped with "${subtype || "an error"}"`);
  if (/max_budget/.test(subtype))
    return {
      type: "result",
      summary: text,
      failure: { reason: "budget_exceeded", detail: "Claude Code reached the spending limit of this run." },
    };
  if (/max_turns/.test(subtype))
    return {
      type: "result",
      summary: text,
      failure: { reason: "agent_error", detail: "Claude Code reached the turn limit of this run." },
    };
  return { type: "result", summary: text, failure: { reason: "agent_error", detail } };
}

/** Tool results are a string, or a list of blocks of which only text is worth keeping. */
const contentText = (content: unknown): string =>
  asText(content) ??
  asList(content)
    .map((block) => asText(block.text) ?? "")
    .join("\n");

export class ClaudeParser implements AgentParser {
  private session: string | null = null;
  private readonly edits = new Map<string, string>();
  /** What finished answers used, and the messages since then. A message comes in several lines with one id. */
  private readonly done = { input: 0, output: 0, turns: 0 };
  private readonly open = new Map<string, Tokens>();
  /** Its own messages since then. Each is a turn, and what a subagent says is not. */
  private readonly openTurns = new Set<string>();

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
    const content = asObject(line.message).content;
    if (line.type === "assistant") {
      // A subagent talks to the agent, not to the people reading this. What it does is still shown.
      const isInner = asText(line.parent_tool_use_id) !== null;
      if (typeof content === "string" && !isInner) out.push({ type: "message", text: content });
      for (const block of asList(content)) if (!isInner || block.type !== "text") out.push(...this.block(block));
      out.push(...this.count(asObject(line.message), isInner));
    } else if (line.type === "user") {
      for (const block of asList(content)) if (block.type === "tool_result") out.push(this.toolEnd(block));
    } else if (line.type === "result") out.push(resultOf(line), this.finish(line));
    else if (line.type === "system" && line.subtype === "api_retry") out.push(retryOf(line));
    else if (asNumber(line.total_cost_usd) !== null) out.push(this.finish(line));
    else if (line.type === "rate_limit_event") out.push(...allowanceOf(asObject(line.rate_limit_info)));
    // Its own lines carry the session. A new kind can hold details of the account, so only its name is told.
    else if (session && line.type !== "system")
      out.push(...logLine(`Claude Code sent "${asText(line.type) ?? "something"}", which HELIX does not know`));
    else if (line.type !== "system") out.push(...logLine(text));
    return out;
  }

  /** So that a run that is stopped halfway still knows its tokens and turns. Claude Code only sums them up at the end. */
  private count(message: Json, isInner: boolean): AgentSignal[] {
    const id = asText(message.id);
    const tokens = tokensOf(message.usage);
    if (!id || !tokens) return [];
    this.open.set(id, tokens);
    if (!isInner) this.openTurns.add(id);
    const { input, output } = [...this.open.values()].reduce(
      (sum, one) => ({ input: sum.input + one.input, output: sum.output + one.output }),
      this.done,
    );
    const turns = this.done.turns + this.openTurns.size || null;
    return [{ type: "usage", interim: true, inputTokens: input, outputTokens: output, costUsd: null, turns }];
  }

  /** Tokens and turns are those of one answer. The cost is that of the whole session. */
  private finish(line: Json): AgentSignal {
    const tokens = tokensOf(line.usage);
    const turns = asNumber(line.num_turns);
    if (tokens) {
      this.open.clear();
      this.done.input += tokens.input;
      this.done.output += tokens.output;
    }
    if (turns !== null) this.openTurns.clear();
    this.done.turns += turns ?? 0;
    return {
      type: "usage",
      inputTokens: tokens && this.done.input,
      outputTokens: tokens && this.done.output,
      costUsd: asNumber(line.total_cost_usd),
      turns: turns && this.done.turns,
    };
  }

  private block(block: Json): AgentSignal[] {
    if (block.type === "text") return asText(block.text)?.trim() ? [{ type: "message", text: String(block.text) }] : [];
    if (block.type !== "tool_use") return [];
    const id = asText(block.id) ?? "";
    const start = toolStart(
      id,
      (asText(block.name) ?? "tool").replace(/^mcp__(.+?)__/, "$1."),
      block.input,
      this.workdir,
    );
    if (start.action === "edit" && start.target) this.edits.set(id, start.target);
    return [start];
  }

  private toolEnd(block: Json): AgentSignal {
    const id = asText(block.tool_use_id) ?? "";
    const ok = block.is_error !== true;
    const output = contentText(block.content);
    const file = this.edits.get(id);
    this.edits.delete(id);
    // Claude Code writes the exit code into the text, and only when the command failed.
    const code = /^(?:Error: )?Exit code (\d+)/i.exec(output)?.[1];
    return {
      type: "tool_end",
      id,
      ok,
      output,
      exitCode: code === undefined ? null : Number(code),
      ...(file && ok ? { files: [file] } : {}),
    };
  }
}

export const claudeCode: AgentAdapter = {
  program: "claude",
  install: "Install Claude Code and run `claude` once to sign in, or set ANTHROPIC_API_KEY.",
  async check(program, env) {
    const said = new CappedText(8_000, 0);
    const args = ["auth", "status"];
    await run(program, args, {
      cwd: process.cwd(),
      env,
      timeoutMs: 20_000,
      onStdout: (chunk) => said.push(chunk.toString("utf8")),
    });
    return /"loggedIn":\s*false/.test(said.toString()) ? `Not signed in. ${SIGN_IN}` : null;
  },
  launch,
  parser: (workdir) => new ClaudeParser(workdir),
  resumes: true,
  mustReport: true,
};
