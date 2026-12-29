import { describe, expect, it } from "vitest";
import { diff, words } from "./diff.ts";
import { meaning, merge } from "./merge.ts";

const apply = (a: string[], b: string[]) =>
  diff(a, b).flatMap((run) => (run.same ? a.slice(...run.a) : b.slice(...run.b)));

describe("diff", () => {
  it("leads from one sequence to the other", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 300; round++) {
      const a = Array.from({ length: random(14) }, () => "abcd"[random(4)] as string);
      const b = Array.from({ length: random(14) }, () => "abcd"[random(4)] as string);
      const runs = diff(a, b);
      expect(apply(a, b)).toEqual(b);
      for (const run of runs) if (run.same) expect(a.slice(...run.a)).toEqual(b.slice(...run.b));
      expect(runs.reduce((sum, run) => sum + run.a[1] - run.a[0], 0)).toBe(a.length);
      expect(runs.every((run, i) => run.same !== runs[i + 1]?.same)).toBe(true);
    }
  });
  it("finds the small change", () => {
    expect(diff(["a", "b", "c", "d"], ["a", "c", "x", "d"]).filter((run) => !run.same)).toHaveLength(2);
  });
  it("gives up on texts that have nothing in common, without taking forever", () => {
    const many = (prefix: string) => Array.from({ length: 6000 }, (_, i) => `${prefix}${i}`);
    expect(diff(many("a"), many("b"))).toEqual([{ same: false, a: [0, 6000], b: [0, 6000] }]);
  });
  it("splits text into words that join back", () => {
    const text = "Naïve  “quotes”, 12.5% off\n- item";
    expect(words(text).join("")).toBe(text);
  });
});

const base = "# Refunds\n\nWe pay back the price.\n\n- Delivery\n- Gift wrap\n\nAsk Leila.";

describe("merge", () => {
  it("combines changes in different places", () => {
    const result = merge(
      base,
      base.replace("Ask Leila.", "Ask Leila or Hana."),
      base.replace("# Refunds", "# Refunds and returns"),
    );
    expect(result.overlaps).toEqual([]);
    expect(result.text()).toBe(
      base.replace("Ask Leila.", "Ask Leila or Hana.").replace("# Refunds", "# Refunds and returns"),
    );
  });
  it("combines changes to neighbouring lines", () => {
    const result = merge(
      base,
      base.replace("- Delivery", "- Free delivery"),
      base.replace("- Gift wrap", "- No gift wrap"),
    );
    expect(result.overlaps).toEqual([]);
    expect(result.text()).toContain("- Free delivery\n- No gift wrap");
  });
  it("combines changes to different words of one paragraph", () => {
    const line = "The customer gets the price back within five days.";
    const result = merge(line, line.replace("customer", "buyer"), line.replace("five", "three"));
    expect(result.overlaps).toEqual([]);
    expect(result.text()).toBe("The buyer gets the price back within three days.");
  });
  it("keeps what both added in the same place", () => {
    const result = merge("- a", "- a\n- mine", "- a\n- theirs");
    expect(result.overlaps).toEqual([]);
    expect(result.text()).toBe("- a\n- theirs\n- mine");
    // Paragraphs stay paragraphs.
    expect(merge("Start.", "Start.\n\nMine.", "Start.\n\nTheirs.").text()).toBe("Start.\n\nTheirs.\n\nMine.");
  });
  it("asks when both rewrote the same words, and loses neither", () => {
    const result = merge(base, base.replace("the price", "the full price"), base.replace("the price", "half of it"));
    expect(result.overlaps).toEqual([{ mine: "We pay back the full price.", theirs: "We pay back half of it." }]);
    expect(result.text()).toContain("We pay back the full price.\n\nWe pay back half of it.\n");
    expect(result.text(["mine"])).not.toContain("half");
    expect(result.text(["theirs"])).not.toContain("full");
  });
  it("asks when one removed what the other changed", () => {
    const result = merge(base, base.replace("We pay back the price.\n\n", ""), base.replace("the price", "everything"));
    expect(result.overlaps).toEqual([{ mine: "", theirs: "We pay back everything." }]);
    expect(result.text()).toContain("everything");
  });
  it("does not take the editor's spelling for a change", () => {
    const stored = "## Who\n| Area | Person |\n|---|---|\n| Shop | Priya |\n* one\n* two";
    const respelled = "## Who\n\n| Area | Person |\n| ---- | ------ |\n| Shop | Priya and Kofi |\n\n- one\n- two";
    const result = merge(stored, respelled, stored.replace("* two", "* two\n* three"));
    expect(result.overlaps).toEqual([]);
    expect(result.text()).toContain("| Shop | Priya and Kofi |");
    expect(result.text()).toContain("three");
  });
  it("keeps every word of both, whatever they did", () => {
    const pool = ["alpha", "beta", "gamma", "delta", "- item", "# head", ""];
    let seed = 99;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    for (let round = 0; round < 200; round++) {
      const start = Array.from({ length: 6 }, () => pool[random(pool.length)] as string);
      const edit = (word: string) => {
        const lines = [...start];
        lines.splice(random(lines.length + 1), random(2), word);
        return lines.join("\n");
      };
      const text = merge(start.join("\n"), edit("only-mine"), edit("only-theirs")).text();
      expect(text).toContain("only-mine");
      expect(text).toContain("only-theirs");
    }
  });
  it("reads a line without its spelling", () => {
    expect(meaning("* one")).toBe(meaning("-  one"));
    expect(meaning("|a|b|")).toBe(meaning("| a  | b |"));
    expect(meaning("one")).not.toBe(meaning("two"));
  });
});
