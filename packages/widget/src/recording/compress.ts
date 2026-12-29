import { Gzip } from "fflate";

const SLICE = 32 * 1024;
const BUDGET_MS = 8;

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Compresses a JSON array on the main thread in short steps, with a pause whenever 8 ms are used up. A worker
 * would need `blob:` in the page's Content Security Policy, and this needs nothing.
 */
export async function gzipJsonArray(items: readonly string[]): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const gzip = new Gzip({ level: 6 }, (chunk) => chunks.push(chunk as Uint8Array<ArrayBuffer>));
  const encoder = new TextEncoder();
  let started = performance.now();
  const push = async (text: string, last = false) => {
    const bytes = encoder.encode(text);
    for (let offset = 0; offset < bytes.length; offset += SLICE) {
      gzip.push(bytes.subarray(offset, offset + SLICE), last && offset + SLICE >= bytes.length);
      if (performance.now() - started < BUDGET_MS) continue;
      await pause();
      started = performance.now();
    }
  };
  let separator = "[";
  for (const item of items) {
    await push(separator + item);
    separator = ",";
  }
  await push(items.length > 0 ? "]" : "[]", true);
  return new Blob(chunks, { type: "application/gzip" });
}
