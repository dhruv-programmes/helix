"use client";

/*
 * ObsidianUI Dashboard Shell, adapted for HELIX. https://www.obsidianui.dev/docs/dashboard-shell (MIT, see THIRD_PARTY.md)
 *
 * What changed from the original:
 * - The frame (sidebar, resizing, drawer) and the page (header, tabs, toolbar, content) are separate components, so the
 *   frame stays put while each screen brings its own header without re-rendering the sidebar.
 * - The sidebar can collapse, and items carry live indicators, hover previews and drop targets.
 * - Colours come from HELIX tokens, which already know the theme, so layers no longer watch for a scoped dark class.
 * - Motion stays within 120-200 ms and is skipped for anything opened from the keyboard.
 */

import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Slot } from "@radix-ui/react-slot";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cva, type VariantProps } from "class-variance-authority";
import { Check, ChevronDown, ChevronRight, Menu, PanelLeft, X } from "lucide-react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import type {
  ComponentProps,
  CSSProperties,
  ElementType,
  FocusEvent,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
  Ref,
} from "react";
import {
  createContext,
  createElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { returnFocus } from "@/lib/focus-return.ts";
import { cn } from "@/lib/utils.ts";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
/** The hover highlight glides after the pointer. */
const FOLLOW_SPRING = { type: "spring", stiffness: 650, damping: 45, mass: 0.5 } as const;
/** The active pill slides to the chosen item. */
const PILL_SPRING = { type: "spring", stiffness: 520, damping: 38, mass: 0.7 } as const;
const RESIZE_STEP = 10;
/** The sidebar docks beside the content from this container width, in rem. Keep in sync with `@2xl/dashboard-shell`. */
const DOCKED_SIDEBAR_REM = 42;

export const dashboardButtonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium leading-none outline-none select-none transition-[background-color,color,box-shadow,scale] duration-120 ease-[cubic-bezier(0.25,1,0.5,1)] focus-visible:ring-2 focus-visible:ring-(--obsidian-dashboard-shell-ring) disabled:pointer-events-none disabled:opacity-50 active:scale-[0.97] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-(--obsidian-dashboard-shell-accent) text-(--obsidian-dashboard-shell-accent-foreground) shadow-(--obsidian-dashboard-shell-accent-shadow) hover:bg-(--obsidian-dashboard-shell-accent-hover) [&_[data-keys]]:text-inherit",
        secondary:
          "bg-(--obsidian-dashboard-shell-control) text-(--obsidian-dashboard-shell-foreground) shadow-(--obsidian-dashboard-shell-control-shadow) hover:bg-(--obsidian-dashboard-shell-muted) data-[state=open]:bg-(--obsidian-dashboard-shell-muted)",
        muted:
          "bg-(--obsidian-dashboard-shell-muted) text-(--obsidian-dashboard-shell-foreground) shadow-(--obsidian-dashboard-shell-control-shadow) hover:bg-(--obsidian-dashboard-shell-muted-hover)",
        ghost:
          "text-(--obsidian-dashboard-shell-text-subtle) hover:bg-(--obsidian-dashboard-shell-muted) hover:text-(--obsidian-dashboard-shell-foreground)",
        /** Sends an agent to work. No other button uses the accent. */
        agent:
          "bg-agent text-agent-ink hover:bg-[color-mix(in_oklab,var(--hx-agent)_88%,var(--hx-ink))] [&_[data-keys]]:text-inherit",
        danger:
          "bg-(--obsidian-dashboard-shell-danger-solid) text-white shadow-[0_1px_2px_rgb(0_0_0/0.16),inset_0_1px_0_rgb(255_255_255/0.16),0_0_0_1px_rgb(0_0_0/0.08)] hover:bg-(--obsidian-dashboard-shell-danger-solid-hover) [&_[data-keys]]:text-inherit",
      },
      size: {
        sm: "h-(--hx-control) px-2.5 text-xs [&_svg]:size-3.5",
        md: "h-8 px-3 text-sm pointer-coarse:h-(--hx-control) [&_svg]:size-4",
        icon: "size-(--hx-control) [&_svg]:size-4",
      },
    },
    defaultVariants: { variant: "secondary", size: "sm" },
  },
);

export type DashboardButtonProps = ComponentProps<"button"> &
  VariantProps<typeof dashboardButtonVariants> & {
    /** Gives the look to its only child, for links that act as buttons. */
    asChild?: boolean;
  };

export function DashboardButton({
  variant,
  size,
  className,
  type = "button",
  asChild,
  ...props
}: DashboardButtonProps) {
  if (asChild) return <Slot className={cn(dashboardButtonVariants({ variant, size }), className)} {...props} />;
  return <button type={type} className={cn(dashboardButtonVariants({ variant, size }), className)} {...props} />;
}

// Menus and popovers portal to the body, outside the shell, so they carry the layer class that holds the palette.
const layerClassName =
  "obsidian-dashboard-shell-layer z-50 max-w-[calc(100vw-16px)] rounded-[10px] bg-(--obsidian-dashboard-shell-menu) p-1 text-(--obsidian-dashboard-shell-foreground) shadow-(--obsidian-dashboard-shell-menu-shadow) outline-none";

/** Opened from the keyboard, a layer is simply there. Opened with the pointer, it grows from its trigger. */
export function skipsMotion(reduceMotion: boolean) {
  return reduceMotion || document.documentElement.dataset.input === "keyboard";
}
function layerMotion(reduceMotion: boolean) {
  if (skipsMotion(reduceMotion)) {
    return { initial: { opacity: 1 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0 } };
  }
  return {
    initial: { opacity: 0, scale: 0.97 },
    animate: { opacity: 1, scale: 1, transition: { duration: 0.14, ease: EASE_OUT } },
    exit: { opacity: 0, scale: 0.985, transition: { duration: 0.09, ease: EASE_OUT } },
  };
}

