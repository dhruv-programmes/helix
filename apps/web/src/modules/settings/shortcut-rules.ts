import type { Command } from "@/commands/registry.ts";

/** Lists and boards use these wherever they are, so a command on one of them would work only on some screens. */
const LIST_KEYS: Record<string, string> = {
  j: "Lists use it to go to the next row",
  k: "Lists use it to go to the previous row",
  down: "Lists use it to go to the next row",
  up: "Lists use it to go to the previous row",
  "shift+down": "Lists use it to extend the selection",
  "shift+up": "Lists use it to extend the selection",
  enter: "Lists use it to open a row",
  o: "Lists use it to open a row",
  x: "Lists use it to select a row",
  "mod+a": "Lists use it to select everything",
  esc: "It closes and cancels everywhere",
  tab: "It moves between controls",
  "shift+tab": "It moves between controls",
};
/** Browsers act on these before a page hears of them, or people rely on them too much to take them away. */
const BROWSER_KEYS = new Set([
  ...[
    "t",
    "n",
    "w",
    "q",
    "r",
    "l",
    "c",
    "v",
    "z",
    "shift+t",
    "shift+n",
    "shift+w",
    "shift+r",
    "shift+i",
    "shift+z",
  ].map((key) => `mod+${key}`),
  "mod+x",
  "mod+tab",
  "f5",
  "f11",
  "f12",
  "alt+f4",
  "alt+left",
  "alt+right",
]);

/** Why these keys cannot be used, or null when they can. `isFirst` is the first press of a possible pair. */
export function refuseKeys(keys: string, command: Pick<Command, "global">): string | null {
  const chords = keys.split(" ");
  for (const [i, chord] of chords.entries()) {
    if (BROWSER_KEYS.has(chord)) return "The browser keeps these keys for itself. Choose others.";
    const reason = LIST_KEYS[chord];
    // As the second key of a pair they are free: "g j" cannot be mistaken for "j".
    if (reason && (i === 0 || chord === "esc" || chord === "tab")) return `${reason}. Choose others.`;
  }
  const [first = ""] = chords;
  // This command also runs while someone types, so a plain letter would swallow that letter in every field.
  if (command.global && chords.length === 1 && !/^(mod|ctrl|alt)\+/.test(first) && !/^f\d+$/.test(first))
    return "This works while you type too, so it needs Ctrl, Command or Alt.";
  return null;
}
/** A second key can follow a plain one, as in "g i". After Ctrl or Alt the shortcut is complete. */
export const canContinue = (keys: string) => !keys.includes(" ") && !/^(mod|ctrl|alt)\+/.test(keys);
/** The shortcuts to store after giving `id` these keys and taking them from `losers`. Defaults are not stored. */
export function assignKeys(
  chosen: Readonly<Record<string, string>>,
  command: Pick<Command, "id" | "shortcut">,
  keys: string,
  losers: readonly Pick<Command, "id" | "shortcut">[] = [],
): Record<string, string> {
  const next = { ...chosen };
  for (const loser of losers) {
    if (loser.shortcut) next[loser.id] = "";
    else delete next[loser.id];
  }
  if (keys === (command.shortcut ?? "")) delete next[command.id];
  else next[command.id] = keys;
  return next;
}
