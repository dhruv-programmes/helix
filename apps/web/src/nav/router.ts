import { useCallback, useSyncExternalStore } from "react";

/**
 * A small router over the History API. HELIX is one static page, so changing screens is a state change and must not
 * involve the network or the framework. Each entry remembers scroll positions, so going back returns to the same place.
 */
export interface Location {
  path: string;
  query: URLSearchParams;
  /** Identifies this history entry. */
  key: string;
}

interface EntryState {
  /** Next.js reloads the page on history entries it does not recognise. This marks ours as fine. */
  __NA: true;
  key: string;
  index: number;
}

const listeners = new Set<() => void>();
const scrolls = new Map<string, Map<string, number>>();
let index = 0;
let blocker: (() => boolean) | null = null;

const newKey = () => Math.random().toString(36).slice(2, 10);
/** An address with a broken escape such as "%E0%A4%A" is shown as it is, and leads to "not found". */
const decoded = (path: string): string => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};
const read = (): Location => ({
  path: decoded(window.location.pathname).replace(/(.)\/+$/, "$1") || "/",
  query: new URLSearchParams(window.location.search),
  key: (history.state as EntryState | null)?.key ?? "initial",
});

let current: Location =
  typeof window === "undefined" ? { path: "/", query: new URLSearchParams(), key: "server" } : read();

function emit(): void {
  current = read();
  for (const listener of [...listeners]) listener();
}

// The native methods, not the ones Next.js wraps: its router would re-render for every navigation.
const write = (method: "pushState" | "replaceState", href: string, key: string) =>
  History.prototype[method].call(history, { __NA: true, key, index } satisfies EntryState, "", href);

let started = false;
export function startRouter(): void {
  if (started) return;
  started = true;
  write("replaceState", window.location.href, newKey());
  current = read();
  // Capture, so Next.js never sees these events.
  window.addEventListener(
    "popstate",
    (event) => {
      event.stopImmediatePropagation();
      index = (event.state as EntryState | null)?.index ?? 0;
      emit();
    },
    { capture: true },
  );
}

export interface NavigateOptions {
  replace?: boolean;
}
export function navigate(href: string, options: NavigateOptions = {}): void {
  const target = new URL(href, window.location.href);
  if (target.origin !== window.location.origin) {
    window.open(target.href, "_blank", "noopener,noreferrer");
    return;
  }
  const next = target.pathname + target.search + target.hash;
  if (next === window.location.pathname + window.location.search + window.location.hash) return;
  if (blocker && target.pathname !== window.location.pathname && !blocker()) return;
  if (options.replace) write("replaceState", next, current.key);
  else {
    index++;
    write("pushState", next, newKey());
  }
  emit();
}
/** Goes back inside HELIX, or to a sensible parent when this was the first page opened. */
export function goBack(fallback: string): void {
  if (index > 0) history.back();
  else navigate(fallback, { replace: true });
}
/** Changes query parameters in place. Null removes one. Empty text stays, as it can mean something: no filter at all. */
export function setQuery(changes: Record<string, string | null>, options: NavigateOptions = { replace: true }): void {
  const query = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) query.delete(key);
    else query.set(key, value);
  }
  navigate(`${window.location.pathname}${query.size > 0 ? `?${query}` : ""}`, options);
}
/** Asks before leaving a page, for example with an unsaved form. Return false to stay. */
export function setNavigationGuard(guard: (() => boolean) | null): void {
  blocker = guard;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getLocation = () => current;
export function useLocation(): Location {
  return useSyncExternalStore(subscribe, getLocation, getLocation);
}
export function usePath(): string {
  const get = () => current.path;
  return useSyncExternalStore(subscribe, get, get);
}
export function useQueryParam(name: string): string | null {
  const get = () => current.query.get(name);
  return useSyncExternalStore(subscribe, get, get);
}

/** The part after "#", which names one entry on a page. */
export function useHash(): string {
  // Read when the location changes, which is a new object each time.
  return useSyncExternalStore(subscribe, readHash, () => "");
}
const readHash = () => window.location.hash.slice(1);

/** Attach to a scroll container: its position is kept for this history entry and restored on the way back. */
export function useScrollMemory(id = "main"): (element: HTMLElement | null) => (() => void) | undefined {
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const { key } = current;
      const saved = scrolls.get(key)?.get(id);
      if (saved) element.scrollTop = saved;
      const remember = () => {
        const entry = scrolls.get(key) ?? new Map<string, number>();
        entry.set(id, element.scrollTop);
        scrolls.set(key, entry);
        if (scrolls.size > 100) scrolls.delete(scrolls.keys().next().value as string);
      };
      element.addEventListener("scroll", remember, { passive: true });
      return () => element.removeEventListener("scroll", remember);
    },
    [id],
  );
}