// Exit animations need the open state, since the content stays mounted until it has animated out.
const LayerOpenContext = createContext(false);

export type DashboardMenuProps = ComponentProps<typeof DropdownMenuPrimitive.Root>;

export function DashboardMenu({ open, defaultOpen = false, onOpenChange, ...props }: DashboardMenuProps) {
  const [isOpen, setIsOpen] = useControllableState(open, defaultOpen, onOpenChange);
  return (
    <LayerOpenContext.Provider value={isOpen}>
      <DropdownMenuPrimitive.Root open={isOpen} onOpenChange={setIsOpen} {...props} />
    </LayerOpenContext.Provider>
  );
}

export const DashboardMenuTrigger = DropdownMenuPrimitive.Trigger;

export type DashboardMenuContentProps = Omit<
  ComponentProps<typeof DropdownMenuPrimitive.Content>,
  "asChild" | "forceMount"
>;

export function DashboardMenuContent({ className, children, sideOffset = 6, ...props }: DashboardMenuContentProps) {
  const isOpen = useContext(LayerOpenContext);
  const reduceMotion = !!useReducedMotion();

  return (
    <AnimatePresence>
      {isOpen && (
        <DropdownMenuPrimitive.Portal forceMount>
          <DropdownMenuPrimitive.Content forceMount asChild sideOffset={sideOffset} {...props}>
            <motion.div
              {...layerMotion(reduceMotion)}
              className={cn(
                layerClassName,
                "obsidian-dashboard-shell-scroll max-h-(--radix-dropdown-menu-content-available-height) min-w-40 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto overscroll-contain",
                className,
              )}
            >
              <HoverHighlightList highlightClassName="rounded-md bg-(--obsidian-dashboard-shell-menu-highlight)">
                {children}
              </HoverHighlightList>
            </motion.div>
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      )}
    </AnimatePresence>
  );
}

// One line each. A menu grows with its longest label, so no label has to share its row with a second one.
const menuItemClassName =
  "relative flex h-[30px] cursor-pointer select-none items-center gap-2 whitespace-nowrap rounded-md px-2 text-xs leading-none pointer-coarse:h-10 text-(--obsidian-dashboard-shell-text-muted) outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:text-(--obsidian-dashboard-shell-foreground) [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0";

// Radix focuses items on hover and with the arrow keys, so following focus moves the highlight for both.
function useHighlightOnFocus(
  onFocus?: (event: FocusEvent<HTMLDivElement>) => void,
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void,
) {
  const highlight = useContext(HoverHighlightContext);
  return {
    onFocus: (event: FocusEvent<HTMLDivElement>) => {
      onFocus?.(event);
      highlight?.show(event.currentTarget);
    },
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      onBlur?.(event);
      highlight?.hide();
    },
  };
}

export function DashboardMenuItem({
  className,
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item>) {
  const focusHandlers = useHighlightOnFocus(onFocus, onBlur);
  return <DropdownMenuPrimitive.Item className={cn(menuItemClassName, className)} {...focusHandlers} {...props} />;
}

export const DashboardMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

export function DashboardMenuRadioItem({
  className,
  children,
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  const focusHandlers = useHighlightOnFocus(onFocus, onBlur);
  return (
    <DropdownMenuPrimitive.RadioItem
      className={cn(
        menuItemClassName,
        "pr-8 data-[state=checked]:font-medium data-[state=checked]:text-(--obsidian-dashboard-shell-foreground)",
        className,
      )}
      {...focusHandlers}
      {...props}
    >
      {children}
      <DropdownMenuPrimitive.ItemIndicator className="absolute right-2.5 flex">
        <Check aria-hidden className="size-3.5!" />
      </DropdownMenuPrimitive.ItemIndicator>
    </DropdownMenuPrimitive.RadioItem>
  );
}

export function DashboardMenuLabel({ className, ...props }: ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      className={cn(
        "px-2 pb-1.5 pt-2 text-2xs font-medium leading-none text-(--obsidian-dashboard-shell-text-subtle)",
        className,
      )}
      {...props}
    />
  );
}

export function DashboardMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      className={cn("-mx-1 my-1 h-px bg-(--obsidian-dashboard-shell-border)", className)}
      {...props}
    />
  );
}

