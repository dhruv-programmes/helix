import { useSyncExternalStore } from "react";
import { useSession } from "@/data/sync.ts";

/** Whether this device put the setup list of a workspace away. */
const HIDDEN = "helix:setup-hidden";

/** What was chosen since the page loaded. It also counts where the browser refuses to store anything. */
const chosen = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function isHidden(workspaceId: string): boolean {
  const now = chosen.get(workspaceId);
  if (now !== undefined) return now;
  try {
    return localStorage.getItem(`${HIDDEN}:${workspaceId}`) === "1";
  } catch {
    return false;
  }
}

function setHidden(workspaceId: string, hidden: boolean): void {
  chosen.set(workspaceId, hidden);
  try {
    if (hidden) localStorage.setItem(`${HIDDEN}:${workspaceId}`, "1");
    else localStorage.removeItem(`${HIDDEN}:${workspaceId}`);
  } catch {
    // Remembered until the page is loaded again.
  }
  for (const listener of listeners) listener();
}

const currentWorkspace = () => useSession.getState().workspace?.id ?? "";

/** For commands and event handlers. While rendering, use the hook. */
export const isSetupHidden = () => isHidden(currentWorkspace());
export const setSetupHidden = (hidden: boolean) => setHidden(currentWorkspace(), hidden);

export function useSetupHidden(): boolean {
  const workspaceId = useSession((state) => state.workspace?.id ?? "");
  return useSyncExternalStore(
    subscribe,
    () => isHidden(workspaceId),
    () => false,
  );
}
