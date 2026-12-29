import { describe, expect, it } from "vitest";
import {
  canTransition,
  createId,
  EVIDENCE_ALLOWED_SOURCES,
  EXECUTION_STATES,
  EXECUTION_TRANSITIONS,
  endpoints,
  ID_PATTERN,
  idSchema,
  isActiveExecution,
  issueCreateSchema,
  isWorkingExecution,
  TERMINAL_EXECUTION_STATES,
} from "../src/index.ts";

describe("ids", () => {
  it("are prefixed, valid and sort by creation time", () => {
    const a = createId("issue", 1_700_000_000_000);
    const b = createId("issue", 1_700_000_000_001);
    expect(a).toMatch(ID_PATTERN);
    expect(idSchema("issue").safeParse(a).success).toBe(true);
    expect(idSchema("project").safeParse(a).success).toBe(false);
    expect(a.slice(0, 13) < b.slice(0, 13)).toBe(true);
  });
  it("do not collide in a burst, and keep the order they were made in", () => {
    const ids = Array.from({ length: 20_000 }, () => createId("issue", 1));
    expect(new Set(ids).size).toBe(20_000);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe("execution lifecycle", () => {
  it("lets nothing leave a terminal state", () => {
    for (const state of TERMINAL_EXECUTION_STATES) expect(EXECUTION_TRANSITIONS[state]).toEqual([]);
  });
  it("only completes from review", () => {
    for (const state of EXECUTION_STATES) expect(canTransition(state, "completed")).toBe(state === "ready");
  });
});

describe("counting runs", () => {
  it("calls a run working only while somebody works on it", () => {
    expect(EXECUTION_STATES.filter(isWorkingExecution)).toEqual(["preparing", "running", "verifying"]);
    for (const state of ["queued", "paused"] as const) expect(isActiveExecution(state)).toBe(true);
  });
});

describe("evidence", () => {
  it("never accepts an agent as the source of anything but its own report", () => {
    for (const [level, sources] of Object.entries(EVIDENCE_ALLOWED_SOURCES)) {
      expect(sources.includes("agent")).toBe(level === "agent_report");
    }
  });
});

describe("signing in", () => {
  it("says what to enter when nothing was", () => {
    const result = endpoints["auth.login"].body.safeParse({ email: "", password: "" });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "Enter the email address you sign in with",
      "Enter your password",
    ]);
  });
});

describe("a title", () => {
  it("is one line, also when it was pasted from several", () => {
    const { title } = issueCreateSchema.parse({ projectId: "prj_1", title: " Pay button\r\n  does nothing\n" });
    expect(title).toBe("Pay button does nothing");
  });
});

describe("endpoints", () => {
  it("have unique method and path pairs", () => {
    const keys = Object.values(endpoints).map((e) => `${e.method} ${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
