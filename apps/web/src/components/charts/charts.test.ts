import { describe, expect, it } from "vitest";
import { bucketsOf, fold, foldSum, groupSize, periodFilter, spanName } from "./time.ts";

describe("buckets", () => {
  it("names a day and a week", () => {
    expect(bucketsOf(["2026-12-03"], "day")).toEqual([
      { from: "2026-12-03", to: "2026-12-04", label: "3 Dec", name: "3 December 2026" },
    ]);
    expect(bucketsOf(["2026-12-28"], "week")[0]).toMatchObject({
      to: "2027-01-04",
      name: "28 December 2026 to 3 January 2027",
    });
  });
  it("joins neighbours", () => {
    const [first] = bucketsOf(["2026-11-29", "2026-11-30", "2026-12-01"], "day", 3);
    expect(first).toMatchObject({ from: "2026-11-29", to: "2026-12-02", name: "29 November to 1 December 2026" });
  });
  it("names a span inside one month once", () => {
    expect(spanName(Date.parse("2026-12-03"), Date.parse("2026-12-09"))).toBe("3 to 9 December 2026");
  });
  it("sums what it joins", () => {
    expect(fold([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(foldSum([1, 2, 3, 4, 5, 6], 3)).toEqual([6, 15]);
  });
  it("joins only as many as the width asks for, in equal parts", () => {
    expect(groupSize(30, 900)).toBe(1);
    expect(groupSize(90, 300)).toBe(3);
    expect(groupSize(90, 180)).toBe(5);
    expect(groupSize(7, 20)).toBe(7);
    expect(groupSize(30, 0)).toBe(1);
  });
});

describe("the filter behind a column", () => {
  it("uses plain dates where the reader's days are the server's days", () => {
    expect(periodFilter("created", "2026-12-03", "2026-12-04", 0)).toBe("created:2026-12-03");
    expect(periodFilter("created", "2026-12-03", "2026-12-10", 0)).toBe("created:>=2026-12-03 created:<2026-12-10");
    expect(periodFilter("merged", "2026-12-03T00:00:00.000Z", undefined, 0)).toBe("merged:>=2026-12-03");
  });
  it("is exact everywhere else", () => {
    expect(periodFilter("created", "2026-12-03", "2026-12-04", -330)).toBe(
      "created:>=2026-12-03T00:00Z created:<2026-12-04T00:00Z",
    );
  });
});
