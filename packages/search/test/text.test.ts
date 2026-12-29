import { describe, expect, it } from "vitest";
import { analyze, fold, normalize, originalRange } from "../src/text.ts";
import { randomizer, randomText } from "./corpus.ts";

describe("normalize", () => {
  it.each([
    ["Crème Brûlée", "creme brulee"],
    ["Cre\u0300me", "creme"],
    ["STRASSE Straße", "strasse strasse"],
    ["Ｆｕｌｌ　Ｗｉｄｔｈ", "full width"],
    ["Łódź Ærø İstanbul", "lodz aero istanbul"],
    ["ｶﾞｲﾄﾞ", "ガイド"],
    ["ガイド", "ガイド"],
    ["\u1112\u1161\u11ab", "한"],
    ["ΟΔΟΣ οδος", "οδοσ οδοσ"],
    ["Loading… HELIX™ ②", "loading… helix™ 2"],
  ])("folds %s", (input, expected) => {
    expect(normalize(input)).toBe(expected);
  });

  it("is stable and keeps positions for any text", () => {
    const random = randomizer(7);
    for (let round = 0; round < 3000; round++) {
      const input = randomText(random, 24);
      const { text, offsets } = fold(input);
      expect(normalize(text), JSON.stringify(input)).toBe(text);
      if (offsets === null) expect(text.length).toBe(input.length);
      else {
        expect(offsets).toHaveLength(text.length + 1);
        expect(offsets.at(-1)).toBe(input.length);
        for (let index = 1; index < offsets.length; index++) {
          expect(offsets[index]).toBeGreaterThanOrEqual(offsets[index - 1]!);
        }
      }
    }
  });
});

describe("analyze", () => {
  const words = (input: string) => {
    const { squash, starts } = analyze(input);
    return starts.map((start, index) => squash.slice(start, starts[index + 1]));
  };

  it("makes every way of writing a compound equal", () => {
    for (const input of ["sign in", "sign-in", "signIn", "sign_in", "Sign/In", "sign.in", "signin", "SIGN IN"]) {
      expect(analyze(input).squash).toBe("signin");
    }
  });
  it.each([
    ["HTMLParser", ["html", "parser"]],
    ["useOAuth2Client", ["use", "oauth2", "client"]],
    ["dead URLs and PRs", ["dead", "urls", "and", "prs"]],
    ["H2O-42", ["h2o", "42"]],
    ["Ærø", ["aero"]],
    ["検索 fix🔥", ["検", "索", "fix", "🔥"]],
    [" -- ", []],
  ])("splits %s", (input, expected) => {
    expect(words(input)).toEqual(expected);
  });

  it("maps ranges back to whole characters of the original", () => {
    const input = "e\u0301t\u00e9 🔥 Straße";
    const text = analyze(input);
    const range = (word: string) => {
      const start = text.squash.indexOf(word);
      return input.slice(...originalRange(text, start, start + word.length));
    };
    expect(range("ete")).toBe("e\u0301t\u00e9");
    expect(range("🔥")).toBe("🔥");
    expect(range("strasse")).toBe("Straße");
    // Half of a folded "ß" still covers the letter.
    expect(range("stras")).toBe("Straß");
  });
});
