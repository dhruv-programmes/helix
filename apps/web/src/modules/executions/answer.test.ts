import type { Execution, Runner } from "@helix/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { readUnfinished } from "@/data/unfinished.ts";
import { ApiError } from "@/lib/api.ts";
import {
  answerKey,
  canGoOn,
  continueTitle,
  continueWork,
  isWaitingForAnswer,
  placeToGoOn,
  sendAnswer,
  useSentAnswers,
} from "./answer.ts";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api }));

const run = (id: string, patch: Partial<Execution> = {}) =>
  ({
    id,
    number: 7,
    issueId: "iss_1",
    repositoryId: "rep_1",
    agentId: "agt_1",
    runnerId: "run_1",
    environment: "local",
    baseBranch: "main",
    state: "failed",
    failureReason: "needs_answer",
    previousExecutionId: null,
    ...patch,
  }) as Execution;
const runner = (id: string, environment: "local" | "cloud" = "local") => ({ id, environment }) as Runner;

describe("a question from an agent", () => {
  it("is settled by any run that goes on from it", () => {
    const asked = run("exe_1");
    expect(isWaitingForAnswer(asked, [asked])).toBe(true);
    expect(isWaitingForAnswer(asked, [asked, run("exe_2", { number: 8, previousExecutionId: "exe_1" })])).toBe(false);
    expect(isWaitingForAnswer(run("exe_3", { failureReason: "no_changes" }), [])).toBe(false);
  });

  it("goes back to the runner that has the session, and to any other when that one is gone", () => {
    expect(placeToGoOn(run("exe_1"), [runner("run_2"), runner("run_1")])).toEqual({
      environment: "local",
      runnerId: "run_1",
    });
    expect(placeToGoOn(run("exe_1"), [runner("run_2")])).toEqual({ environment: "local", runnerId: null });
    expect(placeToGoOn(run("exe_1"), [runner("run_1", "cloud")]).runnerId).toBeNull();
  });
});

describe("sending an answer", () => {
  const rules = { permissions: { editFiles: true }, limits: { maxMinutes: 30 } };
  beforeEach(() => {
    api.mockReset();
    queryClient.clear();
    sessionStorage.clear();
  });

  it("starts one run with the same rules, however often it is pressed", async () => {
    api.mockImplementation(async (name: string) => (name === "executions.get" ? { execution: rules } : {}));
    const asked = run("exe_1");
    const first = sendAnswer(asked, " Up, always. ");
    expect(useSentAnswers.getState().exe_1).toBe("Up, always.");
    expect(await sendAnswer(asked, "Up, always.")).toBe(false);
    expect(await first).toBe(true);
    const sent = api.mock.calls.filter(([name]) => name === "executions.dispatch");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[1].body).toMatchObject({
      issueId: "iss_1",
      repositoryId: "rep_1",
      agentId: "agt_1",
      environment: "local",
      baseBranch: "main",
      instructions: "Up, always.",
      previousExecutionId: "exe_1",
      ...rules,
    });
    expect(useSentAnswers.getState()).toEqual({});
  });

  it("puts the text back when the server refuses", async () => {
    api.mockImplementation(async (name: string) => {
      if (name === "executions.get") return { execution: rules };
      throw new ApiError(409, "conflict", "Claude is already working on it");
    });
    expect(await sendAnswer(run("exe_1"), "Up")).toBe(false);
    expect(readUnfinished(answerKey("exe_1"))).toBe("Up");
    expect(useSentAnswers.getState()).toEqual({});
  });
});

describe("work that a run left unfinished", () => {
  const left = run("exe_1", { failureReason: "timeout", headSha: "a".repeat(40), filesChanged: 2 });
  const put = (collection: "agents" | "runners" | "executions", row: { id: string }) =>
    store.addOptimistic(row.id, [{ collection, id: row.id, change: row }]);
  beforeEach(() => {
    api.mockReset();
    queryClient.clear();
    put("agents", { id: "agt_1", name: "Claude", kind: "claude_code", enabled: true } as { id: string });
    put("runners", runner("run_1"));
    put("executions", left);
  });
  afterEach(() => {
    for (const id of ["agt_1", "run_1", "exe_1", "exe_2", "exe_3"]) store.settle(id);
  });

  it("can be gone on from once, while the runner that has it is there", () => {
    expect(canGoOn(left)).toBe(true);
    expect(canGoOn(run("exe_1", { failureReason: "no_changes", headSha: "a", filesChanged: 2 }))).toBe(false);
    expect(canGoOn(run("exe_1", { failureReason: "runner_lost", headSha: null, filesChanged: 0 }))).toBe(false);
    put("executions", run("exe_2", { number: 8, state: "queued", previousExecutionId: "exe_1" }));
    expect(canGoOn(left)).toBe(false);
    // A run that broke down before it added anything does not use the work up.
    store.settle("exe_2");
    const nothing = { headSha: null, filesChanged: 0, failureReason: "agent_error" as const };
    put("executions", run("exe_2", { number: 8, previousExecutionId: "exe_1", ...nothing }));
    expect(canGoOn(left)).toBe(true);
    put("executions", run("exe_3", { number: 9, state: "ready", previousExecutionId: "exe_2", headSha: "b" }));
    expect(canGoOn(left)).toBe(false);
    store.settle("exe_3");
    store.settle("exe_2");
    store.settle("run_1");
    expect(canGoOn(left)).toBe(false);
  });

  it.each([
    ["sent back", { state: "completed", failureReason: null, review: "changes_requested" }],
    ["a question", { failureReason: "needs_answer" }],
    ["unfinished", {}],
  ] as const)("is offered on a later run that broke down: %s", async (_, patch) => {
    api.mockImplementation(async (name: string) =>
      name === "executions.get" ? { execution: { permissions: {}, limits: {}, instructions: "English." } } : {},
    );
    put("executions", run("exe_1", { headSha: "a", filesChanged: 2, failureReason: "timeout", ...patch }));
    const broken = run("exe_2", {
      number: 8,
      previousExecutionId: "exe_1",
      failureReason: "agent_error",
      headSha: null,
      filesChanged: 0,
      runnerId: null,
    });
    put("executions", broken);
    expect(canGoOn(broken)).toBe(true);
    expect(continueTitle(broken)).toBe("Continue from run 7");
    await continueWork(broken);
    const sent = api.mock.calls.find(([name]) => name === "executions.dispatch");
    expect(sent?.[1].body).toMatchObject({
      // The server looks for the work itself, and has to know how this run ended.
      previousExecutionId: "exe_2",
      goOn: true,
      runnerId: "run_1",
      instructions: "English.",
    });
  });

  it("is not offered after a run that somebody approved", () => {
    put("executions", run("exe_1", { state: "completed", failureReason: null, review: "approved", headSha: "a" }));
    const broken = run("exe_2", { previousExecutionId: "exe_1", failureReason: "agent_error", headSha: null });
    put("executions", broken);
    expect(canGoOn(broken)).toBe(false);
  });

  it("goes on with the same instructions, rules and runner, however often it is pressed", async () => {
    const rules = { permissions: { editFiles: true }, limits: { maxMinutes: 30 }, instructions: "Mind the tax." };
    api.mockImplementation(async (name: string) => (name === "executions.get" ? { execution: rules } : {}));
    await Promise.all([continueWork(left), continueWork(left)]);
    const sent = api.mock.calls.filter(([name]) => name === "executions.dispatch");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[1].body).toMatchObject({
      previousExecutionId: "exe_1",
      runnerId: "run_1",
      agentId: "agt_1",
      ...rules,
    });
    expect(sent[0]?.[1].body.startOver).toBeUndefined();
  });
});
