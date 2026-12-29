import { describe, expect, it } from "vitest";
import { type FilterType, parseQuery, type SuggestContext, suggestFilters } from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

const context: SuggestContext = {
  options: (kind) =>
    kind === "user"
      ? [
          { value: "Maya Chen", label: "Maya Chen" },
          { value: "Sam", label: "Sam" },
        ]
      : kind === "label"
        ? [{ value: "needs design", label: "needs design" }]
        : [],
};
/** "|" marks the cursor. Returns what the input would become for each suggestion. */
const suggest = (typed: string, type: FilterType = "issue") => {
  const cursor = typed.indexOf("|");
  const input = typed.replace("|", "");
  return suggestFilters(input, cursor, type, context).map(
    ({ insert, start, end }) => `${input.slice(0, start)}${insert}|${input.slice(end)}`,
  );
};

describe("suggestFilters", () => {
  it("offers every field on an empty line", () => {
    expect(suggest("|").slice(0, 3)).toEqual(["is:|", "status:|", "priority:|"]);
    expect(suggest("is:open | crash")).toContain("is:open priority:| crash");
    expect(suggest("|", "customer")[0]).toBe("plan:|");
  });
  it("completes fields by name, label and alias", () => {
    expect(suggest("sta|")).toContain("status:|");
    expect(suggest("tag|")).toContain("label:|");
    expect(suggest("-lab|")).toContain("-label:|");
    expect(suggest("sta|tus:todo x")).toContain("status:|todo x");
  });
  it("completes values without knowing the field", () => {
    expect(suggest("urg|")[0]).toBe("priority:urgent |");
    expect(suggest("crash mine|")).toContain("crash is:mine |");
    expect(suggest("maya|")).toEqual(['assignee:"Maya Chen" |']);
  });
  it("completes values, best match first", () => {
    expect(suggest("status:|")).toHaveLength(7);
    expect(suggest("status:rev|")[0]).toBe("status:in_review |");
    expect(suggest("status:in|").sort()).toEqual(["status:in_progress |", "status:in_review |"]);
    expect(suggest("priority:urgent,|")).not.toContain("priority:urgent,urgent |");
    expect(suggest("priority:ur|,high x")).toEqual(["priority:urgent|,high x"]);
    expect(suggest('label:"needs d|')).toEqual(['label:"needs design" |']);
    expect(suggest("assignee:|").slice(0, 2)).toEqual(["assignee:me |", 'assignee:"Maya Chen" |']);
    expect(suggest("assignee:|").at(-1)).toBe("assignee:none |");
    expect(suggest("severity:>=ma|")).toEqual(["severity:>=major |"]);
    expect(suggest("created:>14|")).toContain("created:>14d |");
  });
  it("offers nothing where nothing fits", () => {
    expect(suggest("severity:|", "feedback")).toEqual([]);
    expect(suggest('"quoted|')).toEqual([]);
    expect(suggest("zzzz|")).toEqual([]);
  });
  it("only offers values that are read back as filters, and never throws", () => {
    const random = randomizer(4);
    for (let round = 0; round < 2000; round++) {
      const input = randomText(random, 8);
      const cursor = Math.floor(random() * (input.length + 2)) - 1;
      for (const { insert, start, end } of suggestFilters(input, cursor, "issue", context)) {
        expect(start).toBeLessThanOrEqual(end);
        expect(end).toBeLessThanOrEqual(input.length);
        const rest = start === 0 || /\s/.test(input[start - 1]!) ? insert : `status:${insert}`;
        expect(parseQuery(`${rest}todo`).filters.length, rest).toBeGreaterThan(0);
      }
    }
  });
});
