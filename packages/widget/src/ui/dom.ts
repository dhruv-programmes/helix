import { guard, type Report } from "../guard.ts";

type Handler = (event: never) => unknown;
export type Props = Record<string, string | number | boolean | null | undefined | Handler>;
export type Child = Node | string | null | false;

/**
 * Creates elements without innerHTML or style attributes, so the widget runs under a strict Content Security
 * Policy and Trusted Types. Every handler is guarded.
 */
export function createDom(report: Report) {
  return function h<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Props = {},
    ...children: Child[]
  ): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (typeof value === "function") element.addEventListener(name.slice(2), guard(report, value as () => unknown));
      else if (value === true) element.setAttribute(name, "");
      else if (value !== false && value != null) element.setAttribute(name, String(value));
    }
    for (const child of children) if (child) element.append(child);
    return element;
  };
}
export type H = ReturnType<typeof createDom>;

export const createButton = (h: H, props: Props, onclick: Handler, ...children: Child[]) =>
  h("button", { type: "button", onclick, ...props }, ...children);

const SVG = "http://www.w3.org/2000/svg";

/** A 20x20 outline icon. Always decorative: the control next to it carries the name. */
export function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  const shape = document.createElementNS(SVG, "path");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

export function addStyles(root: ShadowRoot, css: string, nonce?: string): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } catch {
    // Safari before 16.4 has no constructable stylesheets. A strict policy then needs the nonce.
    const style = document.createElement("style");
    if (nonce) style.nonce = nonce;
    style.textContent = css;
    root.append(style);
  }
}

const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex="0"]';

function isReachable(element: HTMLElement): boolean {
  if ((element as HTMLButtonElement).disabled || element.tabIndex < 0 || element.closest("[hidden]")) return false;
  // Inside closed <details> only its own summary can be reached.
  const closed = "details:not([open])";
  for (let box = element.closest(closed); box; box = box.parentElement?.closest(closed) ?? null) {
    if (element.parentElement !== box) return false;
  }
  // Tab stops once per radio group, at the selected option.
  return !(element instanceof HTMLInputElement && element.type === "radio" && !element.checked);
}

/** Keeps Tab inside `container`. Call it from the container's keydown handler. */
export function trapTab(container: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const stops = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isReachable);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return;
  const active = (container.getRootNode() as ShadowRoot).activeElement;
  const outside = !active || !container.contains(active);
  if (event.shiftKey ? active === first || outside : active === last || outside) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export const formatBytes = (bytes: number) => {
  const kilobytes = Math.ceil(bytes / 1024);
  const large = kilobytes >= 1024;
  return new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: large ? "megabyte" : "kilobyte",
    maximumFractionDigits: 1,
  }).format(large ? kilobytes / 1024 : kilobytes);
};
