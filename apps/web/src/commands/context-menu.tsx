import type { ObjectRef } from "@helix/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  DashboardContextMenu,
  DashboardContextMenuContent,
  DashboardContextMenuItem,
  DashboardContextMenuSeparator,
  DashboardContextMenuSub,
  DashboardContextMenuSubContent,
  DashboardContextMenuSubTrigger,
  DashboardContextMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Kbd } from "@/components/ui/basics.tsx";
import { returnFocusHere } from "@/components/ui/dialog.tsx";
import { parseRef } from "@/data/objects.ts";
import { closePreview } from "@/preview/layer.tsx";
import {
  allCommands,
  type Command,
  type CommandContext,
  commandTitle,
  isAvailable,
  runCommand,
  useShortcut,
  useTargets,
} from "./registry.ts";

/** Longer lists are easier to search than to read, so they open in the command bar. */
const MAX_IN_MENU = 12;

let openAt: ((targets: ObjectRef[], x: number, y: number) => void) | null = null;
/** Opens the same menu from a button, for people who do not think of right-clicking and for touch. */
export function openContextMenu(target: ObjectRef, button: HTMLElement): void {
  const box = button.getBoundingClientRect();
  openAt?.([target], box.left, box.bottom + 4);
}

/** Right-click on anything that shows an object, anywhere. One menu for the whole app, built from the commands. */
export function ContextMenuHost() {
  const trigger = useRef<HTMLSpanElement>(null);
  const [context, setContext] = useState<CommandContext>({ targets: [], path: "/" });

  useEffect(() => {
    openAt = (targets, clientX, clientY) => {
      closePreview();
      setContext({ targets, path: window.location.pathname });
      queueMicrotask(() =>
        trigger.current?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }),
        ),
      );
    };
    const onContextMenu = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.shiftKey ||
        !(event.target instanceof Element) ||
        event.target === trigger.current
      )
        return;
      // Selected text and links in prose keep the browser's own menu.
      if (
        window.getSelection()?.toString() ||
        event.target.closest("[role=menu], [role=dialog], input, textarea, [contenteditable=true]")
      )
        return;
      const element =
        event.target.closest<HTMLElement>("[data-obj]") ??
        event.target.closest<HTMLElement>("[data-row]")?.querySelector<HTMLElement>("[data-obj]");
      const ref = parseRef(element?.dataset.obj);
      if (!ref) return;
      event.preventDefault();
      const { selection } = useTargets.getState();
      openAt?.(selection.some((item) => item.id === ref.id) ? selection : [ref], event.clientX, event.clientY);
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => {
      openAt = null;
      document.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  const commands =
    context.targets.length > 0 ? allCommands().filter((command) => command.menu && isAvailable(command, context)) : [];
  const isDangerous = (command: Command) => command.danger === true;
  // What removes something stands apart at the end, where nobody hits it instead of its neighbour.
  const groups = [
    ...[...new Set(commands.map((command) => command.group))].map((name) =>
      commands.filter((command) => command.group === name && !isDangerous(command)),
    ),
    commands.filter(isDangerous),
  ].filter((group) => group.length > 0);
  return (
    <DashboardContextMenu>
      <DashboardContextMenuTrigger asChild>
        <span ref={trigger} aria-hidden="true" className="fixed size-0" />
      </DashboardContextMenuTrigger>
      <DashboardContextMenuContent
        className="min-w-60"
        // Back to the row, unless the chosen command opened the command bar or a dialog: typing has to land there.
        onCloseAutoFocus={returnFocusHere}
      >
        {groups.map((group, i) => (
          <Fragment key={group[0]?.id}>
            {i > 0 && <DashboardContextMenuSeparator />}
            {group.map((command) => (
              <MenuCommand key={command.id} command={command} context={context} />
            ))}
          </Fragment>
        ))}
      </DashboardContextMenuContent>
    </DashboardContextMenu>
  );
}

function MenuCommand({ command, context }: { command: Command; context: CommandContext }) {
  const { icon: Icon } = command;
  const keys = useShortcut(command.id);
  const title = commandTitle(command, context);
  const content = (
    <>
      {Icon ? <Icon className="size-3.5 shrink-0" /> : <span className="size-3.5" />}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {keys && <Kbd keys={keys} />}
    </>
  );
  const options = command.options?.(context, "");
  if (options && options.length <= MAX_IN_MENU)
    return (
      <DashboardContextMenuSub>
        <DashboardContextMenuSubTrigger>{content}</DashboardContextMenuSubTrigger>
        <DashboardContextMenuSubContent className="w-52">
          {options.map((option) => (
            <DashboardContextMenuItem
              key={option.id}
              onSelect={(event) => {
                if (option.keepOpen) event.preventDefault();
                option.run();
              }}
            >
              {option.icon ? <option.icon className="size-3.5 shrink-0" /> : <span className="size-3.5" />}
              <span className="min-w-0 flex-1 truncate">{option.title}</span>
              {option.selected && <span className="text-2xs text-subtle">Current</span>}
            </DashboardContextMenuItem>
          ))}
        </DashboardContextMenuSubContent>
      </DashboardContextMenuSub>
    );
  return (
    <DashboardContextMenuItem
      className={command.danger ? "text-bad" : undefined}
      onSelect={() => setTimeout(() => runCommand(command.id, context))}
    >
      {content}
    </DashboardContextMenuItem>
  );
}