export function DashboardMenuCheckboxItem({
  className,
  children,
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  const focusHandlers = useHighlightOnFocus(onFocus, onBlur);
  return (
    <DropdownMenuPrimitive.CheckboxItem
      className={cn(menuItemClassName, "pr-8 data-[state=checked]:text-ink", className)}
      {...focusHandlers}
      {...props}
    >
      {children}
      <DropdownMenuPrimitive.ItemIndicator className="absolute right-2.5 flex">
        <Check aria-hidden className="size-3.5!" />
      </DropdownMenuPrimitive.ItemIndicator>
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

/* The same menu, opened by right-click. */
export const DashboardContextMenu = ContextMenuPrimitive.Root;
export const DashboardContextMenuTrigger = ContextMenuPrimitive.Trigger;
export const DashboardContextMenuSub = ContextMenuPrimitive.Sub;
const contextLayerClassName = cn(
  layerClassName,
  "obsidian-dashboard-shell-scroll max-h-(--radix-context-menu-content-available-height) min-w-48 origin-(--radix-context-menu-content-transform-origin) overflow-y-auto overscroll-contain data-[state=open]:animate-layer-in",
);
export function DashboardContextMenuContent({
  className,
  children,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content data-layer="" className={cn(contextLayerClassName, className)} {...props}>
        <HoverHighlightList highlightClassName="rounded-md bg-(--obsidian-dashboard-shell-menu-highlight)">
          {children}
        </HoverHighlightList>
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
}
export function DashboardContextMenuItem({
  className,
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Item>) {
  const focusHandlers = useHighlightOnFocus(onFocus, onBlur);
  return <ContextMenuPrimitive.Item className={cn(menuItemClassName, className)} {...focusHandlers} {...props} />;
}
export function DashboardContextMenuSubTrigger({
  className,
  children,
  onFocus,
  onBlur,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.SubTrigger>) {
  const focusHandlers = useHighlightOnFocus(onFocus, onBlur);
  return (
    <ContextMenuPrimitive.SubTrigger
      className={cn(menuItemClassName, "data-[state=open]:text-ink", className)}
      {...focusHandlers}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden className="ml-auto size-3.5! text-subtle" />
    </ContextMenuPrimitive.SubTrigger>
  );
}
export function DashboardContextMenuSubContent({
  className,
  children,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        data-layer=""
        sideOffset={4}
        alignOffset={-5}
        className={cn(contextLayerClassName, className)}
        {...props}
      >
        <HoverHighlightList highlightClassName="rounded-md bg-(--obsidian-dashboard-shell-menu-highlight)">
          {children}
        </HoverHighlightList>
      </ContextMenuPrimitive.SubContent>
    </ContextMenuPrimitive.Portal>
  );
}
export function DashboardContextMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return <ContextMenuPrimitive.Separator className={cn("-mx-1 my-1 h-px bg-line", className)} {...props} />;
}

export type DashboardPopoverProps = ComponentProps<typeof PopoverPrimitive.Root>;

export function DashboardPopover({ open, defaultOpen = false, onOpenChange, ...props }: DashboardPopoverProps) {
  const [isOpen, setIsOpen] = useControllableState(open, defaultOpen, onOpenChange);
  return (
    <LayerOpenContext.Provider value={isOpen}>
      <PopoverPrimitive.Root open={isOpen} onOpenChange={setIsOpen} {...props} />
    </LayerOpenContext.Provider>
  );
}

export const DashboardPopoverTrigger = PopoverPrimitive.Trigger;
export const DashboardPopoverAnchor = PopoverPrimitive.Anchor;

export type DashboardPopoverContentProps = Omit<
  ComponentProps<typeof PopoverPrimitive.Content>,
  "asChild" | "forceMount"
>;

export function DashboardPopoverContent({
  className,
  children,
  align = "center",
  sideOffset = 6,
  ...props
}: DashboardPopoverContentProps) {
  const isOpen = useContext(LayerOpenContext);
  const reduceMotion = !!useReducedMotion();

  return (
    <AnimatePresence>
      {isOpen && (
        <PopoverPrimitive.Portal forceMount>
          <PopoverPrimitive.Content forceMount asChild align={align} sideOffset={sideOffset} {...props}>
            <motion.div
              {...layerMotion(reduceMotion)}
              className={cn(layerClassName, "w-72 origin-(--radix-popover-content-transform-origin)", className)}
            >
              {children}
            </motion.div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      )}
    </AnimatePresence>
  );
}

export type DashboardConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  /** "danger" paints the confirm button red, for deleting and other actions that remove things. */
  tone?: "default" | "danger";
  onConfirm: () => void;
};

export function DashboardConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  onConfirm,
}: DashboardConfirmDialogProps) {
  const reduceMotion = !!useReducedMotion();

  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <AlertDialogPrimitive.Portal forceMount>
            <AlertDialogPrimitive.Overlay forceMount asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: skipsMotion(reduceMotion) ? 0 : 0.14, ease: EASE_OUT }}
                className="fixed inset-0 z-50 bg-(--hx-scrim)"
              />
            </AlertDialogPrimitive.Overlay>
            <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
              <AlertDialogPrimitive.Content
                forceMount
                asChild
                onCloseAutoFocus={(event) => {
                  // It has no button of its own to go back to: it is opened by keys and menus as well.
                  event.preventDefault();
                  returnFocus(event.currentTarget as Element);
                }}
              >
                <motion.div
                  {...layerMotion(reduceMotion)}
                  className="obsidian-dashboard-shell-layer pointer-events-auto flex w-full max-w-sm flex-col gap-4 rounded-xl bg-raised p-4 text-ink shadow-panel outline-none"
                >
                  <div className="flex flex-col gap-1.5">
                    <AlertDialogPrimitive.Title className="text-sm font-medium leading-snug">
                      {title}
                    </AlertDialogPrimitive.Title>
                    {description ? (
                      <AlertDialogPrimitive.Description className="text-xs leading-relaxed text-(--obsidian-dashboard-shell-text-muted)">
                        {description}
                      </AlertDialogPrimitive.Description>
                    ) : (
                      <AlertDialogPrimitive.Description className="sr-only">{title}</AlertDialogPrimitive.Description>
                    )}
                  </div>
                  <div className="flex justify-end gap-2">
                    <AlertDialogPrimitive.Cancel asChild>
                      <DashboardButton variant="secondary" size="sm">
                        {cancelLabel}
                      </DashboardButton>
                    </AlertDialogPrimitive.Cancel>
                    <AlertDialogPrimitive.Action asChild>
                      <DashboardButton variant={tone === "danger" ? "danger" : "primary"} size="sm" onClick={onConfirm}>
                        {confirmLabel}
                      </DashboardButton>
                    </AlertDialogPrimitive.Action>
                  </div>
                </motion.div>
              </AlertDialogPrimitive.Content>
            </div>
          </AlertDialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </AlertDialogPrimitive.Root>
  );
}

