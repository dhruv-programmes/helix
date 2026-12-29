import { gunzipSync } from "fflate";
import { type CleanEvents, createCleaner } from "./events.ts";

/* Fetching, unpacking and cleaning. Runs on the page for a small recording and in worker.ts for a large one. */

export type WorkerAnswer = { part: CleanEvents } | { done: true } | { error: string };

/** One stored part after the other, cleaned. */
export async function readParts(
  urls: readonly string[],
  onPart: (part: CleanEvents) => void,
  signal?: AbortSignal,
): Promise<void> {
  const clean = createCleaner();
  const ask = (url: string | undefined) => {
    const answer = url === undefined ? null : fetchPart(url, signal);
    // Asked for ahead of time. Its failure is reported when it is its turn.
    answer?.catch(() => {});
    return answer;
  };
  let next = ask(urls[0]);
  for (let i = 0; i < urls.length; i++) {
    const answer = next;
    next = ask(urls[i + 1]);
    if (answer) onPart(clean(await answer));
  }
}

async function fetchPart(url: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, signal ? { signal } : {});
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("HELIX could not be reached. Check your connection.");
  }
  if (response.status === 404) throw new Error("A part of this recording is no longer stored.");
  if (!response.ok) throw new Error(`HELIX answered with an error (${response.status}).`);
  const data = new Uint8Array(await response.arrayBuffer());
  try {
    // The browser unpacks it, unless something in between dropped the header that says it is packed.
    const packed = data[0] === 0x1f && data[1] === 0x8b;
    return JSON.parse(new TextDecoder().decode(packed ? gunzipSync(data) : data));
  } catch {
    throw new Error("A part of this recording is damaged and cannot be read.");
  }
}
