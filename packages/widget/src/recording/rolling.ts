interface Segment {
  start: number;
  chars: number;
  events: string[];
}

/** The rrweb event type that opens a full snapshot. A replay can only begin at one of these. */
const META = 4;

/**
 * Keeps about the last `windowMs` of events in segments that each begin with a full snapshot. Events are stored
 * as JSON: the size is then known exactly, and later changes to the page cannot alter what was recorded.
 */
export function createRollingBuffer(windowMs: number, maxChars: number) {
  let segments: Segment[] = [];
  let chars = 0;

  return {
    /** Returns false when even the newest segment alone is over the limit. */
    push(event: { type: number; timestamp: number }, isCheckout: boolean): boolean {
      const json = JSON.stringify(event);
      if (segments.length === 0 || (isCheckout && event.type === META)) {
        segments.push({ start: event.timestamp, chars: 0, events: [] });
      }
      const newest = segments[segments.length - 1] as Segment;
      newest.events.push(json);
      newest.chars += json.length;
      chars += json.length;
      for (let next = segments[1]; next; next = segments[1]) {
        // The second segment covers the whole window, or memory runs out: the oldest one can go.
        if (next.start > event.timestamp - windowMs && chars <= maxChars) break;
        chars -= segments.shift()?.chars ?? 0;
      }
      return chars <= maxChars;
    },
    chars: () => chars,
    /** Everything still held, oldest first. */
    read: () => ({ startedAt: segments[0]?.start ?? null, events: segments.flatMap((segment) => segment.events) }),
    dropOldest(): boolean {
      if (segments.length < 2) return false;
      chars -= segments.shift()?.chars ?? 0;
      return true;
    },
    clear() {
      segments = [];
      chars = 0;
    },
  };
}
