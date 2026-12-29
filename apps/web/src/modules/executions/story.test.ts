import type { ExecutionEvent } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { inFilter, outputExcerpt, storyText, tellStory } from "./story.ts";

let seq = 0;
const event = (kind: ExecutionEvent["kind"], title: string, more: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
  seq: seq++,
  kind,
  level: "info",
  title,
  detail: null,
  data: {},
  at: "2026-12-01T10:00:00.000Z",
  ...more,
});

describe("tellStory", () => {
  it("joins a command with its result, also when something else happened in between", () => {
    const story = tellStory([
      event("command", "pnpm test", { data: { callId: "a", target: "pnpm test", phase: "started" } }),
      event("message", "While that runs"),
      event("command", "pnpm test", {
        detail: "1 failed\n",
        data: { callId: "a", target: "pnpm test", phase: "finished", ok: false, exitCode: 1, durationMs: 900 },
      }),
    ]);
    expect(story.map((item) => item.kind)).toEqual(["command", "message"]);
    expect(story[0]).toMatchObject({ state: "failed", exitCode: 1, durationMs: 900, output: "1 failed" });
  });

  it("does not claim an exit code nobody reported", () => {
    const [item] = tellStory([
      event("command", "Bash ls", { data: { callId: "b", target: "ls", phase: "finished", ok: true, exitCode: null } }),
    ]);
    expect(item).toMatchObject({ command: "ls", state: "passed", exitCode: null });
  });

  it("leaves a command without a result running", () => {
    const [item] = tellStory([event("command", "sleep", { data: { callId: "c", target: "sleep", phase: "started" } })]);
    expect(item).toMatchObject({ state: "running" });
  });

  it("collects reading steps, and says an edit once", () => {
    const story = tellStory([
      event("tool", "Read src/a.ts", { data: { callId: "1", phase: "started" } }),
      event("tool", "Grep useCart", { data: { callId: "2", phase: "started" } }),
      event("tool", "Edit src/a.ts", { data: { callId: "3", phase: "started" } }),
      event("file", "Edited src/a.ts", { data: { path: "src/a.ts" } }),
      event("tool", "Write src/b.ts", { data: { callId: "4", phase: "started" } }),
      event("file", "Edited src/b.ts", { data: { path: "src/b.ts" } }),
      event("file", "Edited src/b.ts", { data: { path: "src/b.ts" } }),
    ]);
    expect(story).toHaveLength(2);
    expect(story[0]).toMatchObject({ kind: "steps", steps: [{ label: "Read src/a.ts" }, { label: "Grep useCart" }] });
    expect(story[1]).toMatchObject({ kind: "edits", paths: ["src/a.ts", "src/b.ts"] });
  });

  it("marks the step that did not work, wherever its result arrives", () => {
    const story = tellStory([
      event("tool", "Read gone.ts", { data: { callId: "9", phase: "started" } }),
      event("message", "Hm"),
      event("tool", "Read did not work", {
        level: "warn",
        detail: "No such file",
        data: { callId: "9", phase: "finished", ok: false },
      }),
    ]);
    expect(story).toHaveLength(2);
    expect(story[0]).toMatchObject({ steps: [{ label: "Read gone.ts", failed: "No such file" }] });
    expect(inFilter(story[0] as never, "problems")).toBe(true);
  });

  it("keeps the same check in two places apart, with the output of each", () => {
    const run = (where: string | null, code: number) => {
      const data = { check: "test", command: "pnpm test", ...(where ? { where } : {}) };
      const name = where ? `Tests ${where}` : "Tests";
      return [
        event("check", `${name}: pnpm test`, { data: { ...data, phase: "started" } }),
        event("check", `${name} output`, { detail: `line 1 ${code}`, data: { ...data, phase: "output" } }),
        event("check", `${name} output`, { detail: "line 2", data: { ...data, phase: "output" } }),
        event("check", `${name} done`, { data: { ...data, phase: "finished", exitCode: code, durationMs: 5 } }),
      ];
    };
    const story = tellStory([...run(null, 0), ...run("in a clean checkout", 1)]);
    expect(story).toHaveLength(2);
    expect(story[0]).toMatchObject({ name: "Tests", state: "passed", output: "line 1 0\nline 2" });
    expect(story[1]).toMatchObject({ name: "Tests in a clean checkout", state: "failed", exitCode: 1 });
  });

  it("starts a new entry when a check runs again", () => {
    const data = { check: "lint", command: "lint" };
    const once = () => [
      event("check", "Lint: lint", { data: { ...data, phase: "started" } }),
      event("check", "Lint passed", { data: { ...data, phase: "finished", exitCode: 0 } }),
    ];
    expect(tellStory([...once(), ...once()])).toHaveLength(2);
  });

  it("stays quick with a very long run", () => {
    const events = Array.from({ length: 60_000 }, (_, i) =>
      i % 3 === 0
        ? event("message", `Message ${i}`)
        : i % 3 === 1
          ? event("command", "ls", { data: { callId: `${i}`, target: "ls", phase: "finished", ok: true } })
          : event("log", `line ${i}`),
    );
    const from = performance.now();
    expect(tellStory(events)).toHaveLength(60_000);
    expect(performance.now() - from).toBeLessThan(400);
  });
});

it("searches what an entry shows", () => {
  const [item] = tellStory([
    event("command", "x", { detail: "E404 not found", data: { target: "npm view", phase: "finished", ok: false } }),
  ]);
  expect(storyText(item as never)).toContain("E404");
});

it("tells what a run used once, and is not cut up by the numbers on the way", () => {
  const story = tellStory([
    event("tool", "Read a.ts"),
    event("usage", "The agent reports 10 input tokens", { data: { interim: true, inputTokens: 10 } }),
    event("tool", "Read b.ts"),
    event("usage", "The agent reports 90 input tokens", { data: { inputTokens: 90 } }),
  ]);
  expect(story.map(({ kind }) => kind)).toEqual(["steps", "usage"]);
  expect(story[1]).toMatchObject({ title: "The agent reports 90 input tokens" });
});

describe("outputExcerpt", () => {
  const output = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
  it("shows the end", () =>
    expect(outputExcerpt(output, 4)).toEqual({ text: "line 96\nline 97\nline 98\nline 99", hidden: 96 }));
  it("shows the match when someone searches", () => {
    expect(outputExcerpt(output, 4, "LINE 42").text).toBe("line 40\nline 41\nline 42\nline 43");
  });
  it("prefers the counts of a test run to the numbers printed after them", () => {
    const summary = ["tests 3", "suites 0", "pass 3", "fail 0", "cancelled 0", "skipped 0", "todo 0", "duration_ms 57"];
    for (const mark of ["ℹ", "#"]) {
      const printed = ["✔ adds (1ms)", "✔ rounds (1ms)", ...summary.map((line) => `${mark} ${line}`)].join("\n");
      expect(outputExcerpt(printed, 4)).toEqual({
        text: summary
          .slice(0, 4)
          .map((line) => `${mark} ${line}`)
          .join("\n"),
        hidden: 6,
      });
      // What went wrong is printed after the counts, and matters more.
      expect(outputExcerpt(`${printed}\n\n✖ failing tests:\na\nb\nc\nd`, 4).text).toBe("a\nb\nc\nd");
    }
  });
  it("never hides a single line", () => expect(outputExcerpt("a\nb\nc", 2)).toEqual({ text: "a\nb\nc", hidden: 0 }));
});
