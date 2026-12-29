import type { ObjectRef } from "@helix/contracts";
import { Maximize2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type Ref, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { skipsMotion } from "@/components/obsidian/dashboard-shell.tsx";
import { IconButton, Skeleton } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { hrefFor, OBJECT_LABEL, refKey } from "@/data/objects.ts";
import { returnFocus } from "@/lib/focus-return.ts";
import { useLoaded } from "@/lib/loadable.ts";
import { navigate, usePath } from "@/nav/router.ts";
import { PreviewCard } from "@/preview/cards.tsx";
import { closePeek, useOverlays } from "./dialogs.ts";
import { DETAILS } from "./routes.ts";
import { Guard } from "./shell.tsx";

/** An object beside the page. Space on a row opens it and closes it; the list stays where it was. */
export function Peek() {
  const peek = useOverlays((state) => state.peek);
  const path = usePath();
  // Opening the object itself, or going elsewhere, ends the peek.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to navigation
  useEffect(() => closePeek(), [path]);
  const panel = useRef<HTMLElement>(null);
  const isOpen = peek !== null;
  // Its buttons have the focus when it is closed from inside. It goes back to the row, before the panel fades out.
  useLayoutEffect(() => {
    if (!isOpen && panel.current?.contains(document.activeElement)) returnFocus(panel.current);
  }, [isOpen]);
  return <AnimatePresence initial={false}>{peek && <Panel key="peek" ref={panel} target={peek} />}</AnimatePresence>;
}

function Panel({ target, ref }: { target: ObjectRef; ref: Ref<HTMLElement> }) {
  const Detail = useLoaded(DETAILS[target.type]);
  const open = () => navigate(hrefFor(target));
  const commands = useMemo(
    (): Command[] => [
      { id: "peek.close", title: "Close the side panel", group: "View", shortcut: "esc", hidden: true, run: closePeek },
      {
        id: "peek.open",
        title: "Open as page",
        group: "View",
        shortcut: "mod+enter",
        run: () => navigate(hrefFor(target)),
      },
    ],
    [target],
  );
  useCommands(commands);
  return (
    <motion.aside
      ref={ref}
      aria-label={`${OBJECT_LABEL[target.type].one} beside the page`}
      initial={skipsMotion(false) ? false : { opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 16, transition: { duration: skipsMotion(false) ? 0 : 0.12 } }}
      transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
      className="absolute inset-y-0 right-0 z-10 flex w-[min(560px,100%)] flex-col border-l border-line bg-surface shadow-panel @6xl/dashboard-shell:static @6xl/dashboard-shell:w-[480px] @6xl/dashboard-shell:shrink-0 @6xl/dashboard-shell:shadow-none"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4 text-sm text-muted">
        <ObjectMark target={target} />
        <span className="flex-1">{OBJECT_LABEL[target.type].one}</span>
        <IconButton label="Open as a page" shortcut="mod+enter" onClick={open}>
          <Maximize2 className="size-3.5!" />
        </IconButton>
        <IconButton label="Close" shortcut="esc" onClick={closePeek}>
          <X />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Guard key={refKey(target)}>
          {DETAILS[target.type] ? (
            Detail ? (
              <Detail id={target.id} />
            ) : (
              <Skeleton lines={7} className="p-5" />
            )
          ) : (
            <PreviewCard target={target} />
          )}
        </Guard>
      </div>
    </motion.aside>
  );
}
