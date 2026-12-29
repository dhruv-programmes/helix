import type { ObjectRef } from "@helix/contracts";
import type { ComponentType } from "react";
import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { shallowEqual } from "@/data/hooks.ts";
import { getPreferences, usePreference } from "@/data/preferences.ts";
import { getLocation } from "@/nav/router.ts";

export type Icon = ComponentType<{ className?: string }>;

/**
 * One list of everything HELIX can do. The command bar, context menus, shortcuts and the shortcut reference all read
 * it, so an action added here is reachable by keyboard, by mouse and by search, and looks the same in each.
 */
export interface CommandContext {
  /** What a command acts on: the selected rows, else the row under the cursor, else the object the page is about. */
  targets: ObjectRef[];
  path: string;
}
export interface CommandOption {
  id: string;
  title: string;
  icon?: Icon;
  /** Short text on the right, such as a role or a count. */
  hint?: string;
  keywords?: string;
  selected?: boolean;
  /** "toggle" keeps the list open, for picking several. */
  keepOpen?: boolean;
  run: () => void;
}
export type CommandGroup =
  | "Suggested"
  | "Issue"
  | "Execution"
  | "Pull request"
  | "Feedback"
  | "Document"
  | "Project"
  | "Create"
  | "Go to"
  | "View"
  | "Workspace"
  | "Help";
export interface Command {
  id: string;
  title: string | ((context: CommandContext) => string);
  group: CommandGroup;
  icon?: Icon;
  keywords?: string;
  /** Default keys: "c", "g i" (one after the other), "mod+k", "shift+a". People can change them in Settings. */
  shortcut?: string;
  when?: (context: CommandContext) => boolean;
  run?: (context: CommandContext) => void;
  /** Asks a follow-up question from a list: which status, which person. `typed` is for answers no list can hold. */
  options?: (context: CommandContext, typed: string) => CommandOption[];
  /** What the field says while the list is open. Needed only when more can be typed than the list shows. */
  placeholder?: string;
  /** Asks for text: a comment, a new title. */
  input?: {
    placeholder: string;
    submit: (text: string, context: CommandContext) => void;
    initial?: (context: CommandContext) => string;
  };
  /** Shown in the context menu of matching objects. */
  menu?: boolean;
  danger?: boolean;
  /** Works while typing in a field. Only sensible together with "mod". */
  global?: boolean;
  /** Runs again while the key is held, for moving through a list. */
  repeat?: boolean;
  /** Works by its key only. For second keys such as the arrow twin of "j", which would only clutter a search. */
  hidden?: boolean;
}

const commands = new Map<string, Command>();
const listeners = new Set<() => void>();
let snapshot: Command[] = [];

export function registerCommands(list: Command[]): () => void {
  for (const command of list) commands.set(command.id, command);
  changed();
  return () => {
    for (const command of list) if (commands.get(command.id) === command) commands.delete(command.id);
    changed();
  };
}
function changed(): void {
  snapshot = [...commands.values()];
  for (const listener of listeners) listener();
}
export const allCommands = () => snapshot;
export const getCommand = (id: string) => commands.get(id);
export function useAllCommands(): Command[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    allCommands,
    allCommands,
  );
}
/** Commands that exist only while a component is on screen. Pass a memoised list. */
export function useCommands(list: Command[]): void {
  useEffect(() => registerCommands(list), [list]);
}

/* ── What commands act on ── */

interface TargetState {
  selection: ObjectRef[];
  cursor: ObjectRef | null;
  page: ObjectRef | null;
}
export const useTargets = create<TargetState>()(() => ({ selection: [], cursor: null, page: null }));

export function getContext(): CommandContext {
  const { selection, cursor, page } = useTargets.getState();
  return {
    targets: selection.length > 0 ? selection : cursor ? [cursor] : page ? [page] : [],
    path: getLocation().path,
  };
}
/** Declares what the page is about, so "assign" or "change status" work on it without selecting anything. */
export function usePageTarget(ref: ObjectRef | null): void {
  const { type, id } = ref ?? {};
  useEffect(() => {
    const page = type && id ? { type, id } : null;
    useTargets.setState({ page });
    return () => useTargets.setState((state) => (shallowEqual(state.page, page) ? { page: null } : state));
  }, [type, id]);
}
export const targetsOf = (context: CommandContext, type: ObjectRef["type"]) =>
  context.targets.filter((ref) => ref.type === type).map((ref) => ref.id);
/** True when everything targeted has this type. */
export const onlyType = (type: ObjectRef["type"]) => (context: CommandContext) =>
  context.targets.length > 0 && context.targets.every((ref) => ref.type === type);

export const commandTitle = (command: Command, context: CommandContext) =>
  typeof command.title === "function" ? command.title(context) : command.title;
export const isAvailable = (command: Command, context: CommandContext) => command.when?.(context) ?? true;

/* ── The command bar ── */

interface BarState {
  open: boolean;
  /** A command waiting for an option or text. Null shows search. */
  commandId: string | null;
  /** The search a command was chosen from. Null when its keys opened it, with no search to go back to. */
  searched: { query: string; context: CommandContext } | null;
  /** The selected or open object. A search is about everything, but a command typed into it is about this. */
  nearby: CommandContext;
  /** Fixed when the bar opens, so moving the pointer behind it cannot change what the command acts on. */
  context: CommandContext;
  initialQuery: string;
}
export const useCommandBar = create<BarState>()(() => ({
  open: false,
  commandId: null,
  searched: null,
  context: { targets: [], path: "/" },
  nearby: { targets: [], path: "/" },
  initialQuery: "",
}));
export const openCommandBar = (
  options: Partial<Pick<BarState, "commandId" | "context" | "initialQuery" | "searched">> = {},
) => {
  const nearby = getContext();
  useCommandBar.setState({
    open: true,
    commandId: null,
    searched: null,
    initialQuery: "",
    context: nearby,
    nearby,
    ...options,
  });
};
export const closeCommandBar = () => useCommandBar.setState({ open: false, commandId: null });

/** Runs a command, or asks its follow-up question in the command bar. */
export function runCommand(id: string, context: CommandContext = getContext()): boolean {
  const command = commands.get(id);
  if (!command || !isAvailable(command, context)) return false;
  if (command.options || command.input) openCommandBar({ commandId: id, context });
  else command.run?.(context);
  return true;
}

/* ── Keys ── */

export const shortcutOf = (command: Command, chosen = getPreferences().shortcuts): string | undefined => {
  const custom = chosen[command.id];
  return custom === undefined ? command.shortcut : custom || undefined;
};
export function useShortcut(commandId: string): string | undefined {
  const command = useAllCommands().find((item) => item.id === commandId);
  const chosen = usePreference("shortcuts");
  return command && shortcutOf(command, chosen);
}
