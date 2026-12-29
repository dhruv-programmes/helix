import { describe, expect, it } from "vitest";
import { blocksOf, compareTexts, hasChanges, type Part } from "./compare.ts";
import { headingsOf, indentsOf } from "./headings.ts";

describe("headings", () => {
  it("finds them in order, with an address for each", () => {
    const text =
      "# One\ntext\n\n## Two **bold** [HEL-1](helix:issue/iss_0000000000000000000000)\n\nThree\n---\n\n## One";
    expect(headingsOf(text)).toEqual([
      { text: "One", depth: 1, slug: "one" },
      { text: "Two bold HEL-1", depth: 2, slug: "two-bold-hel-1" },
      { text: "Three", depth: 2, slug: "three" },
      { text: "One", depth: 2, slug: "one-2" },
    ]);
  });
  it("leaves out what only looks like one, and finds nested ones", () => {
    expect(headingsOf("```\n# comment\n```\n\n> ## Quoted\n\n#hashtag")).toMatchObject([{ text: "Quoted" }]);
    expect(headingsOf("Nothing here")).toEqual([]);
    expect(headingsOf("## Größe & Maß")[0]?.slug).toBe("große-maß");
  });
  it("indents from the highest level in use", () => {
    expect(indentsOf([{ depth: 2 }, { depth: 4 }, { depth: 3 }, { depth: 2 }])).toEqual([0, 2, 1, 0]);
  });
});

const text = "## Refunds\n\nWe pay back the price the customer paid.\n\n- Delivery\n- Gift wrap\n\nAsk Leila.\n";
const blocks = (parts: Part[], kind: "added" | "removed") =>
  parts.flatMap((part) => (part.kind === kind ? [part.block.trim()] : []));
describe("comparing two versions", () => {
  it("splits a text into blocks that join back", () => {
    expect(
      blocksOf(text)
        .map((block) => block.raw)
        .join(""),
    ).toBe(text);
    expect(blocksOf(text)).toHaveLength(5);
  });
  it("finds nothing in the same text, however it is spelled", () => {
    expect(hasChanges(compareTexts(text, text))).toBe(false);
    expect(hasChanges(compareTexts("## A\n* x\n* y", "## A\n\n- x\n- y\n"))).toBe(false);
  });
  it("shows the words that changed", () => {
    const parts = compareTexts(text, text.replace("the price the customer paid", "the full price the buyer paid"));
    const changed = parts.find((part) => part.kind === "changed");
    expect(changed).toMatchObject({ kind: "changed", style: "text" });
    const shown = changed?.kind === "changed" ? changed.words : [];
    const only = (skip: string) =>
      shown
        .filter((word) => word.change !== skip)
        .map((word) => word.text)
        .join("");
    expect(only("added")).toBe("We pay back the price the customer paid.");
    expect(only("removed")).toBe("We pay back the full price the buyer paid.");
  });
  it("shows whole blocks that came and went", () => {
    const parts = compareTexts(
      text,
      text.replace("- Gift wrap\n", "").replace("Ask Leila.", "Entirely new words here"),
    );
    expect(blocks(parts, "removed")).toEqual(["- Gift wrap", "Ask Leila."]);
    expect(blocks(parts, "added")).toEqual(["Entirely new words here"]);
  });
  it("says when only the look changed", () => {
    expect(compareTexts("One two three.", "One **two** three.")).toEqual([
      { kind: "restyled", block: "One **two** three.\n" },
    ]);
  });
  it("never mixes the cells of two tables", () => {
    const table = "| A | B |\n|---|---|\n| 1 | 2 |\n";
    expect(compareTexts(table, table.replace("2", "3")).map((part) => part.kind)).toEqual(["removed", "added"]);
  });
});
