import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

it.each(["America/Los_Angeles", "Asia/Kolkata", "Pacific/Auckland"])("names the same day in %s", async (zone) => {
  vi.stubEnv("TZ", zone);
  vi.resetModules();
  const { calendarDay } = await import("./format.ts");
  expect(calendarDay("2026-12-26T00:00:00.000Z")).toMatch(/\b26\b/);
});
