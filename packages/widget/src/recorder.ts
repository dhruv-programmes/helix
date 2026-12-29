import { record } from "@rrweb/record";
import { INGEST_LIMITS, WIDGET_ATTRIBUTE } from "./constants.ts";
import type { Report } from "./guard.ts";
import type { Privacy } from "./privacy.ts";
import { gzipJsonArray } from "./recording/compress.ts";
import type { RecordingExport } from "./recording/control.ts";
import { createRollingBuffer } from "./recording/rolling.ts";
import { createScrubber, MASK, type RecordedEvent, SENSITIVE_FIELDS, TYPED_TEXT } from "./recording/scrub.ts";

const WINDOW_MS = 60_000;
const CHECKOUT_MS = 20_000;
const MAX_CHARS = 8_000_000;

export interface RecorderOptions {
  privacy: Privacy;
  onError: Report;
  /** The page is too large to record within the memory limit. Recording has stopped. */
  onGiveUp: () => void;
}
export interface RunningRecorder {
  stop(): void;
  export(): Promise<RecordingExport | null>;
}
export interface RecorderChunk {
  startRecorder(options: RecorderOptions): RunningRecorder;
}

export function startRecorder({ privacy, onError, onGiveUp }: RecorderOptions): RunningRecorder {
  const buffer = createRollingBuffer(WINDOW_MS, MAX_CHARS);
  const scrub = createScrubber(
    privacy,
    (id) => record.mirror.getNode(id),
    (element) => element.hasAttribute(WIDGET_ATTRIBUTE),
  );
  let snapshotPending = false;

  /** A burst of changes filled the buffer. Start over from a fresh snapshot, unless that is what is too big. */
  const relieve = () => {
    if (snapshotPending) return;
    snapshotPending = true;
    queueMicrotask(() => {
      try {
        record.takeFullSnapshot(true);
        if (buffer.chars() > MAX_CHARS) onGiveUp();
      } catch (error) {
        onError(error);
      } finally {
        snapshotPending = false;
      }
    });
  };

  const stop = record({
    emit(event, isCheckout) {
      const scrubbed = scrub(event as unknown as RecordedEvent);
      if (scrubbed && !buffer.push(scrubbed, isCheckout === true)) relieve();
    },
    checkoutEveryNms: CHECKOUT_MS,
    maskAllInputs: true,
    maskInputFn: (text) => (text ? MASK : ""),
    maskTextSelector: privacy.maskAll ? "*" : `${privacy.maskSelector},${TYPED_TEXT}`,
    blockSelector: `[${WIDGET_ATTRIBUTE}],${privacy.blockSelector},${SENSITIVE_FIELDS}`,
    recordCanvas: false,
    collectFonts: false,
    inlineImages: false,
    recordCrossOriginIframes: false,
    slimDOMOptions: "all",
    sampling: { mousemove: 100, scroll: 200, media: 800, input: "last" },
    // Returning true keeps rrweb's own failures out of the page.
    errorHandler: (error: unknown) => {
      onError(error);
      return true;
    },
  });
  if (!stop) throw new Error("The recorder could not start");

  return {
    stop() {
      stop();
      buffer.clear();
    },
    async export() {
      for (;;) {
        const { startedAt, events } = buffer.read();
        if (startedAt === null) return null;
        const blob = await gzipJsonArray(events);
        if (blob.size <= INGEST_LIMITS.recordingBytes) {
          return { blob, startedAt, durationMs: Math.max(0, Date.now() - startedAt) };
        }
        if (!buffer.dropOldest()) return null;
      }
    },
  };
}
