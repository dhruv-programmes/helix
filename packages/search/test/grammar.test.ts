import { describe, expect, it } from "vitest";
import {
  type FilterOp,
  parseQuery,
  type QueryFilter,
  removeFilter,
  setFilter,
  stringifyQuery,
  toggleFilterValue,
} from "../src/index.ts";
import { randomizer, randomText } from "./corpus.ts";

const filter = (field: string, values: string[], extra: Partial<QueryFilter> = {}): QueryFilter => ({
  field,
  values,
  negated: false,
  op: "eq",
  ...extra,
});

describe("parseQuery", () => {
  it.each<[string, string, QueryFilter[]]>([
    ["is:open checkout crash", "checkout crash", [filter("is", ["open"])]],
    ["priority:urgent,high", "", [filter("priority", ["urgent", "high"])]],
    [
      'status:"in progress" -label:wontfix',
      "",
      [filter("status", ["in progress"]), filter("label", ["wontfix"], { negated: true })],
    ],
    [
      "severity:>=major created:<2026-01-01",
      "",
      [filter("severity", ["major"], { op: "gte" }), filter("created", ["2026-01-01"], { op: "lt" })],
    ],
    ["STATUS:Open tag:ui", "", [filter("status", ["Open"]), filter("label", ["ui"])]],
    ['label:"a, b",c', "", [filter("label", ["a, b", "c"])]],
    ['label:"say \\"hi\\" \\\\ bye"', "", [filter("label", ['say "hi" \\ bye'])]],
    // Unknown fields, addresses and quoted filters are text.
    ["TypeError: x at http://localhost:3000/a", "TypeError: x at http://localhost:3000/a", []],
    ['"is:open" "two words"', "is:open two words", []],
    // Not finished yet.
    ["status:", "", []],
    ["priority:>", "", []],
    ["priority:urgent,", "", [filter("priority", ["urgent"])]],
    ['status:"in pro', "", [filter("status", ["in pro"])]],
    ['"', "", []],
    ["-", "-", []],
    ["  ", "", []],
  ])("reads %s", (input, text, filters) => {
    expect(parseQuery(input)).toMatchObject({ text, filters });
  });

  it("colours every part", () => {
    const input = '-label:"a b",c x is:>1';
    const parts = parseQuery(input).tokens.map(({ kind, start, end }) => `${kind} ${input.slice(start, end)}`);
    expect(parts).toEqual([
      "operator -",
      "field label",
      "operator :",
      'value "a b"',
      "operator ,",
      "value c",
      "text x",
      "field is",
      "operator :",
      "operator >",
      "value 1",
    ]);
  });

  it("never throws, covers the input with tokens and survives a round trip", () => {
    const random = randomizer(1);
    for (let round = 0; round < 20_000; round++) {
      const input = randomText(random, 14);
      const query = parseQuery(input);
      let last = 0;
      for (const { start, end } of query.tokens) {
        expect(input.slice(last, start).trim(), input).toBe("");
        expect(end).toBeGreaterThan(start);
        last = end;
      }
      expect(input.slice(last).trim(), input).toBe("");
      const { text, filters } = parseQuery(stringifyQuery(query));
      expect({ text, filters }, JSON.stringify(input)).toEqual({ text: query.text, filters: query.filters });
    }
  });

  it("writes any filters so that they read back the same", () => {
    const random = randomizer(2);
    const ops: FilterOp[] = ["eq", "gt", "gte", "lt", "lte"];
    for (let round = 0; round < 5000; round++) {
      const values = Array.from({ length: 1 + Math.floor(random() * 3) }, () => `${randomText(random, 5)}x`);
      const filters = [
        filter("label", values, { negated: random() < 0.5, op: ops[Math.floor(random() * 5)]! }),
        filter("status", ["<", ">=", '"', "\\", ","]),
      ];
      const text = randomText(random, 10).trim().replace(/\s+/g, " ");
      expect(parseQuery(stringifyQuery({ text, filters }))).toMatchObject({ text, filters });
    }
  });

  it("leaves out filters that say nothing", () => {
    expect(stringifyQuery({ text: "  a  b ", filters: [filter("status", []), filter("label", [" "])] })).toBe("a b");
  });
});

describe("editing", () => {
  it("sets a filter in place and leaves the rest as it was typed", () => {
    expect(setFilter("", "status", "todo")).toBe("status:todo");
    expect(setFilter('crash "is:open" Status:todo  safari', "status", ["in progress", "todo"])).toBe(
      'crash "is:open" status:"in progress",todo safari',
    );
    expect(setFilter("tag:a x tag:b", "label", "c")).toBe("label:c x");
    expect(setFilter("status:", "status", "todo")).toBe("status:todo");
    expect(setFilter("is:open label:a", "label", [])).toBe("is:open");
    expect(setFilter("label:a", "label", "b", { negated: true })).toBe("label:a -label:b");
    expect(setFilter("created:7d", "created", "30d", { op: "gt" })).toBe("created:>30d");
  });
  it("closes a quote before adding something after it", () => {
    expect(setFilter('label:"needs de', "status", "todo")).toBe('label:"needs de" status:todo');
    expect(setFilter('"sign i', "status", "todo")).toBe('"sign i" status:todo');
    expect(parseQuery(setFilter('label:"a\\', "status", "todo")).filters).toHaveLength(2);
  });
  it("removes a field or one value", () => {
    expect(removeFilter("a status:todo,backlog -status:closed b", "status")).toBe("a b");
    expect(removeFilter("status:todo,In_Progress b", "status", "in progress")).toBe("status:todo b");
    expect(removeFilter("status:todo b", "status", "to-do")).toBe("b");
    expect(removeFilter("status:todo b", "status", "closed")).toBe("status:todo b");
  });
  it("toggles alternatives inside one filter, and yes-or-no questions as separate ones", () => {
    expect(toggleFilterValue("crash", "priority", "high")).toBe("crash priority:high");
    expect(toggleFilterValue("priority:high crash", "priority", "urgent")).toBe("priority:high,urgent crash");
    expect(toggleFilterValue("priority:high,urgent crash", "priority", "High")).toBe("priority:urgent crash");
    expect(toggleFilterValue("priority:high crash", "priority", "high")).toBe("crash");
    expect(toggleFilterValue("is:open", "is", "mine")).toBe("is:open is:mine");
    expect(toggleFilterValue("is:open is:mine", "is", "open")).toBe("is:mine");
    expect(toggleFilterValue("label:a", "label", "a", true)).toBe("label:a -label:a");
    expect(toggleFilterValue("priority:", "priority", "high")).toBe("priority:high");
  });
});
