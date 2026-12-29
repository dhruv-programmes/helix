import type { ObjectRef } from "@helix/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { Kbd } from "@/components/ui/basics.tsx";
import { parseRef } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { AuthorCard } from "./author.tsx";
import { PreviewCard } from "./cards.tsx";

/**
 * Previews and tooltips for the whole application, from one set of listeners. An element opts in with
 *   data-obj="issue:iss_…"   an object's preview card
 *   data-card="author"       the card of the person who built HELIX
 *   data-tip="Assign"        a short label, with data-shortcut="a" for its keys
 * and a narrow list with data-preview-side="right" has its cards beside it, so they do not cover the next rows,
 * so a list of ten thousand rows carries no per-row components or handlers for it.
 */
const FIRST_DELAY = 110;
const TIP_DELAY = 350;
/** After one closes, the next opens at once: the person is already reading previews. */
const WARM_MS = 350;
const LEAVE_MS = 90;
/** How long a pointer heading for the card may cross other rows without switching to them. */
const CORRIDOR_MS = 220;
const FOCUS_DELAY = 450;
const LONG_PRESS = 420;
const GAP = 7;
const WITH_CARD = "[data-obj], [data-card]";
const WITH_ANY = `${WITH_CARD}, [data-tip]`;

interface Anchor {
  element: HTMLElement;
  /** Where the pointer was, so a card on a wide row opens near it. Null when opened by keyboard. */
  x: number | null;
}
type Open = (
  | { kind: "object"; ref: ObjectRef }
  | { kind: "author" }
  | { kind: "tip"; text: string; shortcut: string | null }
) &
  Anchor & { touch?: boolean };
const useHover = create<{ open: Open | null }>()(() => ({ open: null }));
export const closePreview = () => useHover.setState((state) => (state.open ? { open: null } : state));

function describe(element: HTMLElement, x: number | null): Open | null {
  const ref = parseRef(element.dataset.obj);
  if (ref) return { kind: "object", ref, element, x };
  if (element.dataset.card === "author") return { kind: "author", element, x };
  const text = element.dataset.tip;
  return text ? { kind: "tip", text, shortcut: element.dataset.shortcut || null, element, x } : null;
}

export function HoverLayer() {
  const open = useHover((state) => state.open);
  const card = useRef<HTMLDivElement>(null);
  const [mounted] = useState(() => typeof document !== "undefined");

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closedAt = 0;
    let last = { x: 0, y: 0 };
    let candidate: HTMLElement | null = null;

    const show = (next: Open | null) => {
      clearTimeout(timer);
      candidate = null;
      if (!next?.element.isConnected) return;
      useHover.setState({ open: next });
    };
    const hide = () => {
      clearTimeout(timer);
      candidate = null;
      if (!useHover.getState().open) return;
      closedAt = performance.now();
      closePreview();
    };
    /** Is the pointer travelling towards the open card? Compares the distance now with a moment ago. */
    const headingForCard = (x: number, y: number) => {
      const box = card.current?.getBoundingClientRect();
      if (!box || useHover.getState().open?.kind === "tip") return false;
      const distance = (px: number, py: number) =>
        Math.hypot(Math.max(box.left - px, 0, px - box.right), Math.max(box.top - py, 0, py - box.bottom));
      return distance(x, y) < distance(last.x, last.y) - 0.5;
    };

    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
      if (card.current?.contains(event.target)) {
        clearTimeout(timer);
        candidate = null;
        return;
      }
      const element = event.target.closest<HTMLElement>(WITH_ANY);
      const { open: current } = useHover.getState();
      if (element && element === current?.element) {
        clearTimeout(timer);
        candidate = null;
        return;
      }
      if (element && element === candidate) return;
      clearTimeout(timer);
      candidate = element;
      const towards = headingForCard(event.clientX, event.clientY);
      if (!element) {
        if (current) timer = setTimeout(hide, towards ? CORRIDOR_MS : LEAVE_MS);
        return;
      }
      const next = describe(element, event.clientX);
      if (!next) return;
      const warm = current?.kind === next.kind || performance.now() - closedAt < WARM_MS;
      if (current && !towards && current.kind !== next.kind) hide();
      candidate = element;
      timer = setTimeout(
        () => show(next),
        towards ? CORRIDOR_MS : warm ? 40 : next.kind === "tip" ? TIP_DELAY : FIRST_DELAY,
      );
    };
    let moves = 0;
    const onMove = (event: PointerEvent) => {
      // Sampling every few events gives a direction instead of jitter.
      if (++moves % 4 === 0) last = { x: event.clientX, y: event.clientY };
    };
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || card.current?.contains(event.target)) return;
      if (document.documentElement.dataset.input !== "keyboard" || !event.target.matches(":focus-visible")) return;
      const element = event.target.closest<HTMLElement>(WITH_ANY);
      clearTimeout(timer);
      if (!element) return hide();
      timer = setTimeout(() => show(describe(element, null)), FOCUS_DELAY);
    };
    const onKey = (event: KeyboardEvent) => {
      const { open: current } = useHover.getState();
      if (event.key === "Escape" && current && current.kind !== "tip") event.preventDefault();
      if (!card.current?.contains(document.activeElement) || event.key === "Escape") hide();
    };
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && card.current?.contains(event.target)) return;
      hide();
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && card.current?.contains(event.target)) return;
      hide();
    };

    // Touch: press and hold.
    let press: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    const onTouchStart = (event: TouchEvent) => {
      held = false;
      const element = event.target instanceof Element ? event.target.closest<HTMLElement>(WITH_CARD) : null;
      if (!element) return;
      press = setTimeout(() => {
        const next = describe(element, null);
        if (!next) return;
        held = true;
        useHover.setState({ open: { ...next, touch: true } });
      }, LONG_PRESS);
    };
    const onTouchEnd = () => clearTimeout(press);
    const onClick = (event: MouseEvent) => {
      if (!held) return;
      held = false;
      event.preventDefault();
      event.stopPropagation();
    };

    const passive = { passive: true, capture: true } as const;
    document.addEventListener("pointerover", onOver, passive);
    document.addEventListener("pointermove", onMove, passive);
    document.addEventListener("pointerdown", onDown, passive);
    document.addEventListener("scroll", onScroll, passive);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("touchstart", onTouchStart, passive);
    document.addEventListener("touchmove", onTouchEnd, passive);
    document.addEventListener("touchend", onTouchEnd, passive);
    document.addEventListener("click", onClick, { capture: true });
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      clearTimeout(press);
      document.removeEventListener("pointerover", onOver, passive);
      document.removeEventListener("pointermove", onMove, passive);
      document.removeEventListener("pointerdown", onDown, passive);
      document.removeEventListener("scroll", onScroll, passive);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey, { capture: true });
      document.removeEventListener("touchstart", onTouchStart, passive);
      document.removeEventListener("touchmove", onTouchEnd, passive);
      document.removeEventListener("touchend", onTouchEnd, passive);
      document.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!mounted || !open) return null;
  return createPortal(<Surface key={keyOf(open)} open={open} cardRef={card} />, document.body);
}

