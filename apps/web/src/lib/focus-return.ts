const LAYER = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";
/**
 * Something that had the focus, and the layer it was in. Null where someone left everything, by clicking an empty place.
 * Weak, because a row that is remembered would keep the whole page it was on in memory.
 */
type Stop = { element: WeakRef<HTMLElement>; layer: WeakRef<Element> | null } | null;
let trail: Stop[] = [];
const note = (stop: Stop) => {
  trail = [...trail.slice(-11), stop];
};

if (typeof document !== "undefined") {
  document.addEventListener("focusin", ({ target }) => {
    if (!(target instanceof HTMLElement)) return;
    const layer = target.closest(LAYER);
    note({ element: new WeakRef(target), layer: layer && new WeakRef(layer) });
  });
  document.addEventListener("focusout", ({ target, relatedTarget }) => {
    // A menu that is closing loses the focus too, and is still on the page while it fades out.
    if (relatedTarget || (target as Element).closest(LAYER)) return;
    // What was removed from the page lost the focus without anyone leaving it, and so does a window in the background.
    queueMicrotask(() => {
      if (document.activeElement === document.body && (target as Element).isConnected) note(null);
    });
  });
}

/**
 * The text editor takes the place of the plain field that stood in for it while it loaded. Going back to that field
 * means going to the editor from now on. Says whether someone had been in the field.
 */
export function takePlace(old: HTMLElement, next: HTMLElement): boolean {
  let wasThere = false;
  trail = trail.map((stop) => {
    if (stop?.element.deref() !== old) return stop;
    wasThere = true;
    return { ...stop, element: new WeakRef(next) } as Stop;
  });
  return wasThere;
}

/**
 * Puts the focus back where it was before a layer opened: in the comment someone was writing, on the row they were at.
 * Without it the next keys go to the page, where most of them are commands. Call it when the layer has closed. `layer`
 * is the one that closes, if it is still on the page while it fades out. Does nothing when something else has taken the
 * focus by then, such as a dialog the layer opened.
 */
export function returnFocus(layer: Element | null = null): void {
  const { activeElement: now } = document;
  if (now && now !== document.body && !layer?.contains(now)) return;
  for (const stop of trail.toReversed()) {
    if (!stop) return;
    const element = stop.element.deref();
    if (element && layer?.contains(element)) continue;
    if (stop.layer) {
      const within = stop.layer.deref();
      const isOpen = within?.isConnected && within.getAttribute("data-state") !== "closed";
      if (!isOpen || !element?.isConnected) continue;
    }
    // The row can be gone, for example because it was just closed. The list has moved its cursor on.
    const place = element?.isConnected
      ? element
      : document.querySelector<HTMLElement>("[data-cursor=true] [data-row-link]");
    // A browser puts the caret at the start of a text editor, and the editor corrects that a moment later. What is
    // typed in between would land in the wrong place, so the editor is asked to do both at once.
    const { editor } = (place ?? {}) as { editor?: { view: { focus: () => void } } };
    if (editor) editor.view.focus();
    else place?.focus({ preventScroll: true });
    return;
  }
}
