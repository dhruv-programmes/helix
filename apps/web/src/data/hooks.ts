import type { SyncCollection, SyncEntity } from "@helix/contracts";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { store } from "./store.ts";

/*
 * React Compiler keeps the result of a call in render until its arguments change, and it cannot know that the store
 * behind a function changed. So components read the store through these hooks, never by calling store.get, titleOf or
 * iCan while rendering. Event handlers and command callbacks can call those directly.
 */

/** One row. Re-renders only when that row changes. */
export function useRow<C extends SyncCollection>(
  collection: C,
  id: string | null | undefined,
): SyncEntity<C> | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (id ? store.subscribeRow(collection, id, listener) : () => {}),
    [collection, id],
  );
  const read = () => store.get(collection, id);
  return useSyncExternalStore(subscribe, read, read);
}

/** Every row of a collection. The array changes identity only when the collection changes. */
export function useTable<C extends SyncCollection>(collection: C): readonly SyncEntity<C>[] {
  const subscribe = useCallback((listener: () => void) => store.subscribe(collection, listener), [collection]);
  const read = () => store.all(collection);
  return useSyncExternalStore(subscribe, read, read);
}

/** Rows whose field equals a value, such as the feedback of one issue. */
export function useRelated<C extends SyncCollection, F extends keyof SyncEntity<C> & string>(
  collection: C,
  field: F,
  value: SyncEntity<C>[F] | null | undefined,
): readonly SyncEntity<C>[] {
  return useDerived([collection], () => store.by(collection, field, value), [collection, field, value]);
}

/**
 * A value computed from several collections. It is recomputed when one of them changes, and the component re-renders
 * only if the result changed (shallow comparison), so a counter in the sidebar does not follow every issue edit.
 */
export function useDerived<T>(
  collections: readonly SyncCollection[],
  compute: () => T,
  deps: readonly unknown[] = [],
): T {
  "use no memo";
  const cache = useRef<{ key: string; deps: readonly unknown[]; value: T } | null>(null);
  const names = collections.join();
  const subscribe = useCallback(
    (listener: () => void) => {
      // Splitting an empty text gives one empty name. A commit or a file is in no collection.
      const watched = names ? (names.split(",") as SyncCollection[]) : [];
      const stops = watched.map((collection) => store.subscribe(collection, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [names],
  );
  const read = () => {
    const key = collections.map((collection) => store.version(collection)).join();
    const previous = cache.current;
    const sameDeps =
      previous !== null &&
      previous.deps.length === deps.length &&
      previous.deps.every((dep, i) => Object.is(dep, deps[i]));
    if (previous && sameDeps && previous.key === key) return previous.value;
    const next = compute();
    const value = previous && shallowEqual(previous.value, next) ? previous.value : next;
    cache.current = { key, deps, value };
    return value;
  };
  return useSyncExternalStore(subscribe, read, read);
}

export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}
