import type { Notification } from "@helix/contracts";
import { useEffect, useRef } from "react";
import { updateNotifications } from "@/actions/other.ts";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";

/** Long enough to pass over a run on the way to the next one. The inbox marks what is open there a little earlier. */
const READ_AFTER = 1000;

/** What asks this person to review a run and is not put away. A reminder set for later still has to come back. */
export const reviewRequests = (all: readonly Notification[], runId: string, now: number): Notification[] =>
  all.filter(
    (item) =>
      item.subjectType === "execution" &&
      item.subjectId === runId &&
      (item.kind === "execution_ready" || item.kind === "review_requested") &&
      item.archivedAt === null &&
      !(item.snoozedUntil && Date.parse(item.snoozedUntil) > now),
  );

/** Whoever has the run in front of them needs no notice about it any more, wherever they opened it from. */
export function useReadReviewRequests(runId: string): void {
  // Each is handled once, so one that is marked as unread again while the run is open stays unread.
  const handled = useRef(new Set<string>());
  const ids = useDerived(
    ["notifications"],
    () =>
      reviewRequests(store.all("notifications"), runId, Date.now())
        .map((item) => item.id)
        .join(),
    [runId],
  );
  useEffect(() => {
    if (!ids) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(read, READ_AFTER);
    };
    const read = () => {
      const fresh = ids.split(",").filter((id) => !handled.current.has(id));
      for (const id of fresh) handled.current.add(id);
      const unread = fresh.filter((id) => store.get("notifications", id)?.readAt === null);
      if (unread.length > 0) updateNotifications(unread, { read: true });
    };
    wait();
    document.addEventListener("visibilitychange", wait);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wait);
    };
  }, [ids]);
}
