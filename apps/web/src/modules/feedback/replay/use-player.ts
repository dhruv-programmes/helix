import { useSyncExternalStore } from "react";
import type { Player, PlayerState } from "./player.ts";

export function usePlayer(player: Player): PlayerState {
  return useSyncExternalStore(player.subscribe, player.state, player.state);
}
/** The position, rounded down to `step` milliseconds, so a component renders as often as what it shows changes. */
export function useTime(player: Player, step: number): number {
  const read = () => Math.floor(player.time() / step) * step;
  return useSyncExternalStore(player.subscribeTime, read, read);
}
/** A value worked out from the position. Renders only when the value changes, so return something primitive. */
export function useAtTime<T extends string | number | boolean | null>(player: Player, read: (time: number) => T): T {
  const get = () => read(player.time());
  return useSyncExternalStore(player.subscribeTime, get, get);
}
