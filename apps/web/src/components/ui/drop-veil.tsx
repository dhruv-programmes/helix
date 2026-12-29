import { Paperclip } from "lucide-react";
import { create } from "zustand";
import { cn } from "@/lib/utils.ts";

/** Where files that are being dragged over the window would land: a tray, a new issue, or nowhere. */
export const useDragged = create<{ over: string | null }>()(() => ({ over: null }));

/** Covers a field while files are held over it, or anywhere else from where they would land in it. */
export function DropVeil({ name, className }: { name: string; className?: string }) {
  const isHere = useDragged(({ over }) => over === name);
  if (!isHere) return null;
  return (
    <div
      aria-hidden
      data-drop-veil=""
      className={cn(
        "pointer-events-none absolute inset-0 z-10 flex animate-fade-in items-center justify-center gap-2 rounded-[10px] border-2 border-dashed border-ink bg-raised text-sm font-medium",
        className,
      )}
    >
      <Paperclip className="size-4" /> Drop to attach
    </div>
  );
}
