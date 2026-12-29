import { useSyncExternalStore } from "react";

/** One shared timer for every relative time on screen, so a long list does not start hundreds of them. */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

/** Nobody reads a tab in the background, so it stands still there and is right again the moment it is shown. */
function tick(): void {
  if (document.hidden) return;
  now = Date.now();
  for (const each of [...listeners]) each();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!timer) {
    // It stood still while nothing on screen showed a time. React compares again after subscribing.
    now = Date.now();
    timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      timer = null;
    }
  };
}
export function useNow(): number {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => now,
  );
}
