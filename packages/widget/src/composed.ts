/**
 * The nearest match among an element and everything around it. Unlike `closest`, this continues from a shadow root
 * to the element it belongs to, so marking a component as private covers what it renders inside.
 */
export function closestComposed(element: Element | null, selector: string): Element | null {
  if (!element) return null;
  const { host = null } = element.getRootNode() as Partial<ShadowRoot>;
  return element.closest(selector) ?? closestComposed(host, selector);
}