export type DashboardFilterOption = { value: string; label: string };

export type DashboardFilterMenuProps = {
  /** Shown before the current value and as the menu heading, such as "Sort by". */
  label?: string;
  value: string;
  options: DashboardFilterOption[];
  onValueChange: (value: string) => void;
  align?: "start" | "end";
  className?: string;
};

export function DashboardFilterMenu({
  label,
  value,
  options,
  onValueChange,
  align = "start",
  className,
}: DashboardFilterMenuProps) {
  const currentLabel = options.find((option) => option.value === value)?.label ?? value;

  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <DashboardButton
          variant="secondary"
          size="sm"
          aria-label={label ? `${label}: ${currentLabel}` : undefined}
          className={cn("group gap-0 overflow-hidden px-0 font-normal", className)}
        >
          {label && (
            <>
              <span className="px-[9px] font-normal text-(--obsidian-dashboard-shell-text-subtle)">{label}</span>
              <span aria-hidden className="h-full w-px bg-(--obsidian-dashboard-shell-border)" />
            </>
          )}
          <span className="flex items-center gap-1.5 px-[9px]">
            {currentLabel}
            <ChevronDown
              aria-hidden
              className="text-(--obsidian-dashboard-shell-text-subtle) transition-transform duration-200 group-data-[state=open]:rotate-180"
            />
          </span>
        </DashboardButton>
      </DashboardMenuTrigger>
      <DashboardMenuContent align={align} className="min-w-44">
        {label && <DashboardMenuLabel>{label}</DashboardMenuLabel>}
        <DashboardMenuRadioGroup value={value} onValueChange={onValueChange}>
          {options.map((option) => (
            <DashboardMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DashboardMenuRadioItem>
          ))}
        </DashboardMenuRadioGroup>
      </DashboardMenuContent>
    </DashboardMenu>
  );
}

// Duo icons ship their own bundled SVG prop types, so accept any element type rather than a narrow props shape.
type NavIcon = ElementType;

export type DashboardShellNavItem = {
  id: string;
  label: string;
  /** A duo-icons or lucide icon, or any component that accepts `className`. */
  icon?: NavIcon;
  /** Shows a colored dot instead of an icon, for projects or pipelines. */
  color?: string;
  count?: number;
  /** Renders a link. Without it the item is a button that only changes the active item. */
  href?: string;
  /** Replaces the icon, for objects that draw their own mark. */
  mark?: ReactNode;
  /** Live state beside the label, such as running agents. */
  indicator?: ReactNode;
  /** "issue:iss_…": shows that object's preview on hover. */
  preview?: string;
  /** Keys that lead here, shown on hover. */
  shortcut?: string;
};

export type DashboardShellNavSection = {
  id: string;
  title?: string;
  /** A small button beside the title, such as "New project". */
  action?: ReactNode;
  items: DashboardShellNavItem[];
};

export type DashboardShellTab = { value: string; label: string; count?: number };

export type DashboardShellStatusTone = "success" | "warning" | "neutral";

export type DashboardShellProps = Omit<ComponentProps<"div">, "title" | "ref"> & {
  /** Top of the sidebar: the workspace, and what can be done with it. */
  brand: ReactNode;
  navigation: DashboardShellNavSection[];
  /** Low-emphasis items pinned under the navigation, such as Invite or Help. */
  secondaryNavigation?: DashboardShellNavItem[];
  sidebarFooter?: ReactNode;
  activeItemId?: string | undefined;
  sidebarWidth: number;
  defaultSidebarWidth?: number;
  /** Called with the new width when a drag ends or the width changes from the keyboard. */
  onSidebarWidthChange: (width: number) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  minSidebarWidth?: number;
  maxSidebarWidth?: number;
  navigationLabel?: string;
  /** Renders navigation items that have an `href`. Defaults to `<a>`. */
  linkComponent?: ElementType;
};

type ShellFrame = {
  isDrawerOpen: boolean;
  drawerId: string;
  openDrawer: () => void;
  menuButtonRef: Ref<HTMLButtonElement>;
  collapsed: boolean;
  expand: () => void;
};
const ShellFrameContext = createContext<ShellFrame | null>(null);

const ShellLinkContext = createContext<ElementType>("a");

