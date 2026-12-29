import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { create } from "zustand";
import { DashboardConfirmDialog } from "@/components/obsidian/dashboard-shell.tsx";
import { returnFocus } from "@/lib/focus-return.ts";
import { cn } from "@/lib/utils.ts";
import { IconButton } from "./basics.tsx";

/**
 * The first field, so typing can start at once. Without one, the dialog itself: on the close button, which comes first,
 * the space bar would close it.
 */
function focusFirstField(event: Event): void {
  event.preventDefault();
  const dialog = event.currentTarget as HTMLElement;
  const field = dialog.querySelector<HTMLElement>(
    "input:not(:disabled, [type=hidden], [type=file]), textarea:not(:disabled), [contenteditable=true]",
  );
  (field ?? dialog).focus();
}

/** Radix goes back to the button that opened a dialog. Ours are opened by keys and menus as well. */
export function returnFocusHere(event: Event): void {
  event.preventDefault();
  returnFocus(event.currentTarget as Element);
}

/** For work that needs its own space: creating an issue, reviewing what an agent may do. Prefer editing in place. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  hideTitle,
  mustChoose = false,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  hideTitle?: boolean;
  /** Only its buttons close it: there is nothing to go back to without an answer. */
  mustChoose?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} {...(onOpenChange ? { onOpenChange } : {})}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-layer="" className="fixed inset-0 z-40 animate-fade-in bg-(--hx-scrim)" />
        <div className="pointer-events-none fixed inset-0 z-40 flex items-start justify-center p-3 pt-[min(12vh,96px)]">
          <DialogPrimitive.Content
            data-layer=""
            onOpenAutoFocus={focusFirstField}
            onCloseAutoFocus={returnFocusHere}
            {...(description ? {} : { "aria-describedby": undefined })}
            className={cn(
              "obsidian-dashboard-shell-layer pointer-events-auto flex max-h-[calc(100dvh-min(12vh,96px)-12px)] w-full max-w-xl animate-layer-in flex-col overflow-hidden rounded-xl bg-raised text-sm text-ink shadow-panel outline-none",
              className,
            )}
          >
            <div className={cn("flex shrink-0 items-start gap-3 px-4 pb-3 pt-3.5", hideTitle && "sr-only")}>
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="text-base font-semibold">{title}</DialogPrimitive.Title>
                {description && (
                  <DialogPrimitive.Description className="mt-0.5 text-sm text-muted">
                    {description}
                  </DialogPrimitive.Description>
                )}
              </div>
              {!mustChoose && (
                <DialogPrimitive.Close asChild>
                  <IconButton label="Close" className="-mr-1.5 -mt-1">
                    <X />
                  </IconButton>
                </DialogPrimitive.Close>
              )}
            </div>
            <div className="hx-scroll min-h-0 flex-1 overflow-y-auto">{children}</div>
            {footer && (
              <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2.5">{footer}</div>
            )}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

interface Question {
  title: string;
  description?: string;
  confirmLabel: string;
  /** Say what stays as it is where "Cancel" could be taken for the action itself. */
  cancelLabel?: string;
  tone?: "default" | "danger";
  onConfirm: () => void;
}
const useConfirm = create<{ question: Question | null; open: boolean }>()(() => ({ question: null, open: false }));
/** For things that cannot be undone. Anything that can be undone just happens, with an Undo button. */
export const confirmAction = (question: Question) => useConfirm.setState({ question, open: true });
export function ConfirmHost() {
  const { question, open } = useConfirm();
  if (!question) return null;
  return (
    <DashboardConfirmDialog {...question} open={open} onOpenChange={(next) => useConfirm.setState({ open: next })} />
  );
}
