import type { RecorderChunk } from "./recorder.ts";

/** The parts that load on demand. The script tag and the npm module find them in different ways. */
export interface Chunks {
  capture: () => Promise<typeof import("./capture.ts")>;
  recorder: () => Promise<RecorderChunk>;
}
