import {
  DEFAULT_PREFERENCES,
  type ObjectRef,
  type Preferences,
  type PreferencesPatch,
  patchPreferences,
} from "@helix/contracts";
import { useEffect } from "react";
import { APPEARANCE_KEY } from "@/lib/boot-script.ts";
import { mutate } from "./mutate.ts";
import { followPreferences, tellPreferences, useSession } from "./sync.ts";

export const getPreferences = (): Preferences => useSession.getState().me?.preferences ?? DEFAULT_PREFERENCES;

export function usePreference<K extends keyof Preferences>(key: K): Preferences[K] {
  return useSession((session) => (session.me?.preferences ?? DEFAULT_PREFERENCES)[key]);
}

/**
 * What the server is to change. Of favorites and shortcuts that is only what differs from what this tab showed:
 * sending the whole list would erase what another tab has added to it.
 */
function patchBetween(before: Preferences, next: Partial<Preferences>): PreferencesPatch {
  const { favorites, shortcuts, ...rest } = next;
  const patch: PreferencesPatch = rest;
  if (favorites) {
    patch.addFavorites = favorites.filter((item) => !isFavorite(before.favorites, item));
    patch.removeFavorites = before.favorites.filter((item) => !isFavorite(favorites, item));
  }
  if (shortcuts) {
    const ids = new Set([...Object.keys(before.shortcuts), ...Object.keys(shortcuts)]);
    patch.shortcuts = Object.fromEntries(
      [...ids].filter((id) => shortcuts[id] !== before.shortcuts[id]).map((id) => [id, shortcuts[id] ?? null]),
    );
  }
  return patch;
}

/** Changes on their way. What is shown is `stored` with these on top, so a refused one takes only itself back. */
let sending: PreferencesPatch[] = [];
let stored: Preferences | null = null;
function show(preferences: Preferences): void {
  const { me } = useSession.getState();
  stored = sending.length > 0 ? preferences : null;
  if (me) useSession.setState({ me: { ...me, preferences: sending.reduce(patchPreferences, preferences) } });
}
followPreferences(show);
useSession.subscribe(({ me }, before) => {
  if (me?.userId === before.me?.userId) return;
  sending = [];
  stored = null;
});

/** Applies at once and follows the person to their other tabs and devices. */
export function setPreferences(next: Partial<Preferences>): void {
  if (!useSession.getState().me) return;
  const body = patchBetween(getPreferences(), next);
  const base = stored ?? getPreferences();
  sending = [...sending, body];
  show(base);
  const settle = (preferences: Preferences) => {
    // Someone else, or nobody, is signed in by now.
    if (!sending.includes(body)) return false;
    sending = sending.filter((patch) => patch !== body);
    show(preferences);
    return true;
  };
  mutate("preferences.update", { body }, { failure: "save your preferences", queue: "preferences" }).then(
    (preferences) => settle(preferences) && tellPreferences(preferences),
    () => settle(stored ?? base),
  );
}

export const isFavorite = (favorites: Preferences["favorites"], ref: ObjectRef) =>
  favorites.some((item) => item.type === ref.type && item.id === ref.id);
export function toggleFavorite(ref: ObjectRef): boolean {
  const { favorites } = getPreferences();
  const starred = isFavorite(favorites, ref);
  setPreferences({
    favorites: starred
      ? favorites.filter((item) => item.type !== ref.type || item.id !== ref.id)
      : [...favorites, { type: ref.type, id: ref.id }].slice(-100),
  });
  return !starred;
}

/** Keeps <html> in step with the chosen theme, accent and density, and stores them for the next first paint. */
export function useAppearance(): void {
  const theme = usePreference("theme");
  const accent = usePreference("accent");
  const density = usePreference("density");
  useEffect(() => {
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => root.classList.toggle("dark", theme === "dark" || (theme === "system" && system.matches));
    apply();
    root.dataset.accent = accent;
    root.dataset.density = density;
    try {
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ theme, accent, density }));
    } catch {
      // Private windows may refuse storage; the theme then follows the system on the next visit.
    }
    if (theme !== "system") return;
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme, accent, density]);
}
