import type { Execution, ExecutionEvent } from "@helix/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { api, streamUrl } from "@/lib/api.ts";

/**
 * Everything a run recorded, in order, with what is happening now. The stream only carries events that happen while
 * it is connected, so every connection is followed by a request for whatever came before it. An event has a number
 * that never changes; receiving it twice is harmless.
 */
export interface RunLogState {
  events: readonly ExecutionEvent[];
  /** Whether everything recorded so far has arrived. */
  loaded: boolean;
  /** "off" while nothing is expected to happen. */
  connection: "off" | "connecting" | "live";
  error: Error | null;
}
const PAGE = 2000;
/** Batches are announced separately and can overtake each other, so a request reaches back a little. */
const OVERLAP = 250;
const RECONNECT_MS = 3000;
/** Browsers allow six connections to a server. A tab nobody looks at gives its own back. */
const HIDDEN_MS = 20_000;

/** Both lists are in order. Returns the first one unchanged when there is nothing new. */
export function mergeEvents(
  known: readonly ExecutionEvent[],
  incoming: readonly ExecutionEvent[],
): readonly ExecutionEvent[] {
  const first = incoming[0];
  if (!first) return known;
  const last = known.at(-1);
  if (!last || first.seq > last.seq) return [...known, ...incoming];
  // Only the end can differ, so the rest is not looked at.
  let from = known.length;
  while (from > 0 && (known[from - 1] as ExecutionEvent).seq >= first.seq) from--;
  const tail = new Map(known.slice(from).map((event) => [event.seq, event]));
  const before = tail.size;
  for (const event of incoming) if (!tail.has(event.seq)) tail.set(event.seq, event);
  if (tail.size === before) return known;
  return [...known.slice(0, from), ...[...tail.values()].sort((a, b) => a.seq - b.seq)];
}

export class RunLog {
  private state: RunLogState = { events: [], loaded: false, connection: "off", error: null };
  private readonly listeners = new Set<() => void>();
  private source: EventSource | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private publishing: ReturnType<typeof setTimeout> | undefined;
  private waiting: ExecutionEvent[][] = [];
  private fetching = false;
  private again = false;
  private following = false;
  users = 0;

  constructor(readonly id: string) {}

  readonly get = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(patch: Partial<RunLogState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** A busy run sends many small batches. They are shown together, a few times a second. */
  private receive(events: ExecutionEvent[]): void {
    this.waiting.push(events);
    this.publishing ??= setTimeout(() => this.publish(), 100);
  }
  private publish(): void {
    clearTimeout(this.publishing);
    this.publishing = undefined;
    const batches = this.waiting;
    this.waiting = [];
    const events = batches.reduce(mergeEvents, this.state.events);
    if (events !== this.state.events) this.set({ events });
  }

  /** Reads everything recorded after what is known. Calls made meanwhile lead to one more pass. */
  async catchUp(): Promise<void> {
    if (this.fetching) {
      this.again = true;
      return;
    }
    this.fetching = true;
    try {
      do {
        this.again = false;
        let after = (this.state.events.at(-1)?.seq ?? -1) - OVERLAP;
        for (;;) {
          const page = await api("executions.events", {
            params: { id: this.id },
            query: { after: Math.max(-1, after), limit: PAGE },
          });
          this.waiting.push(page.events);
          this.publish();
          after = page.events.at(-1)?.seq ?? after;
          if (!page.hasMore) break;
        }
      } while (this.again);
      this.set({ loaded: true, error: null });
    } catch (error) {
      this.set({ error: error instanceof Error ? error : new Error(String(error)) });
    } finally {
      this.fetching = false;
    }
  }

  follow(on: boolean): void {
    this.following = on;
    if (on && !this.source) this.connect();
    if (!on) this.disconnect("off");
  }
  private connect(): void {
    clearTimeout(this.retry);
    this.set({ connection: "connecting" });
    const source = new EventSource(streamUrl({ execution: this.id }));
    this.source = source;
    // The server subscribes before it greets, so nothing falls between this request and the stream.
    source.addEventListener("hello", () => {
      this.set({ connection: "live" });
      void this.catchUp();
    });
    source.addEventListener("execution", (message) => {
      const { events } = JSON.parse((message as MessageEvent<string>).data) as { events: ExecutionEvent[] };
      this.receive(events);
    });
    source.onerror = () => {
      this.set({ connection: "connecting" });
      // The browser tries again by itself, unless the server refused.
      if (source.readyState !== EventSource.CLOSED) return;
      this.disconnect("connecting");
      this.retry = setTimeout(() => this.following && this.connect(), RECONNECT_MS);
    };
  }
  private disconnect(connection: RunLogState["connection"]): void {
    clearTimeout(this.retry);
    this.source?.close();
    this.source = null;
    if (this.state.connection !== connection) this.set({ connection });
  }
}

const logs = new Map<string, RunLog>();
/** Kept for a while after leaving, so switching between a run's tabs, or back to it, shows everything at once. */
function logOf(id: string): RunLog {
  let log = logs.get(id);
  if (!log) {
    for (const [key, old] of logs) if (logs.size >= 6 && old.users === 0) logs.delete(key);
    log = new RunLog(id);
    logs.set(id, log);
  }
  return log;
}

const MOVING: readonly Execution["state"][] = ["preparing", "running", "verifying"];
export function useRunLog(run: Execution): RunLogState & { reload: () => void } {
  const log = logOf(run.id);
  const live = MOVING.includes(run.state);
  useEffect(() => {
    log.users++;
    return () => {
      log.users--;
    };
  }, [log]);
  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => log.follow(false), HIDDEN_MS);
      else log.follow(true);
    };
    log.follow(true);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      log.follow(false);
    };
  }, [log, live]);
  // Without a stream, a change of the run itself is the sign that something was recorded, such as a review.
  // biome-ignore lint/correctness/useExhaustiveDependencies: updatedAt is that sign
  useEffect(() => {
    if (!live) void log.catchUp();
  }, [log, live, run.updatedAt]);
  const state = useSyncExternalStore(log.subscribe, log.get, log.get);
  return { ...state, reload: () => void log.catchUp() };
}
