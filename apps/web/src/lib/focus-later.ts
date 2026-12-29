let waiting = 0;

/**
 * Focuses something that is on the page only after the next frame, such as a row a list has yet to scroll to. By then
 * the next key may have opened a menu or a dialog, or put the caret in a field. Whatever took the keyboard keeps it:
 * otherwise a menu stays open that no key reaches. `find` always runs, so it can also scroll. A later call replaces an
 * earlier one.
 */
export function focusLater(find: () => HTMLElement | null | undefined): void {
  const before = document.activeElement;
  cancelAnimationFrame(waiting);
  waiting = requestAnimationFrame(() => {
    const element = find();
    if (!element) return;
    const { activeElement: now } = document;
    // The row that had the focus can be gone, and then nothing has it.
    const isFree = now === before || now === null || now === document.body;
    const modal = document.querySelector("[aria-modal=true]");
    if (isFree && (!modal || modal.contains(element))) element.focus({ preventScroll: true });
  });
}
