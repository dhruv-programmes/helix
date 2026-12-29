import type { Notification } from "@helix/contracts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { store } from "../src/data/store.ts";
import { useReadReviewRequests } from "../src/modules/inbox/read-on-open.ts";

const { updateNotifications } = vi.hoisted(() => ({ updateNotifications: vi.fn() }));
vi.mock("../src/actions/other.ts", () => ({ updateNotifications }));

const notice = (id: string, more: Partial<Notification> = {}) =>
  ({
    id,
    kind: "execution_ready",
    subjectType: "execution",
    subjectId: "exe_1",
    readAt: null,
    archivedAt: null,
    snoozedUntil: null,
    ...more,
  }) as Notification;
function Run() {
  useReadReviewRequests("exe_1");
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  updateNotifications.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("reads the requests about a run that is open, and nothing else", () => {
  store.load(
    {
      notifications: [
        notice("ready"),
        notice("asked", { kind: "review_requested" }),
        notice("read", { readAt: "2026-01-01T00:00:00.000Z" }),
        notice("later", { snoozedUntil: "2999-01-01T00:00:00.000Z" }),
        notice("other", { subjectId: "exe_2" }),
        notice("failed", { kind: "execution_failed" }),
      ],
    },
    1,
  );
  render(<Run />);
  act(() => void vi.advanceTimersByTime(500));
  expect(updateNotifications, "it may only be passed over").not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(1000));
  expect(updateNotifications.mock.calls).toEqual([[["ready", "asked"], { read: true }]]);
});

it("reads one that arrives while the run is open, but only once", () => {
  store.load({ notifications: [notice("first", { readAt: "2026-01-01T00:00:00.000Z" })] }, 1);
  render(<Run />);
  act(() => void vi.advanceTimersByTime(2000));
  act(() => store.load({ notifications: [notice("first"), notice("second")] }, 2));
  act(() => void vi.advanceTimersByTime(2000));
  // The first was marked as unread by hand, and that stands.
  expect(updateNotifications.mock.calls).toEqual([[["second"], { read: true }]]);
});