function useControllableState<T>(value: T | undefined, defaultValue: T, onChange?: (next: T) => void) {
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const isControlled = value !== undefined;
  const setValue = useCallback(
    (next: T) => {
      if (!isControlled) setUncontrolledValue(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );
  return [isControlled ? value : uncontrolledValue, setValue] as const;
}

/** Wraps Tab and Shift+Tab inside the drawer, since the page around the shell is not inert. */
function keepFocusInside(event: KeyboardEvent<HTMLElement>) {
  const focusable = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ];
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function DashboardShell({
  brand,
  navigation,
  secondaryNavigation,
  sidebarFooter,
  activeItemId,
  children,
  sidebarWidth,
  defaultSidebarWidth = 220,
  onSidebarWidthChange,
  collapsed,
  onCollapsedChange,
  minSidebarWidth = 180,
  maxSidebarWidth = 400,
  navigationLabel = "Navigation",
  linkComponent = "a",
  className,
  style,
  ...props
}: DashboardShellProps) {
  const reduceMotion = !!useReducedMotion();
  const uid = useId();
  const sidebarId = `${uid}-sidebar`;
  const drawerId = `${uid}-drawer`;
  const rootRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFocusOnClose = useRef(false);
  const drag = useRef<{ startX: number; startWidth: number; width: number } | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  const clampWidth = (width: number) => Math.round(Math.min(maxSidebarWidth, Math.max(minSidebarWidth, width)));
  const width = clampWidth(dragWidth ?? sidebarWidth);

  const commitWidth = (next: number) => {
    const clamped = clampWidth(next);
    if (clamped !== sidebarWidth) onSidebarWidthChange(clamped);
  };

  const closeDrawer = useCallback(() => {
    restoreFocusOnClose.current = true;
    setIsDrawerOpen(false);
  }, []);

  // The content is inert while the drawer is open, so focus can only move back once it re-renders.
  useEffect(() => {
    if (isDrawerOpen) {
      closeButtonRef.current?.focus();
    } else if (restoreFocusOnClose.current) {
      restoreFocusOnClose.current = false;
      menuButtonRef.current?.focus();
    }
  }, [isDrawerOpen]);

  // A container that widens past the docking width hides the drawer with CSS; close it too so the content is not left inert.
  useEffect(() => {
    const root = rootRef.current;
    if (!isDrawerOpen || !root || typeof ResizeObserver === "undefined") return;
    const dockedWidth = DOCKED_SIDEBAR_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width >= dockedWidth) setIsDrawerOpen(false);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [isDrawerOpen]);

  const handleResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width, width };
    setDragWidth(width);
  };

  const handleResizeMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const raw = drag.current.startWidth + event.clientX - drag.current.startX;
    drag.current.width = clampWidth(raw);
    setDragWidth(drag.current.width);
    // Pulled well past the narrowest width: the intent is to put the sidebar away.
    if (raw < minSidebarWidth * 0.6) {
      drag.current = null;
      setDragWidth(null);
      onCollapsedChange(true);
    }
  };

  const handleResizeEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const finalWidth = drag.current.width;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    setDragWidth(null);
    commitWidth(finalWidth);
  };

  const handleResizeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const targets: Record<string, number> = {
      ArrowLeft: width - RESIZE_STEP,
      ArrowRight: width + RESIZE_STEP,
      Home: minSidebarWidth,
      End: maxSidebarWidth,
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    commitWidth(targets[event.key] ?? width);
  };

  const frame = useMemo<ShellFrame>(
    () => ({
      isDrawerOpen,
      drawerId,
      openDrawer: () => setIsDrawerOpen(true),
      menuButtonRef,
      collapsed,
      expand: () => onCollapsedChange(false),
    }),
    [isDrawerOpen, drawerId, collapsed, onCollapsedChange],
  );
  const sidebarProps = { brand, navigation, secondaryNavigation, footer: sidebarFooter, activeItemId, navigationLabel };

  return (
    <ShellFrameContext.Provider value={frame}>
      <ShellLinkContext.Provider value={linkComponent}>
        <div
          ref={rootRef}
          {...props}
          data-resizing={dragWidth !== null ? "" : undefined}
          className={cn(
            "obsidian-dashboard-shell @container/dashboard-shell relative flex h-full min-h-0 w-full overflow-hidden bg-(--obsidian-dashboard-shell-background) text-(--obsidian-dashboard-shell-foreground)",
            className,
          )}
          style={{ "--obsidian-dashboard-shell-sidebar-width": `${width}px`, ...style } as CSSProperties}
        >
          <aside
            id={sidebarId}
            className="relative hidden w-(--obsidian-dashboard-shell-sidebar-width) shrink-0 flex-col border-r border-(--obsidian-dashboard-shell-border) bg-(--obsidian-dashboard-shell-sidebar) @2xl/dashboard-shell:flex data-[collapsed=true]:hidden"
            data-collapsed={collapsed}
          >
            <SidebarContent {...sidebarProps} />
            {/* biome-ignore lint/a11y/useSemanticElements: a separator that can be moved needs focus and a value, which hr does not have */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              aria-controls={sidebarId}
              aria-valuemin={minSidebarWidth}
              aria-valuemax={maxSidebarWidth}
              aria-valuenow={width}
              tabIndex={0}
              onPointerDown={handleResizeStart}
              onPointerMove={handleResizeMove}
              onPointerUp={handleResizeEnd}
              onPointerCancel={handleResizeEnd}
              onDoubleClick={() => commitWidth(defaultSidebarWidth)}
              onKeyDown={handleResizeKey}
              className="group absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none outline-none select-none"
            >
              <span
                aria-hidden
                className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-150 group-hover:bg-(--obsidian-dashboard-shell-border-strong) group-focus-visible:w-0.5 group-focus-visible:bg-(--obsidian-dashboard-shell-ring) group-active:bg-(--obsidian-dashboard-shell-ring)"
              />
            </div>
          </aside>

          <div inert={isDrawerOpen} className="flex min-h-0 min-w-0 flex-1 flex-col">
            {children}
          </div>

          <AnimatePresence>
            {isDrawerOpen && (
              <motion.div
                key="drawer"
                className="absolute inset-0 z-30 @2xl/dashboard-shell:hidden"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduceMotion ? 0 : 0.16, ease: EASE_OUT }}
              >
                <div aria-hidden className="absolute inset-0 bg-(--hx-scrim)" onClick={closeDrawer} />
                <motion.div
                  id={drawerId}
                  role="dialog"
                  aria-modal="true"
                  aria-label={navigationLabel}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      closeDrawer();
                    } else if (event.key === "Tab") {
                      keepFocusInside(event);
                    }
                  }}
                  className="absolute inset-y-0 left-0 flex w-[254px] max-w-[85%] flex-col border-r border-(--obsidian-dashboard-shell-border) bg-(--obsidian-dashboard-shell-sidebar) shadow-[0_16px_40px_rgb(0_0_0/0.35)]"
                  initial={{ x: reduceMotion ? 0 : "-100%" }}
                  animate={{ x: 0 }}
                  exit={{ x: reduceMotion ? 0 : "-100%" }}
                  transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT }}
                >
                  <SidebarContent
                    {...sidebarProps}
                    onSelect={closeDrawer}
                    onClose={closeDrawer}
                    closeButtonRef={closeButtonRef}
                  />
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </ShellLinkContext.Provider>
    </ShellFrameContext.Provider>
  );
}

