import {
  type Agent,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  type Execution,
  type Runner,
} from "@helix/contracts";
import { describe, expect, it } from "vitest";
import {
  alreadyOnIt,
  describeRules,
  joinCommand,
  parsePaths,
  permit,
  splitCommand,
  timeLimit,
  usualAgent,
  usualPlace,
  whyItWaits,
} from "./dispatch.ts";

const runner = (name: string, patch: Partial<Runner> = {}): Runner =>
  ({
    id: name,
    name,
    environment: "local",
    online: true,
    capabilities: [{ kind: "codex", available: true, version: null, note: null }],
    maxConcurrency: 1,
    activeCount: 0,
    ...patch,
  }) as Runner;
const agent = (id: string, kind: Agent["kind"], enabled = true) => ({ id, kind, enabled }) as Agent;
const anywhere = { environment: "local", runnerId: null } as const;

describe("choosing for someone", () => {
  const agents = [agent("off", "cursor", false), agent("claude", "claude_code"), agent("codex", "codex")];
  const run = (agentId: string, createdAt: string, by = "me") =>
    ({ agentId, createdAt, createdBy: { type: "user", id: by, name: "" } }) as Execution;
  it("takes the agent this person used last", () => {
    const runs = [run("codex", "2026-01-02"), run("claude", "2026-01-01"), run("claude", "2026-01-03", "someone")];
    expect(usualAgent(agents, runs, [], "me")?.id).toBe("codex");
    expect(usualAgent(agents, [run("off", "2026-01-05"), ...runs], [], "me")?.id).toBe("codex");
  });
  it("else one that can start now, and never one that is off", () => {
    expect(usualAgent(agents, [], [runner("a")], "me")?.id).toBe("codex");
    expect(usualAgent(agents, [], [], "me")?.id).toBe("claude");
    expect(usualAgent([agent("off", "cursor", false)], [], [], "me")).toBeUndefined();
  });
  it("goes where the agent can start", () => {
    expect(usualPlace([], "codex").environment).toBe("local");
    const cloud = runner("c", { environment: "cloud" });
    expect(usualPlace([runner("a", { online: false }), cloud], "codex").environment).toBe("cloud");
    expect(usualPlace([runner("a"), cloud], "codex").environment).toBe("local");
  });
});

describe("whyItWaits", () => {
  it("is silent when a runner can start", () => expect(whyItWaits([runner("a")], "codex", anywhere)).toBeNull());
  it("says what is missing", () => {
    expect(whyItWaits([], "codex", anywhere)).toContain("No runner is connected");
    expect(whyItWaits([runner("a", { online: false })], "codex", anywhere)).toContain(
      "No local runner with OpenAI Codex",
    );
    expect(whyItWaits([runner("a")], "cursor", { ...anywhere, runnerId: "a" })).toContain("a does not have Cursor");
    expect(whyItWaits([runner("a", { online: false })], "codex", { ...anywhere, runnerId: "a" })).toContain(
      "a is offline",
    );
    expect(whyItWaits([runner("a", { activeCount: 1 })], "codex", anywhere)).toContain("busy");
  });
  it("points at a machine that could start instead", () => {
    const cloud = runner("Cloud", { environment: "cloud" });
    expect(whyItWaits([runner("a", { online: false }), cloud], "codex", anywhere)).toContain("Cloud could start now");
  });
});

it("knows when the agent is already on it", () => {
  const runs = [
    { agentId: "a", state: "ready" },
    { agentId: "b", state: "paused" },
  ] as Execution[];
  expect(alreadyOnIt(runs, "a")).toBeUndefined();
  expect(alreadyOnIt(runs, "b")).toBe(runs[1]);
});

it("describes the rules without hiding what is off", () => {
  expect(describeRules(DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS)).toBe(
    "May change files and run commands, but not use the network. After approval the branch stays on the runner until a reviewer pushes it. Stops after 45 minutes.",
  );
  expect(
    describeRules(
      {
        ...DEFAULT_AGENT_PERMISSIONS,
        editFiles: false,
        runCommands: false,
        pushBranch: true,
        allowedPaths: ["src/**"],
      },
      { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 5 },
    ),
  ).toBe("May only read. Only in src/**. After approval HELIX pushes the branch. Stops after 45 minutes or $5.00.");
});

it("does not speak of a branch when nothing may change", () =>
  expect(describeRules({ ...DEFAULT_AGENT_PERMISSIONS, editFiles: false }, DEFAULT_EXECUTION_LIMITS)).not.toContain(
    "branch",
  ));

it("writes a time limit like a person would", () =>
  expect([1, 45, 60, 90, 480].map(timeLimit)).toEqual(["1 minute", "45 minutes", "1 hour", "1 h 30 min", "8 hours"]));

it("switches pushing and pull requests together", () => {
  const both = permit(DEFAULT_AGENT_PERMISSIONS, "openPullRequest", true);
  expect(both).toMatchObject({ pushBranch: true, openPullRequest: true });
  expect(permit(both, "pushBranch", false)).toMatchObject({ pushBranch: false, openPullRequest: false });
  expect(permit(both, "openPullRequest", false)).toMatchObject({ pushBranch: true, openPullRequest: false });
});

it("reads paths however they are written", () =>
  expect(parsePaths("src/**, ./docs\n/tests/\n\nsrc/**")).toEqual(["src/**", "docs", "tests/"]));

describe("commands", () => {
  it("splits like a person expects, without a shell", () => {
    expect(splitCommand(`node "C:\\My agent\\run.mjs" --prompt {prompt_file} --say 'two words' ""`)).toEqual([
      "node",
      "C:\\My agent\\run.mjs",
      "--prompt",
      "{prompt_file}",
      "--say",
      "two words",
      "",
    ]);
    expect(splitCommand("  ")).toEqual([]);
  });
  it("survives being shown and saved again", () => {
    for (const parts of [["node", "a b", 'say "hi"', ""], ["C:\\a b\\c.exe", "x"], ["it's"]])
      expect(splitCommand(joinCommand(parts))).toEqual(parts);
  });
});
