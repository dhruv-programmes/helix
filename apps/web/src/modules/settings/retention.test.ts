import { DEFAULT_WORKSPACE_SETTINGS } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { parseDays, reviewRetention } from "./retention.ts";

const saved = DEFAULT_WORKSPACE_SETTINGS.retention;
const now = Date.parse("2026-12-25T12:00:00Z");

describe("how long data is kept", () => {
  it("accepts whole days within the limits of the server", () => {
    expect(parseDays(" 45 ", 1)).toBe(45);
    expect(parseDays("0", 1)).toBe("Keep at least 1 day");
    expect(parseDays("29", 30)).toBe("Keep at least 30 days");
    expect(parseDays("3650", 1)).toBe(3650);
    expect(typeof parseDays("3651", 1)).toBe("string");
    for (const text of ["", "1.5", "-3", "1e3", "ten"]) expect(typeof parseDays(text, 1)).toBe("string");
  });
  it("warns about deletion only when a number goes down", () => {
    const review = reviewRetention(saved, { recordingsDays: "7", diagnosticsDays: "120" }, now);
    expect(review.changes).toEqual({ recordingsDays: 7, diagnosticsDays: 120 });
    expect(review.deletes.map((item) => [item.key, item.before.toISOString()])).toEqual([
      ["recordingsDays", "2026-12-18T12:00:00.000Z"],
    ]);
  });
  it("counts a field typed back to its saved value as unchanged", () => {
    expect(reviewRetention(saved, { recordingsDays: "30", auditDays: " 365 " }, now)).toEqual({
      changes: {},
      errors: {},
      deletes: [],
      isDirty: false,
    });
  });
  it("keeps a wrong number as an unsaved change with its reason", () => {
    const review = reviewRetention(saved, { auditDays: "3" }, now);
    expect(review.isDirty).toBe(true);
    expect(review.changes).toEqual({});
    expect(review.errors.auditDays).toContain("30");
  });
});
