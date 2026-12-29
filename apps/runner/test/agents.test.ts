import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentKind, DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS } from "@helix/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ClaudeParser } from "../src/agents/claude-code.ts";
import { CodexParser } from "../src/agents/codex.ts";
import { CursorParser } from "../src/agents/cursor.ts";
import { adapters } from "../src/agents/index.ts";
import type { AgentParser, LaunchInput } from "../src/agents/types.ts";
import { agentEnv, secretValues } from "../src/env.ts";
import { agentGitEnv } from "../src/git.ts";
import { readClaim } from "../src/jobs/execute.ts";
import { FIXTURES, World } from "./support/world.ts";

const WORKDIR = process.platform === "win32" ? "C:\\work dir\\exe_1" : "/work dir/exe_1";
const read = (parser: AgentParser, name: string) =>
  readFileSync(join(FIXTURES, name), "utf8")
    .replaceAll("$WORKDIR", JSON.stringify(WORKDIR).slice(1, -1))
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => parser.parse(line));

describe("reading what agents print", () => {
  test("Claude Code", () => {
    expect(read(new ClaudeParser(WORKDIR), "claude.jsonl")).toMatchObject([
      { type: "session", id: "5f0c" },
      { type: "message", text: "I'll look at the failing test." },
      { type: "tool_start", id: "t1", action: "command", name: "Bash", target: "pnpm test" },
      { type: "tool_end", id: "t1", ok: false, exitCode: 1, output: "Exit code 1\n1 failed" },
      { type: "tool_start", id: "t2", action: "edit", name: "Edit", target: "src/cart.ts" },
      { type: "tool_end", id: "t2", ok: true, files: ["src/cart.ts"] },
      { type: "log", text: "warning: something that is not JSON" },
      { type: "log", text: 'Claude Code sent "something_new", which HELIX does not know' },
      { type: "result", summary: "Fixed it.\n\nOutcome: solved", failure: null },
      { type: "usage", inputTokens: 1210, outputTokens: 80, costUsd: 0.12, turns: 3 },
    ]);
  });

  test.each([
    [{ subtype: "success", is_error: true, result: "API Error: 529" }, "agent_error", "API Error: 529"],
    [{ subtype: "error_max_budget_usd", is_error: true }, "budget_exceeded", "spending limit"],
    [{ subtype: "error_max_turns", is_error: false }, "agent_error", "turn limit"],
  ])("Claude Code reports a failure as %o", (line, reason, detail) => {
    const [result] = new ClaudeParser(WORKDIR).parse(JSON.stringify({ type: "result", ...line }));
    expect(result).toMatchObject({ type: "result", failure: { reason, detail: expect.stringContaining(detail) } });
  });

  test("tells about the account behind Claude Code only when its limit is in the way", () => {
    const say = (status: string) =>
      new ClaudeParser(WORKDIR)
        .parse(
          JSON.stringify({
            type: "rate_limit_event",
            rate_limit_info: { status, resetsAt: 1798221000, unifiedWindows: { seven_day: { utilization: 0.12 } } },
            session_id: "s",
          }),
        )
        .filter(({ type }) => type !== "session");
    expect(say("allowed")).toEqual([]);
    expect(say("allowed_warning")).toEqual([
      {
        type: "log",
        text: "Claude's usage limit for the account on this runner is almost reached, until 2026-12-25 17:50 UTC",
      },
    ]);
    expect(say("rejected")).toEqual([
      {
        type: "log",
        text: "Claude's usage limit for the account on this runner is reached, until 2026-12-25 17:50 UTC",
      },
    ]);
  });

  test("Claude Code tells its tokens before it is done, and sums up several answers", () => {
    const parser = new ClaudeParser(WORKDIR);
    const line = (value: object) => parser.parse(JSON.stringify(value)).filter(({ type }) => type === "usage");
    const message = (id: string, input_tokens: number) => ({
      type: "assistant",
      message: { id, content: [], usage: { input_tokens, output_tokens: 1 } },
    });
    expect(line(message("m1", 100))).toMatchObject([{ interim: true, inputTokens: 100, costUsd: null, turns: 1 }]);
    expect(line(message("m1", 100))).toMatchObject([{ inputTokens: 100, outputTokens: 1, turns: 1 }]);
    expect(line(message("m2", 50))).toMatchObject([{ inputTokens: 150, outputTokens: 2, turns: 2 }]);
    // A subagent costs tokens, but its messages are not turns of the agent.
    expect(line({ ...message("s1", 10), parent_tool_use_id: "t0" })).toMatchObject([{ inputTokens: 160, turns: 2 }]);
    const result = { type: "result", num_turns: 2, usage: { input_tokens: 160, output_tokens: 5 } };
    expect(line({ ...result, total_cost_usd: 0.1 })).toMatchObject([{ inputTokens: 160, turns: 2, costUsd: 0.1 }]);
    // It speaks again. The numbers go on from the final ones, which took the place of what was counted until then.
    expect(line(message("m3", 40))).toMatchObject([{ interim: true, inputTokens: 200, turns: 3, costUsd: null }]);
    expect(line({ ...result, total_cost_usd: 0.3 })).toMatchObject([{ inputTokens: 320, turns: 4, costUsd: 0.3 }]);
    // A session that is continued is another process, which tells only its own share. HELIX adds the earlier one.
    const resumed = new ClaudeParser(WORKDIR).parse(JSON.stringify({ session_id: "s", ...message("m4", 30) }));
    expect(resumed.at(-1)).toMatchObject({ interim: true, inputTokens: 30, turns: 1 });
  });

  test("Claude Code's subagents do not speak for it, and its HELIX tools have plain names", () => {
    const content = [
      { type: "text", text: "ok" },
      { type: "tool_use", id: "t", name: "mcp__helix__get_issue", input: {} },
    ];
    const line = JSON.stringify({ type: "assistant", parent_tool_use_id: "t0", message: { content } });
    expect(new ClaudeParser(WORKDIR).parse(line)).toMatchObject([{ type: "tool_start", name: "helix.get_issue" }]);
  });

  test("Claude Code's sign-in problem is explained to somebody who is not at that machine", () => {
    const line = { type: "result", is_error: true, result: "Not logged in · Please run /login" };
    const [result] = new ClaudeParser(WORKDIR).parse(JSON.stringify(line));
    expect(result).toMatchObject({
      failure: { detail: expect.stringMatching(/not signed in on this runner.*Run `claude`/) },
    });
  });

  test("Codex on Windows shows the command, not the shell around it", () => {
    const command = `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'node check.mjs'`;
    const item = { id: "i", type: "command_execution", command };
    const [start] = new CodexParser(WORKDIR).parse(JSON.stringify({ type: "item.started", item }));
    expect(start).toMatchObject({ target: "node check.mjs" });
    const nested = `/bin/bash -lc 'echo '"'"'a b'"'"' "$HOME"'`;
    const line = JSON.stringify({ type: "item.started", item: { ...item, id: "n", command: nested } });
    expect(new CodexParser(WORKDIR).parse(line)).toMatchObject([{ target: `echo 'a b' "$HOME"` }]);
    const open = JSON.stringify({ type: "item.started", item: { ...item, id: "o", command: "bash -lc 'oops" } });
    expect(new CodexParser(WORKDIR).parse(open)).toMatchObject([{ target: "bash -lc 'oops" }]);
  });

  test("Cursor's last message is its summary, and its tools keep their names and reasons", () => {
    const parser = new CursorParser(WORKDIR);
    const say = (text: string) =>
      parser.parse(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }));
    say("I will look.");
    say("Outcome: solved");
    expect(parser.parse('{"type":"result","result":"I will look.Outcome: solved"}')).toMatchObject([
      { summary: "Outcome: solved" },
    ]);
    const args = { providerIdentifier: "helix", toolName: "get_issue" };
    const call = (subtype: string, more: object) =>
      parser.parse(
        JSON.stringify({
          type: "tool_call",
          subtype,
          call_id: "k",
          tool_call: { hookAdditionalContexts: [], mcpToolCall: { args, ...more } },
        }),
      );
    expect(call("started", {})).toMatchObject([{ name: "helix.get_issue" }]);
    expect(call("completed", { result: { rejected: { reason: "Not allowed" } } })).toMatchObject([
      { ok: false, output: "Not allowed" },
    ]);
    expect(parser.parse('{"type":"connection","subtype":"reconnecting"}')).toMatchObject([{ type: "retry" }]);
    expect(parser.parse('{"type":"connection","subtype":"reconnected"}')).toEqual([]);
  });

  test("Codex", () => {
    expect(read(new CodexParser(WORKDIR), "codex.jsonl")).toMatchObject([
      { type: "session", id: "0199" },
      { type: "tool_start", id: "item_1", action: "command", target: "pnpm test" },
      { type: "tool_end", id: "item_1", ok: false, exitCode: 1, output: "1 failed\n" },
      { type: "tool_start", id: "item_2", action: "edit", target: "src/cart.ts" },
      { type: "tool_end", id: "item_2", ok: true, files: ["src/cart.ts"] },
      { type: "tool_start", id: "item_3", action: "other", name: "helix.get_issue" },
      { type: "tool_end", id: "item_3", ok: false, output: "not found" },
      { type: "retry", text: "Reconnecting... 1/5" },
      { type: "message", text: "Outcome: not solved" },
      { type: "result", summary: "Outcome: not solved", failure: null },
      { type: "usage", inputTokens: 900, outputTokens: 40, costUsd: null, turns: 1 },
    ]);
    const [failed] = new CodexParser(WORKDIR).parse('{"type":"turn.failed","error":{"message":"usage limit"}}');
    expect(failed).toMatchObject({ type: "result", failure: { reason: "agent_error", detail: "usage limit" } });
  });

  test("Cursor", () => {
    expect(read(new CursorParser(WORKDIR), "cursor.jsonl")).toMatchObject([
      { type: "session", id: "c-1" },
      { type: "message", text: "Looking." },
      { type: "tool_start", id: "k1", action: "command", name: "shell", target: "pnpm test" },
      { type: "tool_end", id: "k1", ok: false, exitCode: 1, output: "1 failed" },
      { type: "tool_start", id: "k2", action: "edit", target: "src/cart.ts" },
      { type: "tool_end", id: "k2", ok: true, files: ["src/cart.ts"] },
      { type: "result", summary: "Done.", failure: null },
      { type: "usage", inputTokens: 600, outputTokens: 30, costUsd: null },
    ]);
  });

  test("nothing a program prints makes a parser fail", () => {
    const lines = ["{", "[]", "null", "{}", '{"type":1}', '{"type":"assistant","message":null}', '{"type":"result"}'];
    const odd = ['{"type":"user","message":{"content":[null,1,{"type":"tool_result"}]}}', '{"type":"item.completed"}'];
    const calls = [
      '{"type":"tool_call","subtype":"completed"}',
      '{"type":"tool_call","subtype":"started","tool_call":7}',
    ];
    for (const parser of [new ClaudeParser(WORKDIR), new CodexParser(WORKDIR), new CursorParser(WORKDIR)])
      for (const line of [...lines, ...odd, ...calls]) expect(() => parser.parse(line)).not.toThrow();
  });

  test.each([
    ["Did it.\nOutcome: solved", true],
    ["**Outcome:** not solved\n", false],
    ["- Outcome: Solved.", true],
    ["Outcome: solved\nWait.\nOutcome: not solved", false],
    ["I solved it", null],
    [null, null],
  ])("the claim in %j is %j", (summary, claim) => expect(readClaim(summary)).toBe(claim));
});

