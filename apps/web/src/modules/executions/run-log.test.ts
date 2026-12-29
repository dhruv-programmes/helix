import type { ExecutionEvent } from "@helix/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mergeEvents, RunLog } from "./run-log.ts";

const event = (seq: number) => ({ seq, kind: "log", title: `${seq}` }) as ExecutionEvent;
const events = (...seqs: number[]) => seqs.map(event);
const seqs = (list: readonly ExecutionEvent[]) => list.map((item) => item.seq);

it("merges what overlaps, arrives late or twice, and keeps the order", () => {
  const known = events(0, 1, 2, 5, 6);
  expect(seqs(mergeEvents(known, events(7, 8)))).toEqual([0, 1, 2, 5, 6, 7, 8]);
  expect(seqs(mergeEvents(known, events(3, 4, 5)))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(seqs(mergeEvents([], events(3)))).toEqual([3]);
  // The same list, so nothing is drawn again.
  expect(mergeEvents(known, events(5, 6))).toBe(known);
  expect(mergeEvents(known, [])).toBe(known);
});

/** Stands in for the browser's EventSource, which the test environment lacks. */
class FakeSource {
  static readonly CLOSED = 2;
  static last: FakeSource;
  readyState = 1;
  onerror: (() => void) | null = null;
  private readonly handlers = new Map<string, (message: { data: string }) => void>();
  constructor(readonly url: string) {
    FakeSource.last = this;
  }
  addEventListener(name: string, handler: (message: { data: string }) => void) {
    this.handlers.set(name, handler);
  }
  say(name: string, data: unknown = {}) {
    this.handlers.get(name)?.({ data: JSON.stringify(data) });
  }
  close() {
    this.readyState = 2;
  }
}
let recorded: ExecutionEvent[] = [];
beforeEach(() => {
  recorded = [];
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const query = new URL(url, "http://helix.test").searchParams;
      const rest = recorded.filter((item) => item.seq > Number(query.get("after")));
      const limit = Number(query.get("limit"));
      return new Response(JSON.stringify({ events: rest.slice(0, limit), hasMore: rest.length > limit }), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

it("loses nothing and repeats nothing when the connection drops", async () => {
  recorded = events(0, 1, 2);
  const log = new RunLog("exe_1");
  log.follow(true);
  const source = FakeSource.last;
  source.say("hello");
  // Arrives over the stream while the request for the past is still on its way.
  recorded.push(event(3));
  source.say("execution", { events: events(3) });
  await vi.waitFor(() => expect(seqs(log.get().events)).toEqual([0, 1, 2, 3]));
  expect(log.get().connection).toBe("live");

  source.onerror?.();
  expect(log.get().connection).toBe("connecting");
  recorded.push(...events(4, 5, 7));
  source.say("hello");
  recorded.push(event(8));
  source.say("execution", { events: events(8) });
  await vi.waitFor(() => expect(seqs(log.get().events)).toEqual([0, 1, 2, 3, 4, 5, 7, 8]));
});

it("reads a long log page by page", async () => {
  recorded = events(...Array.from({ length: 4500 }, (_, i) => i));
  const log = new RunLog("exe_2");
  await log.catchUp();
  expect(log.get()).toMatchObject({ loaded: true, connection: "off", error: null });
  expect(log.get().events).toHaveLength(4500);
});
