import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNow } from "./clock.ts";

const START = Date.parse("2026-01-01T10:00:00Z");
const HOUR = 60 * 60_000;
let hidden = false;
const show = (isShown: boolean) => {
  hidden = !isShown;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("is right at once when the tab is shown again", () => {
  const { result } = renderHook(() => useNow());
  show(false);
  act(() => void vi.advanceTimersByTime(3 * HOUR));
  expect(result.current).toBe(START);
  show(true);
  expect(result.current).toBe(START + 3 * HOUR);
});

it("is right when the first time appears on screen after a while", () => {
  vi.setSystemTime(START + HOUR);
  expect(renderHook(() => useNow()).result.current).toBe(START + HOUR);
});
