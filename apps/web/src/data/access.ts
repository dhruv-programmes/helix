import { type Capability, can, type User } from "@helix/contracts";
import { useRow } from "./hooks.ts";
import { store } from "./store.ts";
import { useSession } from "./sync.ts";

export const myId = () => useSession.getState().me?.userId ?? "";
export function useMyId(): string {
  return useSession((session) => session.me?.userId ?? "");
}
export function useMe(): User | undefined {
  return useRow("users", useMyId());
}
/** The server checks every request. This only decides what is worth offering. */
export function useCan(capability: Capability): boolean {
  return can(useMe()?.role, capability);
}
export const iCan = (capability: Capability) => can(store.get("users", myId())?.role, capability);
