import { describe, expect, it } from "vitest";
import { fuzzyScore } from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

const COMMANDS = [
  "Go to issues",
  "Go to inbox",
  "Go to feedback",
  "Go to projects",
  "Go to settings",
  "Create issue",
  "Create project",
  "Create view",
  "Change status",
  "Change priority",
  "Assign to me",
  "Assign to",
  "Add label",
  "Remove label",
  "Copy link",
  "Copy branch name",
  "Start execution",
  "Toggle theme",
  "Open command bar",
  "Sign out",
];
const best = (query: string) =>
  COMMANDS.map((title) => ({ title, score: fuzzyScore(query, title)?.score ?? -1 }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => b.score - a.score)
    .map(({ title }) => title);

describe("fuzzyScore", () => {
  it.each([
    ["go to issues", "Go to issues"],
    ["issues", "Go to issues"],
    ["gtse", "Go to settings"],
    ["goin", "Go to inbox"],
    ["gtis", "Go to issues"],
    ["cp", "Create project"],
    ["cs", "Change status"],
    ["set stat", ""],
    ["ch pri", "Change priority"],
    ["prio", "Change priority"],
    ["atm", "Assign to me"],
    ["crtiss", "Create issue"],
    ["cbn", "Copy branch name"],
    ["signout", "Sign out"],
    ["togle", "Toggle theme"],
    ["chnage status", "Change status"],
    ["exceution", "Start execution"],
    ["label", "Add label"],
    ["branch copy", "Copy branch name"],
    ["zzz", ""],
  ])("finds %s", (query, expected) => {
    expect(best(query)[0] ?? "").toBe(expected);
  });

  it("finds everything with the same initials", () => {
    expect(best("gti").slice(0, 2).sort()).toEqual(["Go to inbox", "Go to issues"]);
  });

  it("does not match letters scattered at random", () => {
    expect(fuzzyScore("aem", "Assign everyone in the workspace to me")).toBeNull();
    expect(fuzzyScore("xy", "Create issue")).toBeNull();
  });

  it("marks what matched", () => {
    const marked = (query: string, target: string) =>
      fuzzyScore(query, target)?.ranges.map(([a, b]) => target.slice(a, b));
    expect(marked("gti", "Go to issues")).toEqual(["G", "t", "i"]);
    expect(marked("goiss", "Go to issues")).toEqual(["Go", "iss"]);
    expect(marked("crtiss", "Create issue")).toEqual(["Cr", "t", "iss"]);
    expect(marked("resume", "Open résumé")).toEqual(["résumé"]);
    expect(marked("#", "Copy #42")).toEqual(["#"]);
  });

  it("accepts everything while nothing is typed", () => {
    expect(fuzzyScore("  ", "Go to issues")).toEqual({ score: 0, ranges: [] });
  });

  it("copes with any text, and with long repetitive text quickly", () => {
    const random = randomizer(5);
    for (let round = 0; round < 3000; round++) {
      const target = randomText(random, 16);
      const result = fuzzyScore(randomText(random, 8), target);
      for (const [start, end] of result?.ranges ?? []) {
        expect(start).toBeLessThan(end);
        expect(end).toBeLessThanOrEqual(target.length);
      }
    }
    const started = performance.now();
    expect(fuzzyScore(`${"a".repeat(60)}b`, "a ".repeat(400))).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });
});
