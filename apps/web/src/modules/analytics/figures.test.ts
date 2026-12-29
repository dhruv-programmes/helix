import type { Analytics } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import type { Metric } from "@/components/charts/change.ts";
import { figureOf, hasCourse, listLink, periodOf, toRange } from "./figures.ts";

const metric = (
  id: Metric["id"],
  value: number | null,
  previous: number | null,
  sample = 20,
  previousSample = 20,
): Metric => ({
  id,
  value,
  previous,
  sample,
  previousSample,
  series: [1, 2, 3, 4],
});
const answer = (...metrics: Metric[]) =>
  ({
    range: { from: "2026-11-26T00:00:00.000Z", to: "2026-12-25T12:00:00.000Z", bucket: "day" },
    labels: Array.from({ length: 30 }, (_, i) => `${i}`),
    metrics,
  }) as unknown as Analytics;

describe("figures", () => {
  it("falls back to 30 days for a range it does not know", () => {
    expect(toRange("90d")).toBe("90d");
    expect(toRange("bogus")).toBe("30d");
    expect(toRange(null)).toBe("30d");
  });
  it("keeps the project of the page in the list behind a figure", () => {
    const { href } = figureOf(answer(metric("resolved", 12, 10)), "resolved", "Resolved", "PAY");
    const query = new URLSearchParams(href.split("?")[1]).get("q");
    expect(query).toMatch(/^project:PAY status:resolved resolved:>=2026-11-2/);
    expect(listLink("/issues", [null, undefined])).toBe("/issues");
  });
  it("compares a rate only when both periods had enough runs", () => {
    const rate = (sample: number, previousSample: number) =>
      figureOf(
        answer(metric("execution_success_rate", 0.4, 0.5, sample, previousSample)),
        "execution_success_rate",
        "Runs that succeeded",
        null,
      );
    expect(rate(5, 4).change.delta).toBeNull();
    expect(rate(3, 9).change.delta).toBeNull();
    expect(rate(5, 9).change).toEqual({ delta: -10, text: "10 points" });
    expect(rate(5, 9).note).toMatch(/Before: 50% of 9$/);
  });
  it("compares a median only when both periods had enough resolutions, and says how many", () => {
    const median = (previousSample: number) =>
      figureOf(
        answer(metric("median_resolution_hours", 48, 24, 8, previousSample)),
        "median_resolution_hours",
        "Median",
        null,
      );
    const few = median(4);
    expect(few.change.delta).toBeNull();
    expect(few.note).toContain("Of 8 issues");
    expect(few.note).toMatch(/of 4$/);
    expect(median(6).change.delta).toBe(100);
  });
  it("shows a dash, not a zero, when nothing was measured", () => {
    const none = figureOf(
      answer(metric("execution_success_rate", null, null, 0)),
      "execution_success_rate",
      "Runs",
      null,
    );
    expect([none.value, none.note, none.change.delta]).toEqual(["–", "No run was judged", null]);
  });
  it("draws no line through mostly missing values", () => {
    const sparse = { ...metric("verification_failure_rate", 0.1, 0), series: [null, null, 0.2, null] };
    expect(figureOf(answer(sparse), sparse.id, "Checks", null).spark).toEqual([]);
    expect(hasCourse([1, null, 2, 3, 4])).toBe(false);
    expect(hasCourse([1, 0, 2, 3, 4])).toBe(true);
  });
  it("names the period", () => {
    const data = answer();
    expect(periodOf(data)).toBe("the last 30 days");
    expect(periodOf({ ...data, range: { ...data.range, bucket: "week" } })).toBe("the last year");
  });
});
