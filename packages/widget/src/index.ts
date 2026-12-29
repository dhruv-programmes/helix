import { createHelix } from "./helix.ts";
import type { HelixOptions } from "./types.ts";

export type { EditorStrings } from "./editor/strings.ts";
export type { HelixStrings } from "./strings.ts";
export type { Helix as HelixApi, HelixEvents, HelixOptions, HelixUser, OpenOptions } from "./types.ts";

/** One widget per page. Safe to import on a server, where every call does nothing. */
export const Helix = createHelix({
  // The build turns these into ./capture.js and ./recorder.js, which bundlers split off on their own.
  capture: () => import("./capture.ts"),
  recorder: () => import("./recorder.ts"),
});

export const init = (options: HelixOptions): void => Helix.init(options);