const keyOf = (open: Open) =>
  open.kind === "object" ? `${open.ref.type}:${open.ref.id}` : open.kind === "tip" ? open.text : open.kind;

function Surface({ open, cardRef }: { open: Open; cardRef: React.RefObject<HTMLDivElement | null> }) {
  const isCard = open.kind !== "tip";
  // Placed before paint, and again if the content changes size, so it never jumps under the pointer.
  useLayoutEffect(() => {
    const element = cardRef.current;
    if (!element || open.touch) return;
    let above: boolean | null = null;
    const place = () => {
      const anchor = open.element.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = element;
      const list = isCard && open.element.closest("[data-preview-side=right]")?.getBoundingClientRect();
      if (list && list.right + GAP + width + 8 <= window.innerWidth) {
        const top = Math.max(8, Math.min(anchor.top - 8, window.innerHeight - height - 8));
        element.style.translate = `${Math.round(list.right + GAP)}px ${Math.round(top)}px`;
        element.style.transformOrigin = `0 ${Math.round(anchor.top + anchor.height / 2 - top)}px`;
        element.style.visibility = "visible";
        return;
      }
      const below = window.innerHeight - anchor.bottom - GAP - 8;
      // The side is chosen once. A card that grows does not hop to the other side of its row.
      above ??= height > below && anchor.top > below;
      const start = isCard
        ? open.x === null
          ? anchor.left
          : Math.max(anchor.left, Math.min(open.x - 28, anchor.right - 60))
        : anchor.left + anchor.width / 2 - width / 2;
      const left = Math.round(Math.max(8, Math.min(start, window.innerWidth - width - 8)));
      const top = Math.round(
        above ? Math.max(8, anchor.top - GAP - height) : Math.min(anchor.bottom + GAP, window.innerHeight - height - 8),
      );
      element.style.translate = `${left}px ${top}px`;
      element.style.transformOrigin = `${Math.max(12, (open.x ?? anchor.left + 20) - left)}px ${above ? "100%" : "0"}`;
      element.style.visibility = "visible";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, isCard, cardRef]);

  if (open.kind === "tip")
    return (
      <div
        ref={cardRef}
        role="tooltip"
        data-layer=""
        style={{ visibility: "hidden" }}
        className="pointer-events-none fixed left-0 top-0 z-[65] flex max-w-72 animate-fade-in items-center gap-2 rounded-md bg-raised px-2 py-1 text-xs shadow-layer"
      >
        {open.text}
        {open.shortcut && <Kbd keys={open.shortcut} />}
      </div>
    );
  return (
    <div
      ref={cardRef}
      role="tooltip"
      data-layer=""
      style={open.touch ? undefined : { visibility: "hidden" }}
      className={cn(
        "obsidian-dashboard-shell-layer fixed z-[65] overflow-hidden rounded-xl bg-raised text-sm shadow-layer animate-layer-in",
        open.touch
          ? "inset-x-2 bottom-2 max-h-[70vh] overflow-y-auto"
          : "left-0 top-0 max-h-[min(440px,calc(100vh-16px))]",
        !open.touch && (open.kind === "author" ? "w-[312px]" : "w-[340px]"),
      )}
    >
      {open.kind === "author" ? <AuthorCard /> : <PreviewCard target={open.ref} />}
    </div>
  );
}
