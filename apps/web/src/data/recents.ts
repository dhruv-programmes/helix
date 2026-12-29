import type { ObjectRef } from "@helix/contracts";
import { create } from "zustand";
import { useTargets } from "@/commands/registry.ts";
import { refKey } from "./objects.ts";
import { useSession } from "./sync.ts";

/** What this person opened and searched for lately, on this device. Ids and search words only. */
interface Recents {
  objects: ObjectRef[];
  searches: string[];
}
const EMPTY: Recents = { objects: [], searches: [] };
export const RECENTS_PREFIX = "helix:recent:";
export const useRecents = create<Recents>()(() => EMPTY);

const keyFor = () => {
  const { workspace, me } = useSession.getState();
  return workspace && me ? `${RECENTS_PREFIX}${workspace.id}:${me.userId}` : null;
};
function save(next: Recents): void {
  useRecents.setState(next);
  const key = keyFor();
  try {
    if (key) localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Without storage, recents last until the page is closed.
  }
}
export function noteVisit(ref: ObjectRef): void {
  const { objects, searches } = useRecents.getState();
  if (objects[0] && refKey(objects[0]) === refKey(ref)) return;
  save({ objects: [ref, ...objects.filter((item) => refKey(item) !== refKey(ref))].slice(0, 30), searches });
}
export function noteSearch(query: string): void {
  const text = query.trim();
  if (text.length < 2) return;
  const { objects, searches } = useRecents.getState();
  save({ objects, searches: [text, ...searches.filter((item) => item !== text)].slice(0, 12) });
}

export function startRecents(): () => void {
  try {
    const stored = localStorage.getItem(keyFor() ?? "");
    const parsed = stored ? (JSON.parse(stored) as Partial<Recents>) : {};
    useRecents.setState({
      objects: Array.isArray(parsed.objects) ? parsed.objects : [],
      searches: Array.isArray(parsed.searches) ? parsed.searches : [],
    });
  } catch {
    useRecents.setState(EMPTY);
  }
  return useTargets.subscribe(({ page }, previous) => {
    if (page && page !== previous.page) noteVisit(page);
  });
}
/** When a session ends, the next person on this device should not see it. Another workspace has a list of its own. */
useSession.subscribe(({ me, phase }, before) => {
  if (!before.me || me) return;
  useRecents.setState(EMPTY);
  if (phase !== "loading") forgetRecents();
});
function forgetRecents(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(RECENTS_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Nothing was stored.
  }
}