describe("what agents are allowed", () => {
  let privateDir: string;
  beforeAll(async () => {
    privateDir = await mkdtemp(join(tmpdir(), "helix launch-"));
  });
  afterAll(() => rm(privateDir, { recursive: true }));

  const launch = (kind: AgentKind, change: Partial<LaunchInput> = {}) =>
    adapters[kind].launch({
      program: { file: kind, args: [] },
      workdir: WORKDIR,
      privateDir,
      prompt: "The prompt",
      model: null,
      command: ["tool", "--in={workdir}/src", "{prompt_file}"],
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 5, maxTurns: 40 },
      sessionRef: null,
      mcp: { url: "https://helix.test/mcp", token: "mcp-secret" },
      env: {},
      ...change,
    });
  const lookOnly = { ...DEFAULT_AGENT_PERMISSIONS, editFiles: false, runCommands: false, network: false };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  test("no agent gets the prompt or a token on its command line", async () => {
    for (const kind of ["claude_code", "codex", "cursor", "command"] as const) {
      const { args, stdin } = await launch(kind);
      expect(args.join(" ")).not.toMatch(/The prompt|mcp-secret/);
      if (kind !== "command") expect(stdin).toBe("The prompt");
    }
  });

  test("Claude Code", async () => {
    const usual = await launch("claude_code", { model: "opus", sessionRef: "s-1" });
    expect(after(usual.args, "--permission-mode")).toBe("acceptEdits");
    // Listed here they would be allowed on the whole machine. The mode allows them inside the working copy.
    expect(after(usual.args, "--allowedTools")).not.toContain("Edit");
    expect(usual.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
    expect(after(usual.args, "--model")).toBe("opus");
    expect(after(usual.args, "--resume")).toBe("s-1");
    expect(after(usual.args, "--max-budget-usd")).toBe("5");
    expect(after(usual.args, "--max-turns")).toBe("40");
    expect(usual.args).toContain("--strict-mcp-config");
    // What the repository configures for Claude Code can start programs.
    expect(after(usual.args, "--setting-sources")).toBe("user");
    expect(JSON.parse(after(usual.args, "--settings")!)).toMatchObject({ disableAllHooks: true });
    const strict = await launch("claude_code", { permissions: lookOnly });
    expect(after(strict.args, "--permission-mode")).toBe("default");
    const denied = after(strict.args, "--disallowedTools")?.split(",");
    expect(denied).toEqual(expect.arrayContaining(["Edit", "Write", "Bash", "WebFetch", "WebSearch"]));
    expect(after(strict.args, "--allowedTools")).toBe("mcp__helix");
    expect(strict.enforced).toHaveLength(5);
    if (process.platform !== "win32") expect((await stat(join(privateDir, "mcp.json"))).mode & 0o777).toBe(0o600);
  });

  test("Codex", async () => {
    const usual = await launch("codex", { model: "gpt", sessionRef: "s-1" });
    expect(usual.args.slice(0, 5)).toEqual(["exec", "--json", "-s", "workspace-write", "-C"]);
    // Options have to come before the subcommand, which does not know them.
    expect(usual.args.slice(-3)).toEqual(["resume", "s-1", "-"]);
    expect(usual.env.MCP_BEARER_TOKEN).toBe("mcp-secret");
    expect(usual.advisory.join()).toMatch(/Spending limit.*Turn limit/);
    // The repository's own .codex/config.toml could start programs.
    expect(usual.args.find((argument) => argument.startsWith("projects="))).toContain(
      `${JSON.stringify(WORKDIR)}={trust_level="untrusted"}`,
    );
    const env = {
      CODEX_HOME: join(privateDir, "codex"),
      CODEX_API_KEY: "k",
      OPENAI_BASE_URL: "https://gateway.test/v1",
    };
    const own = (await launch("codex", { env })).args;
    expect(own).toContain('openai_base_url="https://gateway.test/v1"');
    expect(own.join()).toMatch(/shell_environment_policy.exclude=.*KEY.*TOKEN/);
    // Codex applies "set" after "exclude". All of git's settings have to survive, or git itself stops working.
    const git = agentGitEnv();
    const withGit = (await launch("codex", { env: { ...env, ...git } })).args;
    const kept = withGit.filter((argument) => argument.startsWith("shell_environment_policy.set."));
    expect(kept).toHaveLength(Number(git.GIT_CONFIG_COUNT));
    for (const entry of kept) {
      const [, name = "", value = ""] = /^shell_environment_policy\.set\.(\w+)=(.*)$/.exec(entry) ?? [];
      expect(git[name]).toBe(JSON.parse(value));
    }
    // Without this Codex refuses every command on Windows. A stronger choice of the person's own stays.
    const weak = 'windows.sandbox="unelevated"';
    expect(own.includes(weak)).toBe(process.platform === "win32");
    await mkdir(env.CODEX_HOME);
    await writeFile(join(env.CODEX_HOME, "config.toml"), '[windows]\nsandbox = "elevated"\n');
    expect((await launch("codex", { env })).args).not.toContain(weak);
    const strict = await launch("codex", { permissions: lookOnly });
    expect(after(strict.args, "-s")).toBe("read-only");
    expect(strict.args).toEqual(
      expect.arrayContaining([
        "features.shell_tool=false",
        "sandbox_workspace_write.network_access=false",
        'web_search="disabled"',
      ]),
    );
  });

  test("Cursor", async () => {
    const usual = await launch("cursor", { sessionRef: "s-1" });
    expect(usual.args).toEqual(expect.arrayContaining(["--force", "--trust"]));
    // Cursor has no sandbox for Windows, and does not start when it is asked for one.
    expect(after(usual.args, "--sandbox")).toBe(process.platform === "win32" ? "disabled" : "enabled");
    expect(after(usual.args, "--workspace")).toBe(WORKDIR);
    expect(after(usual.args, "--resume")).toBe("s-1");
    expect(readFileSync(join(privateDir, "cursor-plugin", ".mcp.json"), "utf8")).not.toContain("mcp-secret");
    const strict = await launch("cursor", { permissions: lookOnly });
    expect(after(strict.args, "--mode")).toBe("plan");
    expect(strict.args).not.toContain("--force");
    // Servers a repository brings along are not approved, and its hooks are pointed out.
    expect(usual.args).not.toContain("--approve-mcps");
    const workdir = await mkdtemp(join(privateDir, "hooks-"));
    await mkdir(join(workdir, ".cursor"));
    await writeFile(join(workdir, ".cursor", "hooks.json"), '{"version":1,"hooks":{}}');
    expect((await launch("cursor", { workdir })).notes).toEqual([expect.stringContaining(".cursor/hooks.json")]);
    // Cursor cannot prevent these, and people are told so.
    expect(strict.advisory.join()).toMatch(/No commands.*No network/);
  });

  test("agents that were kept from loading a repository's instructions are told to read them", async () => {
    const workdir = await mkdtemp(join(privateDir, "guides-"));
    await writeFile(join(workdir, "AGENTS.md"), "Use tabs.");
    for (const kind of ["claude_code", "codex"] as const)
      expect((await launch(kind, { workdir })).stdin).toMatch(/^The prompt\n\n.*in AGENTS\.md\. Read that first/);
  });

  test("a custom command", async () => {
    const { args, stdin, enforced, advisory } = await launch("command", { permissions: lookOnly });
    const promptFile = join(privateDir, "prompt.md");
    expect(args).toEqual([`--in=${WORKDIR}/src`, promptFile]);
    expect(readFileSync(promptFile, "utf8")).toBe("The prompt");
    expect(stdin).toBe("");
    expect(enforced).toEqual([]);
    expect(advisory).toHaveLength(5);
    expect((await launch("command", { command: ["tool"] })).stdin).toBe("The prompt");
  });
});

