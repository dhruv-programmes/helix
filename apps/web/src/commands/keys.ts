import {
  allCommands,
  type Command,
  getCommand,
  getContext,
  isAvailable,
  openCommandBar,
  runCommand,
  shortcutOf,
  useCommandBar,
} from "./registry.ts";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const NAMED: Record<string, string> = {
  " ": "space",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  escape: "esc",
  ",": "comma",
};
const IGNORED = new Set(["shift", "control", "alt", "meta", "capslock", "dead", "process", "unidentified"]);

/** "mod+shift+k". "mod" is Command on a Mac and Control elsewhere. Symbols keep the character they type, so "?" works on any layout. */
export function chordOf(event: KeyboardEvent): string | null {
  const key = event.key.toLowerCase();
  if (IGNORED.has(key)) return null;
  const parts: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) parts.push("mod");
  if (isMac && event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  const isLetterOrNamed = /^[a-z0-9]$/.test(key) || key.length > 1 || key === " ";
  if (event.shiftKey && isLetterOrNamed) parts.push("shift");
  // Option on a Mac turns letters into symbols; the physical key says which letter was meant.
  const letter = event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : key;
  parts.push(NAMED[letter] ?? letter);
  return parts.join("+");
}

const LABEL: Record<string, string> = isMac
  ? {
      mod: "⌘",
      ctrl: "⌃",
      alt: "⌥",
      shift: "⇧",
      enter: "↵",
      esc: "Esc",
      up: "↑",
      down: "↓",
      left: "←",
      right: "→",
      backspace: "⌫",
      space: "Space",
      comma: ",",
      tab: "Tab",
    }
  : {
      mod: "Ctrl",
      alt: "Alt",
      shift: "Shift",
      enter: "Enter",
      esc: "Esc",
      up: "↑",
      down: "↓",
      left: "←",
      right: "→",
      backspace: "Backspace",
      space: "Space",
      comma: ",",
      tab: "Tab",
    };
/** "mod+k" to [["Ctrl", "K"]]; "g i" to [["G"], ["I"]]. */
export const keyCaps = (shortcut: string): string[][] =>
  shortcut.split(" ").map((chord) => chord.split("+").map((key) => LABEL[key] ?? key.toUpperCase()));

export function isTyping(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  return Boolean(
    element?.isContentEditable ||
      element?.closest(
        "textarea, select, [role=textbox], input:not([type=checkbox]):not([type=radio]):not([type=button])",
      ),
  );
}

/** What Enter and Space press when it has the focus. A link follows Enter only; on the link of a row that is the list's. */
const BUTTONS =
  "button, summary, input, [role=button], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option]";
const PRESSED_BY: Record<string, string> = { space: BUTTONS, enter: `${BUTTONS}, a[href]:not([data-row-link])` };
const pressesItself = (chord: string, target: EventTarget | null) =>
  chord in PRESSED_BY && target instanceof Element && target.closest(PRESSED_BY[chord] as string) !== null;

const SEQUENCE_MS = 900;

/** Listens once for the whole app and runs whichever command the keys belong to. */
export function startShortcuts(): () => void {
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    pending = "";
    clearTimeout(timer);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const chord = chordOf(event);
    if (!chord) return;
    const typing = isTyping(event.target);
    const isPressing = pressesItself(chord, event.target);
    // Dialogs and menus own the keyboard while they are open.
    const inLayer =
      event.target instanceof Element &&
      event.target.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]");
    // A dialog holds on to the focus, so the command bar would open over it and hear no key.
    const inDialog = inLayer && event.target.closest("[role=alertdialog], [role=dialog][data-state]") !== null;
    const usable = (command: Command) =>
      command.global ? true : !typing && !isPressing && !inLayer && !useCommandBar.getState().open;

    const context = getContext();
    const sequence = pending ? `${pending} ${chord}` : chord;
    let startsLonger = false;
    // Later registrations win, so a page can reuse a key for something more specific.
    for (const command of [...allCommands()].reverse()) {
      const shortcut = shortcutOf(command);
      if (!shortcut || !usable(command) || (event.repeat && !command.repeat)) continue;
      if (shortcut === sequence && isAvailable(command, context)) {
        event.preventDefault();
        reset();
        if (!inDialog) runCommand(command.id, context);
        return;
      }
      if (shortcut.startsWith(`${sequence} `)) startsLonger = true;
    }
    if (event.repeat) return;
    if (startsLonger && !typing) {
      event.preventDefault();
      pending = sequence;
      clearTimeout(timer);
      timer = setTimeout(reset, SEQUENCE_MS);
    } else if (pending) {
      // "g" followed by something unknown: treat the second key on its own.
      reset();
      onKeyDown(event);
    }
  };
  const onPointer = () => {
    document.documentElement.dataset.input = "pointer";
  };
  // Before anything else sees the key: a list that keeps its arrow keys to itself is used from the keyboard too.
  const onAnyKey = () => {
    document.documentElement.dataset.input = "keyboard";
  };
  window.addEventListener("keydown", onAnyKey, { capture: true, passive: true });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
  return () => {
    reset();
    window.removeEventListener("keydown", onAnyKey, { capture: true });
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pointerdown", onPointer, { capture: true });
  };
}

/** Two commands on the same keys, or one that hides the start of a sequence. Shown in the shortcut settings. */
export function shortcutConflicts(shortcut: string, commandId: string): Command[] {
  const subject = getCommand(commandId);
  return allCommands().filter((command) => {
    if (command.id === commandId) return false;
    const other = shortcutOf(command);
    // Built in on the same key on purpose, such as pause and resume: only one of them is ever available.
    if (other === shortcut && subject?.shortcut === shortcut && command.shortcut === shortcut) return false;
    return Boolean(
      other && (other === shortcut || other.startsWith(`${shortcut} `) || shortcut.startsWith(`${other} `)),
    );
  });
}
export const openSearch = () => openCommandBar();
