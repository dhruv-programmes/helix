import { describe, expect, it } from "vitest";
import { ACTIVITY_VERBS, type ActorName, readActivityQuery } from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

const names: ActorName[] = [
  { key: "maya", name: "Maya Chen", by: "word" },
  { key: "priya", name: "Priya Raman", by: "word" },
  { key: "claude", name: "Claude Code", by: "start" },
  { key: "rule", name: "Close old issues", by: "whole" },
];
const read = (text: string) => readActivityQuery(text, names);
/** "issue.updated changes.priority.to=high" */
const kindsOf = (text: string) =>
  read(text)?.kinds?.map(
    ({ verb, path, value }) => `${verb}${path ? ` ${path.join(".")}` : ""}${value ? `=${value}` : ""}`,
  );

describe("questions about what happened", () => {
  it.each([
    ["maya approved", ["maya"], ["execution.reviewed decision=approved", "pull_request.reviewed decision=approved"]],
    ["Who approved?", [], ["execution.reviewed decision=approved", "pull_request.reviewed decision=approved"]],
    [
      "priya changed status",
      ["priya"],
      [
        "issue.status_changed",
        "issue.updated changes.status",
        "feedback.updated changes.status",
        "project.updated changes.status",
      ],
    ],
    ["priya moved issues to in progress", ["priya"], ["issue.status_changed to=in_progress"]],
    ["resolved by priya raman", ["priya"], ["issue.status_changed to=resolved", "comment.resolved"]],
    ["issues closed by maya", ["maya"], ["issue.status_changed to=closed"]],
    ["pull requests merged by maya", ["maya"], ["pull_request.merged"]],
    ["runs maya rejected", ["maya"], ["execution.reviewed decision=rejected"]],
    ["claude failed", ["claude"], undefined],
    ["chen commented", ["maya"], ["comment.added"]],
  ])("reads %s", (text, actors, kinds) => {
    expect(read(text)).toMatchObject({ actors, about: "" });
    if (kinds) expect(kindsOf(text)).toEqual(kinds);
  });

  it("knows what a field was changed to", () => {
    expect(kindsOf("maya changed the priority to high")).toContain("issue.updated changes.priority.to=high");
    expect(kindsOf("maya changed the priority from low to high")).toContain("issue.updated changes.priority.to=high");
    expect(kindsOf("maya changed the priority")).toContain("issue.updated changes.priority");
  });
  it("tells who was assigned from who assigned", () => {
    expect(read("assigned to maya")).toMatchObject({ actors: [], about: "" });
    expect(kindsOf("priya assigned maya")).toContain("issue.updated changes.assigneeId.to=maya");
    expect(read("priya assigned maya")?.actors).toEqual(["priya"]);
    expect(read("assigned by maya")?.actors).toEqual(["maya"]);
  });
  it("leaves the words that name what it was done to", () => {
    expect(read("maya approved checkout timeout")).toMatchObject({ actors: ["maya"], about: "checkout timeout" });
    expect(read("who closed HEL-42")).toMatchObject({ actors: [], about: "hel-42" });
    expect(read("maya HEL-42")).toMatchObject({ actors: ["maya"], kinds: null, about: "hel-42" });
  });
  it("answers with everything somebody did when only they are named", () => {
    expect(read("maya")).toEqual({ actors: ["maya"], kinds: null, about: "" });
  });
  it("reads the last word while it is being typed, once the rest is about what happened", () => {
    expect(kindsOf("maya appr")).toEqual(kindsOf("maya approved"));
    expect(kindsOf("priya changed st")).toEqual(kindsOf("priya changed status"));
    expect(read("approved by pri")?.actors).toEqual(["priya"]);
    expect(read("appr")).toBeNull();
  });
  it.each([
    "",
    "checkout",
    "checkout crash",
    // Other words of these names are too common to mean them.
    "code review",
    "old issues",
    // A name in a search for something else.
    "maya checkout",
    "is:open maya approved",
    "constructor toString __proto__",
    `maya approved ${"very ".repeat(20)}`,
  ])("leaves %j to the search for words", (text) => {
    expect(read(text)).toBeNull();
  });
  it("copes with any text", () => {
    const random = randomizer(6);
    for (let round = 0; round < 3000; round++)
      expect(() => read(`${randomText(random, 6)} approved ${randomText(random, 6)}`)).not.toThrow();
  });
  it("lists each verb once", () => {
    expect(new Set(ACTIVITY_VERBS).size).toBe(ACTIVITY_VERBS.length);
  });
});
