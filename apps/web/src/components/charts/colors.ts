/**
 * Fills for charts, mixed from the state tokens so that they follow the theme. The tokens themselves are tuned for
 * text; side by side as fills, good and bad are too close for people who see red and green alike. These steps were
 * checked for that in both themes (CVD distance at least 8, contrast with the surface at least 3:1).
 */
export const FILL = {
  good: "light-dark(color-mix(in oklab, var(--hx-good) 86%, white), color-mix(in oklab, var(--hx-good) 92%, var(--hx-surface)))",
  bad: "light-dark(color-mix(in oklab, var(--hx-bad) 90%, black), color-mix(in oklab, var(--hx-bad) 76%, var(--hx-surface)))",
  review: "light-dark(var(--hx-review), color-mix(in oklab, var(--hx-review) 92%, var(--hx-surface)))",
  warn: "light-dark(var(--hx-warn), color-mix(in oklab, var(--hx-warn) 88%, var(--hx-surface)))",
  /** For the series that is context, and for things that are neither good nor bad. */
  strong: "color-mix(in oklab, var(--hx-ink) 62%, var(--hx-surface))",
  quiet: "color-mix(in oklab, var(--hx-ink) 34%, var(--hx-surface))",
  faint: "color-mix(in oklab, var(--hx-ink) 17%, var(--hx-surface))",
} as const;

/** A colour as "rgb(…)", for drawing code that does not understand CSS variables or color-mix. */
export function resolveColor(css: string, element: HTMLElement): string {
  const probe = document.createElement("span");
  probe.style.color = css;
  element.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return computed;
  context.fillStyle = computed;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a = 255] = context.getImageData(0, 0, 1, 1).data;
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}
