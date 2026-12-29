import { ArrowDown, ArrowUp, SlidersHorizontal } from "lucide-react";
import {
  DashboardPopover,
  DashboardPopoverContent,
  DashboardPopoverTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Button, IconButton, Switch } from "@/components/ui/basics.tsx";
import { setPreferences } from "@/data/preferences.ts";
import { cn } from "@/lib/utils.ts";
import { DEFAULT_ORDER, move, SECTIONS, type SectionId, toggle, withHidden } from "./layout.ts";

/** Which sections show, and in what order. Every change is saved and visible behind the list at once. */
export function Customize({
  order,
  open,
  onOpenChange,
}: {
  order: readonly SectionId[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const save = (next: readonly SectionId[]) => setPreferences({ dashboard: [...next] });
  const changed = order.join() !== DEFAULT_ORDER.join();
  return (
    <DashboardPopover open={open} onOpenChange={onOpenChange}>
      <DashboardPopoverTrigger asChild>
        <Button variant="secondary" size="sm">
          <SlidersHorizontal aria-hidden="true" />
          Customize
        </Button>
      </DashboardPopoverTrigger>
      <DashboardPopoverContent align="end" aria-label="Sections of the Command Center" className="w-80 p-0">
        <header className="flex h-10 items-center justify-between gap-3 border-b border-line pr-2 pl-3.5">
          <h2 className="text-sm font-semibold">Sections</h2>
          {changed && (
            <Button variant="ghost" size="sm" onClick={() => save(DEFAULT_ORDER)}>
              Reset
            </Button>
          )}
        </header>
        <ul className="max-h-[min(460px,60vh)] overflow-y-auto py-1">
          {withHidden(order).map((id) => {
            const at = order.indexOf(id);
            const { title } = SECTIONS[id];
            return (
              <li key={id} className="flex h-9 items-center gap-1 pr-2 pl-3.5">
                <span className={cn("min-w-0 flex-1 truncate text-sm", at < 0 && "text-subtle")}>{title}</span>
                {at >= 0 && (
                  <>
                    <IconButton
                      label={`Move ${title} up`}
                      disabled={at === 0}
                      onClick={() => save(move(order, id, -1))}
                    >
                      <ArrowUp className="size-3.5!" />
                    </IconButton>
                    <IconButton
                      label={`Move ${title} down`}
                      disabled={at === order.length - 1}
                      onClick={() => save(move(order, id, 1))}
                    >
                      <ArrowDown className="size-3.5!" />
                    </IconButton>
                  </>
                )}
                <span className="ml-1.5 flex">
                  <Switch label={`Show ${title}`} checked={at >= 0} onChange={() => save(toggle(order, id))} />
                </span>
              </li>
            );
          })}
        </ul>
        <p className="border-t border-line px-3.5 py-2.5 text-xs text-pretty text-subtle">
          On a wide screen, work is on the left and status on the right, each in this order.
        </p>
      </DashboardPopoverContent>
    </DashboardPopover>
  );
}
