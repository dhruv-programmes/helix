import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_COMMANDS } from "../src/commands/core.tsx";
import { chordOf, isMac, shortcutConflicts, startShortcuts } from "../src/commands/keys.ts";
import { type Command, closeCommandBar, openCommandBar, registerCommands } from "../src/commands/registry.ts";

const mod = isMac ? { metaKey: true } : { ctrlKey: true };
function press(key: string, options: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}
const command = (id: string, shortcut: string, extra: Partial<Command> = {}) => {
  const run = vi.fn();
  return { run, command: { id, title: id, group: "View", shortcut, run, ...extra } as Command };
};
let stops: (() => void)[] = [];
beforeEach(() => {
  stops = [startShortcuts()];
});
afterEach(() => {
  for (const stop of stops) stop();
  closeCommandBar();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const register = (...list: Command[]) => stops.push(registerCommands(list));

describe("keys", () => {
  it("names chords the same way everywhere", () => {
    expect(chordOf(new KeyboardEvent("keydown", { key: "k", ...mod }))).toBe("mod+k");
    expect(chordOf(new KeyboardEvent("keydown", { key: "S", shiftKey: true }))).toBe("shift+s");
    expect(chordOf(new KeyboardEvent("keydown", { key: "?", shiftKey: true }))).toBe("?");
    expect(chordOf(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true }))).toBe("shift+down");
    expect(chordOf(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }))).toBeNull();
  });

  it("runs a sequence, and forgets the first key after a pause", () => {
    vi.useFakeTimers();
    const goIssues = command("go", "g i");
    const assign = command("assign", "i");
    register(goIssues.command, assign.command);
    press("g");
    press("i");
    expect(goIssues.run).toHaveBeenCalledTimes(1);
    expect(assign.run).not.toHaveBeenCalled();
    press("g");
    vi.advanceTimersByTime(1000);
    press("i");
    expect(goIssues.run).toHaveBeenCalledTimes(1);
    expect(assign.run).toHaveBeenCalledTimes(1);
  });

  it("stays out of the way while typing, except for global commands", () => {
    const create = command("create", "c");
    const search = command("search", "mod+k", { global: true });
    register(create.command, search.command);
    const input = document.body.appendChild(document.createElement("input"));
    expect(press("c", {}, input).defaultPrevented).toBe(false);
    expect(create.run).not.toHaveBeenCalled();
    press("k", mod, input);
    expect(search.run).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter and Space to the button that has the focus, and to the list on a row", () => {
    const open = command("open", "enter");
    const peek = command("peek", "space");
    const assign = command("assign", "a");
    register(open.command, peek.command, assign.command);
    document.body.innerHTML = `
      <div data-row="1"><a href="/issues/1" data-row-link>Row</a>
        <button><svg></svg></button><a href="/projects/1">Project</a><span role="checkbox" tabindex="0"></span></div>`;
    for (const selector of ["button", "svg", "[role=checkbox]"]) {
      const target = document.querySelector(selector) as Element;
      expect(press("Enter", {}, target).defaultPrevented).toBe(false);
      expect(press(" ", {}, target).defaultPrevented).toBe(false);
    }
    // Space does nothing on a link by itself.
    expect(press("Enter", {}, document.querySelector("a:not([data-row-link])") as Element).defaultPrevented).toBe(
      false,
    );
    expect([open.run.mock.calls.length, peek.run.mock.calls.length]).toEqual([0, 0]);
    // Every other key works from there as before.
    press("a", {}, document.querySelector("button") as Element);
    expect(assign.run).toHaveBeenCalledTimes(1);
    const row = document.querySelector("[data-row-link]") as Element;
    press("Enter", {}, row);
    press(" ", {}, row);
    expect([open.run.mock.calls.length, peek.run.mock.calls.length]).toEqual([1, 1]);
  });

  it("does nothing behind a dialog or the command bar", () => {
    const create = command("create", "c");
    register(create.command);
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    press("c", {}, dialog);
    openCommandBar();
    press("c");
    expect(create.run).not.toHaveBeenCalled();
  });

  it("repeats only what is meant to repeat", () => {
    const next = command("next", "j", { repeat: true });
    const create = command("create", "c");
    register(next.command, create.command);
    press("j", { repeat: true });
    press("c", { repeat: true });
    expect(next.run).toHaveBeenCalledTimes(1);
    expect(create.run).not.toHaveBeenCalled();
  });

  it("lets a page take over a key while it is shown", () => {
    const everywhere = command("everywhere", "e");
    const page = command("page", "e");
    register(everywhere.command);
    const stop = registerCommands([page.command]);
    press("e");
    expect(page.run).toHaveBeenCalledTimes(1);
    stop();
    press("e");
    expect(everywhere.run).toHaveBeenCalledTimes(1);
  });
});

it("the built-in commands do not compete for the same keys", () => {
  register(...CORE_COMMANDS);
  const conflicts = CORE_COMMANDS.flatMap((item) =>
    item.shortcut
      ? shortcutConflicts(item.shortcut, item.id).map((other) => `${item.shortcut}: ${item.id} and ${other.id}`)
      : [],
  );
  expect(conflicts).toEqual([]);
  // Sharing a key is allowed only where a run is either active or paused, never both.
  const byKey = new Map<string, string[]>();
  for (const item of CORE_COMMANDS)
    if (item.shortcut) byKey.set(item.shortcut, [...(byKey.get(item.shortcut) ?? []), item.id]);
  expect([...byKey.values()].filter((ids) => ids.length > 1)).toEqual([["execution.pause", "execution.resume"]]);
});
