import type { Automation } from "@helix/contracts";
import { useMemo } from "react";
import { create } from "zustand";
import { useSession } from "@/data/sync.ts";
import { canonical, type Draft, definitionOf, draftOf, EMPTY_DRAFT, sameDefinition } from "./draft.ts";

/*
 * Unfinished edits. They survive leaving the page, going back and reloading, in this tab, so nothing asks "are you
 * sure?" on the way out. Signing out removes them: data/unfinished.ts clears everything under "helix.draft.".
 */
export interface Kept {
  draft: Draft;
  /** The rule as it was when the edit began, to notice that someone else changed it meanwhile. */
  base: string | null;
  at: string;
}
const PREFIX = "helix.draft.automation:";

function readAll(): Record<string, Kept> {
  const found: Record<string, Kept> = {};
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      const kept = JSON.parse(sessionStorage.getItem(key) ?? "null") as Kept | null;
      if (kept && Array.isArray(kept.draft?.actions) && Array.isArray(kept.draft.conditions))
        found[key.slice(PREFIX.length)] = kept;
    }
  } catch {
    // Storage is blocked or holds something else. Edits then last until the page is reloaded.
  }
  return found;
}
const useKept = create<Record<string, Kept>>()(() => readAll());
// Whoever signs in next finds what is still stored: their own after a session that ran out, nothing after a sign-out.
useSession.subscribe(
  ({ me }, before) => me?.userId !== before.me?.userId && useKept.setState(me ? readAll() : {}, true),
);

const scope = () => useSession.getState().workspace?.id ?? "";
/** `id` is the rule's, or "new". Drafts mention labels and people, so they stay within their workspace. */
const keyOf = (workspaceId: string, id: string) => `${workspaceId}:${id}`;

export function keep(id: string, next: Kept | null): void {
  const key = keyOf(scope(), id);
  const all = { ...useKept.getState() };
  if (next) all[key] = next;
  else delete all[key];
  useKept.setState(all, true);
  try {
    if (next) sessionStorage.setItem(PREFIX + key, JSON.stringify(next));
    else sessionStorage.removeItem(PREFIX + key);
  } catch {
    // Full or blocked. The edit is still on screen.
  }
}
export const getKept = (id: string): Kept | undefined => useKept.getState()[keyOf(scope(), id)];
export function useIsKept(id: string): boolean {
  const workspaceId = useSession((session) => session.workspace?.id ?? "");
  return useKept((all) => keyOf(workspaceId, id) in all);
}

const baseOf = (rule: Automation) => canonical(definitionOf(draftOf(rule)));

export interface Editing {
  draft: Draft;
  dirty: boolean;
  /** Someone saved another version since this edit began. */
  outdated: boolean;
  change: (next: Partial<Draft>) => void;
  discard: () => void;
}
/** The rule being edited: the unfinished edit if there is one, else what is saved. */
export function useEditing(id: string, saved: Automation | null): Editing {
  const workspaceId = useSession((session) => session.workspace?.id ?? "");
  const kept = useKept((all) => all[keyOf(workspaceId, id)]);
  const original = useMemo(() => (saved ? draftOf(saved) : EMPTY_DRAFT), [saved]);
  const draft = kept?.draft ?? original;
  const change = (patch: Partial<Draft>) => {
    // Read again, so two changes in one event build on each other.
    const before = getKept(id);
    const next = { ...(before?.draft ?? original), ...patch };
    // Undoing every change by hand is the same as never having made one. A new rule's name counts as a change.
    const unchanged = sameDefinition(next, original) && (saved !== null || next.name === original.name);
    keep(
      id,
      unchanged
        ? null
        : { draft: next, base: before ? before.base : saved && baseOf(saved), at: new Date().toISOString() },
    );
  };
  return {
    draft,
    dirty: kept !== undefined,
    outdated: Boolean(kept && saved && kept.base !== baseOf(saved) && !sameDefinition(kept.draft, original)),
    change,
    discard: () => keep(id, null),
  };
}
