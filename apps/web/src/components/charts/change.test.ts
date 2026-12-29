import { describe, expect, it } from "vitest";
import { changeOf, durationChange, rateChange } from "./change.ts";

describe("change against the period before", () => {
  it("compares small counts as numbers and larger ones in percent", () => {
    expect(changeOf(2, 1)).toEqual({ delta: 1, text: "1 more" });
    expect(changeOf(3, 9)).toEqual({ delta: -6, text: "6 fewer" });
    expect(changeOf(15, 10)).toEqual({ delta: 50 });
    expect(changeOf(120, 12)).toEqual({ delta: 900, text: "10 times" });
  });
  it("says nothing when one side is unknown, and nothing changed when it rounds to zero", () => {
    expect(changeOf(5, null).delta).toBeNull();
    expect(changeOf(undefined, 5).delta).toBeNull();
    expect(changeOf(1001, 1000)).toEqual({ delta: 0 });
  });
  it("counts rates in points and durations in percent", () => {
    expect(rateChange(0.6, 0.4)).toEqual({ delta: 20, text: "20 points" });
    expect(rateChange(0.41, 0.4)).toEqual({ delta: 1, text: "1 point" });
    expect(rateChange(0.401, 0.4)).toEqual({ delta: 0 });
    expect(durationChange(12, 24)).toEqual({ delta: -50 });
    expect(durationChange(12, 0).delta).toBeNull();
  });
});
