import { useSyncExternalStore } from "react";

/**
 * What someone typed and has not sent: comments, notes on a recording, edits of a rule. Each lives in this tab under a
 * key that starts with "helix.draft.", so it survives a reload and a session that ran out. It goes when its author
 * chooses to sign out, or when somebody else signs in here.
 */
const PREFIX = "helix.draft.";
const AUTHOR = "helix.drafts-of";

/** What the storage of the browser does not have: only spaces so far, or it is full or blocked. */
const unstored = new Map<string, string>();
const watching = new Set<() => void>();

/** `key` starts with "helix.draft.". An empty text when there is none. */
export function readUnfinished(key: string): string {
  const text = unstored.get(key);
  if (text !== undefined) return text;
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function keepUnfinished(key: string, text: string): void {
  unstored.delete(key);
  try {
    if (text.trim()) sessionStorage.setItem(key, text);
    else {
      sessionStorage.removeItem(key);
      if (text) unstored.set(key, text);
    }
  } catch {
    if (text) unstored.set(key, text);
  }
  for (const tell of watching) tell();
}
const watch = (tell: () => void) => {
  watching.add(tell);
  return () => void watching.delete(tell);
};
/** The text as it is now, also when something else than the field it is typed in changes it. */
export const useUnfinished = (key: string): string =>
  useSyncExternalStore(
    watch,
    () => readUnfinished(key),
    () => "",
  );

const forgetting = new Set<() => void>();
/** For what goes along with an unfinished text and is not kept here, such as files on their way. */
export const onForget = (run: () => void) => void forgetting.add(run);

export function forgetUnfinished(): void {
  for (const run of forgetting) run();
  unstored.clear();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
    sessionStorage.removeItem(AUTHOR);
  } catch {
    // Storage is blocked. Nothing was kept.
  }
}

/** Call before anything of this person is shown. */
export function claimUnfinished(userId: string): void {
  try {
    const author = sessionStorage.getItem(AUTHOR);
    if (author === userId) return;
    if (author) forgetUnfinished();
    sessionStorage.setItem(AUTHOR, userId);
  } catch {
    // Storage is blocked. Nothing was kept.
  }
}
