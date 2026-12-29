import type { CleanEvents } from "./events.ts";
import { readParts, type WorkerAnswer } from "./read.ts";

/** Stored size, about a tenth of the unpacked size. Below it, starting a worker takes longer than the work. */
const LARGE = 150_000;

/** Loads a recording without holding up the page. Resolves when all of it has arrived. */
export function loadRecording(
  recording: { sizeBytes: number; urls: readonly string[] },
  onPart: (part: CleanEvents) => void,
  signal: AbortSignal,
): Promise<void> {
  const urls = recording.urls.map((url) => new URL(url, window.location.origin).href);
  if (recording.sizeBytes < LARGE || typeof Worker === "undefined") return readParts(urls, onPart, signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    let heard = false;
    const finish = (settle: () => void) => {
      worker.terminate();
      settle();
    };
    worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => {
      heard = true;
      if ("part" in data) onPart(data.part);
      else if ("error" in data) finish(() => reject(new Error(data.error)));
      else finish(resolve);
    };
    // The worker itself did not start: an old browser, or a policy of a proxy. Slower on the page, but it works.
    worker.onerror = (event) =>
      finish(() => {
        if (heard) reject(new Error(event.message || "This recording could not be read."));
        else readParts(urls, onPart, signal).then(resolve, reject);
      });
    signal.addEventListener("abort", () => finish(() => reject(signal.reason)), { once: true });
    worker.postMessage(urls);
  });
}
