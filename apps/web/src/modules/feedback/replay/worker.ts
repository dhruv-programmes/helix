import { readParts, type WorkerAnswer } from "./read.ts";

const answer = (message: WorkerAnswer) => self.postMessage(message);
/** Handing over a large list stops the page for as long as it takes to copy, so it goes in portions. */
const PORTION = 1500;

self.onmessage = async ({ data: urls }: MessageEvent<string[]>) => {
  try {
    await readParts(urls, ({ events, hidden }) => {
      for (let i = 0; i < Math.max(1, events.length); i += PORTION)
        answer({ part: { events: events.slice(i, i + PORTION), hidden } });
    });
    answer({ done: true });
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : "This recording could not be read." });
  }
};
