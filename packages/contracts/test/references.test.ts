import { describe, expect, it } from "vitest";
import { createId, excerpt, formatReference, inert, parseReferences, plainText } from "../src/index.ts";

describe("references", () => {
  const id = createId("issue");
  it("finds explicit links and bare identifiers once", () => {
    const text = `See ${formatReference({ type: "issue", id }, "HEL-42")} and HEL-7, HEL-7. Not foo/HEL-9 or HEL-0.`;
    expect(parseReferences(text)).toEqual({ refs: [{ type: "issue", id }], identifiers: ["HEL-7"] });
  });
  it("ignores code", () => {
    expect(parseReferences("`HEL-1`\n```\nHEL-2\n```\nHEL-3").identifiers).toEqual(["HEL-3"]);
  });
  it("cannot be broken by a hostile label", () => {
    const text = formatReference({ type: "issue", id }, "a](javascript:alert(1)) [b");
    expect(parseReferences(text).refs).toEqual([{ type: "issue", id }]);
  });
});

describe("text for GitHub", () => {
  it("mentions and closes nothing there, and reads the same", () => {
    const text = "Fixes #12, acme/shop#3, gh-4 and https://github.com/acme/shop/issues/5. Thanks @octo. C# at 5 @ 3";
    const safe = inert(text);
    expect(safe).not.toMatch(/#\d|gh-\d|issues\/\d|@octo/i);
    expect(safe.replaceAll("\u200b", "")).toBe(text);
    expect(inert("C# at 5 @ 3")).toBe("C# at 5 @ 3");
  });
});

describe("plain text", () => {
  it("drops markup and keeps words", () => {
    expect(plainText("# Title\n\n- [ ] **Fix** the `cart`\n> quoted [link](https://x.y)")).toBe(
      "Title\nFix the cart\nquoted link",
    );
  });
  it("drops horizontal rules, and stays quick on text made to be slow", () => {
    expect(plainText("above\n\n - - -\n\n\nbelow\n___")).toBe("above\nbelow");
    const began = performance.now();
    for (const unit of ["\n", " \n", "\r\n", "*a ", "- ", "_ ", "[a](", "> "]) plainText(`a${unit.repeat(30_000)}b`);
    expect(performance.now() - began).toBeLessThan(1_500);
  });
  it("reads only the beginning of a long text for an excerpt, and shows that it goes on", () => {
    expect(excerpt(`Short${"\n".repeat(60_000)}and far away`)).toBe("Short…");
    expect(excerpt("word ".repeat(20_000), 20)).toBe("word word word…");
    expect(excerpt(`${"\n".repeat(60_000)}Late`)).toBe("Late");
  });
  it("cuts on a word boundary", () => {
    expect(excerpt("one two three four", 12)).toBe("one two…");
  });
});