export type DashboardPageProps = {
  title: ReactNode;
  /** For the tab bar and screen readers when `title` is more than text. */
  label?: string;
  headingLevel?: 1 | 2 | 3;
  /** Beside the title: a state, a count, a breadcrumb. */
  status?: ReactNode;
  headerActions?: ReactNode;
  tabs?: DashboardShellTab[];
  tab?: string;
  onTabChange?: (value: string) => void;
  /** Left side of the toolbar, usually `DashboardFilterMenu`s. */
  filters?: ReactNode;
  /** Right side of the toolbar, such as Export and New. */
  toolbarActions?: ReactNode;
  /** Set to false when the page brings its own scroll areas, such as a virtual list or split view. */
  scroll?: boolean;
  scrollRef?: Ref<HTMLDivElement>;
  className?: string;
  children?: ReactNode;
};

/** The right side of the shell: persistent header, sliding tabs, toolbar and content. */
export function DashboardPage({
  title,
  label,
  headingLevel = 1,
  status,
  headerActions,
  tabs,
  tab,
  onTabChange,
  filters,
  toolbarActions,
  scroll = true,
  scrollRef,
  className,
  children,
}: DashboardPageProps) {
  const frame = useContext(ShellFrameContext);
  const uid = useId();
  const titleId = `${uid}-title`;
  const activeTab = tab ?? tabs?.[0]?.value ?? "";
  const Heading = `h${headingLevel}` as "h1" | "h2" | "h3";

  const header = (tabList?: ReactNode) => (
    <header
      className={cn(
        "shrink-0",
        !tabList && !filters && !toolbarActions && "border-b border-(--obsidian-dashboard-shell-border)",
      )}
    >
      {/* The title keeps some room. On a small phone, buttons that do not fit beside it get a line of their own. */}
      <div className="flex min-h-12 flex-wrap items-center justify-end gap-x-3 px-4 py-1">
        <div className="flex min-h-10 min-w-0 flex-1 basis-28 items-center gap-2">
          <DashboardButton
            ref={frame?.menuButtonRef}
            variant="ghost"
            size="icon"
            className="-ml-1.5 @2xl/dashboard-shell:hidden"
            aria-label="Open navigation"
            aria-expanded={frame?.isDrawerOpen}
            aria-controls={frame?.isDrawerOpen ? frame.drawerId : undefined}
            onClick={frame?.openDrawer}
          >
            <Menu aria-hidden />
          </DashboardButton>
          {frame?.collapsed && (
            <DashboardButton
              variant="ghost"
              size="icon"
              className="-ml-1.5 hidden @2xl/dashboard-shell:inline-flex"
              aria-label="Show sidebar"
              onClick={frame.expand}
            >
              <PanelLeft aria-hidden />
            </DashboardButton>
          )}
          <Heading
            id={titleId}
            aria-label={label}
            className="flex min-w-0 items-center truncate text-base font-semibold leading-snug"
          >
            {title}
          </Heading>
          {status}
        </div>
        {headerActions && <div className="flex shrink-0 items-center gap-1.5">{headerActions}</div>}
      </div>
      {tabList}
    </header>
  );
  const body = (
    <>
      {(filters || toolbarActions) && (
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-(--obsidian-dashboard-shell-border) px-4 py-2">
          {filters && <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{filters}</div>}
          {toolbarActions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{toolbarActions}</div>}
        </div>
      )}
      <div
        ref={scrollRef}
        className={cn(
          "min-h-0 flex-1",
          scroll ? "obsidian-dashboard-shell-scroll overflow-auto" : "flex flex-col overflow-hidden",
          className,
        )}
      >
        {children}
      </div>
    </>
  );

  return (
    <section aria-labelledby={titleId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {tabs?.length ? (
        <TabsPrimitive.Root
          value={activeTab}
          {...(onTabChange ? { onValueChange: onTabChange } : {})}
          className="flex min-h-0 flex-1 flex-col"
        >
          {header(
            <TabsPrimitive.List
              aria-labelledby={titleId}
              className="border-b border-(--obsidian-dashboard-shell-border) px-3 pb-2"
            >
              <HoverHighlightList
                className="hx-no-scrollbar -m-1 flex items-center gap-1 overflow-x-auto p-1"
                highlightClassName="rounded-md bg-(--obsidian-dashboard-shell-hover)"
              >
                {tabs.map((item) => (
                  <ShellTab key={item.value} item={item} isActive={item.value === activeTab} pillId={`${uid}-tab`} />
                ))}
              </HoverHighlightList>
            </TabsPrimitive.List>,
          )}
          <TabsPrimitive.Content value={activeTab} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
            {body}
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : (
        <>
          {header()}
          {body}
        </>
      )}
    </section>
  );
}

type HoverHighlight = { show: (element: HTMLElement) => void; hide: () => void };

const HoverHighlightContext = createContext<HoverHighlight | null>(null);

/**
 * One hover highlight for a whole list. It glides from item to item after the pointer,
 * and appears in place when the pointer arrives from outside the list.
 */
export function HoverHighlightList({
  className,
  highlightClassName = "rounded-lg bg-(--obsidian-dashboard-shell-hover)",
  children,
}: {
  className?: string;
  highlightClassName?: string;
  children: ReactNode;
}) {
  const reduceMotion = !!useReducedMotion();
  const listRef = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const width = useMotionValue(0);
  const height = useMotionValue(0);
  const [isVisible, setIsVisible] = useState(false);
  const isShown = useRef(false);
  const hiddenAt = useRef(0);

  const show = useCallback(
    (element: HTMLElement) => {
      const list = listRef.current;
      if (!list) return;
      // Layout offsets rather than client rects, so a menu that is still scaling in doesn't skew the position.
      let top = 0;
      let left = 0;
      for (
        let node: HTMLElement | null = element;
        node && node !== list;
        node = node.offsetParent as HTMLElement | null
      ) {
        top += node.offsetTop;
        left += node.offsetLeft;
      }
      // Leaving and re-entering quickly still glides, so a pointer that grazes a border doesn't make it blink.
      const glide = !reduceMotion && (isShown.current || performance.now() - hiddenAt.current < 150);
      const moveTo = (value: typeof x, target: number) =>
        glide ? animate(value, target, FOLLOW_SPRING) : value.jump(target);
      moveTo(x, left);
      moveTo(y, top);
      moveTo(width, element.offsetWidth);
      moveTo(height, element.offsetHeight);
      isShown.current = true;
      setIsVisible(true);
    },
    [height, reduceMotion, width, x, y],
  );

  const hide = useCallback(() => {
    if (!isShown.current) return;
    isShown.current = false;
    hiddenAt.current = performance.now();
    setIsVisible(false);
  }, []);

  const highlight = useMemo(() => ({ show, hide }), [show, hide]);

  return (
    <HoverHighlightContext.Provider value={highlight}>
      <div ref={listRef} className={cn("relative", className)} onPointerLeave={hide}>
        <motion.span
          aria-hidden
          className={cn("pointer-events-none absolute left-0 top-0", highlightClassName)}
          style={{ x, y, width, height }}
          initial={false}
          animate={{ opacity: isVisible ? 1 : 0 }}
          transition={{ duration: isVisible ? 0.12 : 0.15, ease: "easeOut" }}
        />
        {children}
      </div>
    </HoverHighlightContext.Provider>
  );
}

type SidebarContentProps = {
  brand: ReactNode;
  navigation: DashboardShellNavSection[];
  secondaryNavigation?: DashboardShellNavItem[] | undefined;
  footer?: ReactNode;
  activeItemId?: string | undefined;
  navigationLabel: string;
  onSelect?: (id: string) => void;
  onClose?: () => void;
  closeButtonRef?: Ref<HTMLButtonElement>;
};

const SidebarContent = memo(function SidebarContent({
  brand,
  navigation,
  secondaryNavigation,
  footer,
  activeItemId,
  navigationLabel,
  onSelect,
  onClose,
  closeButtonRef,
}: SidebarContentProps) {
  // Each sidebar instance (docked and drawer) needs its own pill, or the pill would jump between them.
  const pillId = useId();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-(--obsidian-dashboard-shell-border) bg-(--obsidian-dashboard-shell-panel) px-2">
        <div className="min-w-0 flex-1">{brand}</div>
        {onClose && (
          <DashboardButton
            ref={closeButtonRef}
            variant="ghost"
            size="icon"
            aria-label="Close navigation"
            onClick={onClose}
          >
            <X aria-hidden />
          </DashboardButton>
        )}
      </div>

      <motion.nav
        layoutScroll
        aria-label={navigationLabel}
        className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
      >
        <HoverHighlightList>
          {navigation.map((section, index) => (
            <NavSection
              key={section.id}
              title={section.title}
              action={section.action}
              items={section.items}
              activeItemId={activeItemId}
              pillId={pillId}
              onSelect={onSelect}
              className={
                index < navigation.length - 1 ? "border-b border-(--obsidian-dashboard-shell-border)" : undefined
              }
            />
          ))}
        </HoverHighlightList>
      </motion.nav>

      {secondaryNavigation && secondaryNavigation.length > 0 && (
        <HoverHighlightList className="shrink-0 border-t border-(--obsidian-dashboard-shell-border)">
          <NavSection
            items={secondaryNavigation}
            activeItemId={activeItemId}
            pillId={pillId}
            onSelect={onSelect}
            isQuiet
          />
        </HoverHighlightList>
      )}

      {footer && (
        <div className="shrink-0 border-t border-(--obsidian-dashboard-shell-border) bg-(--obsidian-dashboard-shell-panel) p-2">
          {footer}
        </div>
      )}
    </div>
  );
});

type NavSectionProps = {
  title?: string | undefined;
  action?: ReactNode;
  items: DashboardShellNavItem[];
  activeItemId?: string | undefined;
  pillId: string;
  onSelect?: ((id: string) => void) | undefined;
  isQuiet?: boolean;
  className?: string | undefined;
};

function NavSection({
  title,
  action,
  items,
  activeItemId,
  pillId,
  onSelect,
  isQuiet = false,
  className,
}: NavSectionProps) {
  const titleId = useId();

  return (
    <div className={cn("flex flex-col gap-0.5 p-2", className)}>
      {title && (
        <div className="flex h-6 items-center justify-between pl-2 pr-1">
          <span id={titleId} className="text-2xs font-medium text-(--obsidian-dashboard-shell-text-subtle)">
            {title}
          </span>
          {action}
        </div>
      )}
      <ul aria-labelledby={title ? titleId : undefined} className="flex flex-col gap-px">
        {items.map((item) => (
          <NavItem
            key={item.id}
            item={item}
            isActive={item.id === activeItemId}
            isQuiet={isQuiet}
            pillId={pillId}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  );
}

type NavItemProps = {
  item: DashboardShellNavItem;
  isActive: boolean;
  isQuiet: boolean;
  pillId: string;
  onSelect?: ((id: string) => void) | undefined;
};

function NavItem({ item, isActive, isQuiet, pillId, onSelect }: NavItemProps) {
  const highlight = useContext(HoverHighlightContext);
  const linkComponent = useContext(ShellLinkContext);
  const reduceMotion = useReducedMotion();
  const Icon = item.icon;

  const shared = {
    "data-active": isActive,
    "aria-current": isActive ? ("page" as const) : undefined,
    "data-obj": item.preview,
    "data-shortcut": item.shortcut,
    onClick: () => onSelect?.(item.id),
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") highlight?.show(event.currentTarget);
    },
    className: cn(
      "group relative flex h-7 w-full cursor-pointer select-none items-center gap-2 rounded-md px-2 text-sm font-medium leading-none outline-none pointer-coarse:h-10",
      "transition-colors duration-100 hover:text-(--obsidian-dashboard-shell-foreground) focus-visible:ring-2 focus-visible:ring-(--obsidian-dashboard-shell-ring) data-[active=true]:text-(--obsidian-dashboard-shell-foreground)",
      isQuiet ? "text-(--obsidian-dashboard-shell-text-subtle)" : "text-(--obsidian-dashboard-shell-text-muted)",
    ),
  };

  const content = (
    <>
      {isActive && (
        <motion.span
          layoutId={pillId}
          aria-hidden
          className="absolute inset-0 rounded-md bg-(--obsidian-dashboard-shell-muted)"
          transition={skipsMotion(!!reduceMotion) ? { duration: 0 } : PILL_SPRING}
        />
      )}
      {item.mark ? (
        <span className="relative flex size-4 shrink-0 items-center justify-center">{item.mark}</span>
      ) : Icon ? (
        <Icon aria-hidden className="relative size-4 shrink-0 text-(--obsidian-dashboard-shell-icon)" />
      ) : item.color ? (
        <span aria-hidden className="relative flex size-4 shrink-0 items-center justify-center">
          <span className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
        </span>
      ) : null}
      <span className="relative min-w-0 flex-1 truncate py-1 text-left">{item.label}</span>
      {item.indicator && <span className="relative flex shrink-0 items-center">{item.indicator}</span>}
      {item.count !== undefined && item.count > 0 && (
        <span className="relative shrink-0 text-2xs font-normal leading-none tabular-nums text-(--obsidian-dashboard-shell-text-subtle)">
          {item.count > 999 ? "999+" : item.count}
        </span>
      )}
    </>
  );

  return (
    <li>
      {item.href ? (
        // The link component comes from the app, usually next/link, and keeps its identity between renders.
        createElement(linkComponent, { href: item.href, ...shared }, content)
      ) : (
        <button type="button" {...shared}>
          {content}
        </button>
      )}
    </li>
  );
}

type ShellTabProps = { item: DashboardShellTab; isActive: boolean; pillId: string };

function ShellTab({ item, isActive, pillId }: ShellTabProps) {
  const highlight = useContext(HoverHighlightContext);
  const reduceMotion = useReducedMotion();
  const trigger = useRef<HTMLButtonElement>(null);
  // On a phone the tabs are wider than the screen. The open one must be in sight.
  useEffect(() => {
    if (isActive) trigger.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [isActive]);

  return (
    <TabsPrimitive.Trigger
      ref={trigger}
      value={item.value}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") highlight?.show(event.currentTarget);
      }}
      className="group relative flex h-7 shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs leading-none pointer-coarse:h-10 text-(--obsidian-dashboard-shell-text-subtle) outline-none transition-colors duration-100 hover:text-(--obsidian-dashboard-shell-foreground) focus-visible:ring-2 focus-visible:ring-(--obsidian-dashboard-shell-ring) data-[state=active]:text-(--obsidian-dashboard-shell-foreground)"
    >
      {isActive && (
        <motion.span
          layoutId={pillId}
          aria-hidden
          className="absolute inset-0 rounded-md bg-(--obsidian-dashboard-shell-muted)"
          transition={skipsMotion(!!reduceMotion) ? { duration: 0 } : PILL_SPRING}
        />
      )}
      {/* The hidden bold copy reserves the active width so the row never shifts. */}
      <span className="relative grid">
        <span aria-hidden className="invisible col-start-1 row-start-1 font-medium">
          {item.label}
        </span>
        <span className="col-start-1 row-start-1 group-data-[state=active]:font-medium">{item.label}</span>
      </span>
      {item.count !== undefined && item.count > 0 && (
        <span className="relative text-2xs tabular-nums text-subtle">{item.count}</span>
      )}
    </TabsPrimitive.Trigger>
  );
}