/** Records how it was called, then plays a short session in Claude Code's stream format. */
const FAKE_CLAUDE = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const mcp = readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8");
const note = { args, mcp, env: process.env, stdin: readFileSync(0, "utf8") };
appendFileSync(NOTES, JSON.stringify(note) + "\\n");
writeFileSync("src/sum.mjs", "export const sum = (a, b) => a + b;\\n");
const say = (value) => console.log(JSON.stringify({ session_id: "session-1", ...value }));
say({ type: "system", subtype: "init" });
say({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: process.cwd() + "/src/sum.mjs" } }] } });
say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
say({ type: "result", subtype: "success", is_error: false, result: "Fixed.\\n\\nOutcome: solved", num_turns: 2, total_cost_usd: 0.5, usage: { input_tokens: 10, output_tokens: 5 } });
`;

/** Says something every few milliseconds, like an agent that works for long, and then ends or goes on for ever. */
const BUSY_CLAUDE = `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const say = (value) => console.log(JSON.stringify({ session_id: "session-1", ...value }));
let turns = 0;
setInterval(() => {
  turns += 1;
  say({ type: "assistant", message: { id: "m" + turns, content: [], usage: { input_tokens: 10, output_tokens: 1 } } });
  if (turns < 40 || ENDLESS) return;
  say({ type: "result", subtype: "success", is_error: false, result: "Outcome: solved", num_turns: 7, total_cost_usd: 0.5, usage: { input_tokens: 90, output_tokens: 9 } });
  process.exit(0);
}, 20);
`;

test.each([false, true])("tells now and then what Claude Code used so far (never ends: %s)", async (isEndless) => {
  const world = new World();
  try {
    world.install("claude", BUSY_CLAUDE.replace("ENDLESS", String(isEndless)));
    // Half a minute is 300 ms here, and the messages take 800.
    await world.start({ minuteMs: 600 });
    const agent = { kind: "claude_code" as const, model: null, command: [] };
    const run = world.api.add(world.execute(world.local(world.project()), "", { agent }));
    const told = () => run.events.filter(({ kind }) => kind === "usage").map(({ data }) => data);
    if (isEndless) {
      // A runner that dies now leaves these numbers behind.
      await world.api.until(() => told().length >= 3);
      run.control = "pause";
      const { outcome, usage } = await world.api.finished(run);
      expect(outcome).toBe("paused");
      expect(usage).toMatchObject({ costUsd: null, turns: expect.any(Number) });
      expect(usage!.turns).toBeGreaterThanOrEqual(told().at(-1)!.turns as number);
      expect(told().every(({ interim, costUsd }) => interim === true && costUsd === null)).toBe(true);
      return;
    }
    await world.api.finished(run);
    const final = { inputTokens: 90, outputTokens: 9, costUsd: 0.5, turns: 7, toolCalls: 0 };
    expect(told().at(-1)).toEqual(final);
    expect(run.finish?.usage).toEqual(final);
    const interim = told().slice(0, -1);
    expect(interim.length).toBeGreaterThanOrEqual(2);
    // Forty messages, and only a few reports.
    expect(interim.length).toBeLessThanOrEqual(8);
    expect(interim[0]).toMatchObject({ interim: true, costUsd: null });
  } finally {
    await world.close();
  }
});

test("runs an installed agent program from start to finish, and continues its session later", async () => {
  const world = new World();
  try {
    const notes = join(world.root, "calls.jsonl");
    world.install("claude", FAKE_CLAUDE.replace("NOTES", JSON.stringify(notes)));
    Object.assign(world.env, { ANTHROPIC_API_KEY: "sk-ant-of-the-person", OPENAI_API_KEY: "not-for-claude" });
    const repository = world.local(world.project());
    await world.start();
    const agent = { kind: "claude_code" as const, model: null, command: [] };
    const credentials = { gitToken: "git-secret", mcpToken: "mcp-secret" };
    const first = world.api.add(world.execute(repository, "", { agent, credentials }));
    expect(await world.api.finished(first)).toMatchObject({ outcome: "succeeded" });
    expect(world.api.hellos[0]?.capabilities).toContainEqual({
      kind: "claude_code",
      available: true,
      version: "9.9.9 (Claude Code)",
      note: null,
    });
    expect(first.sessionRef).toBe("session-1");
    expect(first.activities).toContain("Editing src/sum.mjs");
    expect(first.events.map(({ kind, title }) => [kind, title])).toEqual(
      expect.arrayContaining([
        ["file", "Edited src/sum.mjs"],
        ["usage", "The agent reports 10 input tokens, 5 output tokens, $0.50"],
      ]),
    );
    const { headSha, ...proposal } = first.proposals[0]!;
    expect(proposal).toMatchObject({
      agentClaimsSuccess: true,
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.5, turns: 2, toolCalls: 1 },
    });

    const resume = { sessionRef: "session-1", baseSha: first.started[0]!, headSha };
    await world.api.finished(world.api.add(world.execute(repository, "", { agent, credentials, resume })));
    const calls = readFileSync(notes, "utf8").trim().split("\n");
    const [one, two] = calls.map((line) => JSON.parse(line) as Record<"args" | "stdin" | "mcp", string>);
    const { env } = JSON.parse(calls[0]!) as { env: Record<string, string> };
    expect(one?.stdin).toMatch(/^Fix the totals\.[\s\S]*Outcome: solved/);
    expect(one?.args).not.toContain("--resume");
    expect(one?.mcp).toContain("mcp-secret");
    // The runner's own way to HELIX, not the address people use.
    expect(one?.mcp).toContain(`"${world.api.url}/mcp"`);
    expect(existsSync(one!.args[one!.args.indexOf("--mcp-config") + 1]!)).toBe(false);
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant-of-the-person" });
    expect(Object.keys(env).filter((name) => /^HELIX|OPENAI|UNRELATED/.test(name))).toEqual([]);
    expect(JSON.stringify(env)).not.toContain("git-secret");
    expect(two?.args).toContain("session-1");
    expect(two?.stdin).toContain("HELIX is continuing this session.");
    expect(two?.stdin).not.toContain("as it is now");

    const answer = { sessionRef: "session-1", baseSha: null, headSha: null };
    await world.api.finished(world.api.add(world.execute(repository, "", { agent, credentials, resume: answer })));
    const three = JSON.parse(readFileSync(notes, "utf8").trim().split("\n")[2]!) as { stdin: string };
    expect(three.stdin).toContain("It starts from main as it is now, which may have changed since.");
    await world.stop();
    expect(readdirSync(join(world.work, "private"))).toEqual([]);
  } finally {
    await world.close();
  }
  expect(world.api.problems).toEqual([]);
});

test("extra variables reach the agent and are kept out of what it prints, however they are written", () => {
  const env = { HELIX_AGENT_ENV: "Gateway_Api_Key", Gateway_Api_Key: "s3cret-value" };
  expect(agentEnv(env, "codex")).toMatchObject({ Gateway_Api_Key: "s3cret-value" });
  expect(secretValues(env)).toContain("s3cret-value");
});
