import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Code that loads on demand and then renders at once. React.lazy would show a fallback for a frame even when nothing
 * needs loading, which reads as a flicker.
 */
export interface Loadable<C> {
  load: () => Promise<C>;
  get: () => C | null;
  subscribe: (listener: () => void) => () => void;
}
export function lazy<M, C>(importer: () => Promise<M>, pick: (module: M) => C): Loadable<C> {
  let ready: C | null = null;
  let loading: Promise<C> | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => ready,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: () => {
      loading ??= importer().then(
        (module) => {
          ready = pick(module);
          for (const listener of listeners) listener();
          return ready;
        },
        (error: unknown) => {
          // Offline, or a new version replaced the file. The next visit tries again.
          loading = null;
          throw error;
        },
      );
      return loading;
    },
  };
}

/** The loaded code, or null while it loads. A failure is thrown, for the screen's error boundary to explain. */
export function useLoaded<C>(loadable: Loadable<C> | null | undefined): C | null {
  const source = (loadable ?? NOTHING) as Loadable<C>;
  const ready = useSyncExternalStore(source.subscribe, source.get, source.get);
  const [failure, setFailure] = useState<Error | null>(null);
  useEffect(() => {
    let current = true;
    if (!source.get()) source.load().catch((error: Error) => current && setFailure(error));
    return () => {
      current = false;
    };
  }, [source]);
  if (failure && !ready) throw failure;
  return ready;
}
const NOTHING: Loadable<unknown> = { get: () => null, load: () => Promise.resolve(null), subscribe: () => () => {} };
