// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Reads the real token file, so a colour that is changed there is checked here. */
const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const block = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`${selector} is not in tokens.css`);
  return Object.fromEntries(
    [...css.slice(at, css.indexOf("\n}", at)).matchAll(/(--hx-[\w-]+):\s*(#[0-9a-f]{6});/g)].map((match) => [
      match[1] as string,
      match[2] as string,
    ]),
  );
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

/** A colour drawn over another one, not fully opaque. */
const over = (hex: string, alpha: number, ground: string) =>
  `#${[1, 3, 5]
    .map((at) => {
      const [top, under] = [hex, ground].map((each) => Number.parseInt(each.slice(at, at + 2), 16)) as [number, number];
      return Math.round(top * alpha + under * (1 - alpha))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
/** How different two colours look, in OKLab. Below 0.02 nobody tells them apart. */
const distance = (a: string, b: string) => {
  const [p, q] = [a, b].map((hex) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }) as [number[], number[]];
  return Math.hypot(...p.map((value, i) => value - (q[i] as number)));
};

const light = block(":root");
const dark = block(":root.dark");
const themes: Record<string, Record<string, string>> = { light, dark };
for (const accent of ["teal"]) {
  themes[`light ${accent}`] = { ...light, ...block(`:root[data-accent="${accent}"]`) };
  themes[`dark ${accent}`] = { ...dark, ...block(`:root.dark[data-accent="${accent}"]`) };
}

it("every shadow can be part of a list of shadows", () => {
  // `box-shadow: a, none` is not valid, and the browser then drops the whole declaration.
  expect(css).not.toMatch(/-shadow[\w-]*:\s*none/);
});

const TEXT = ["ink", "muted", "subtle", "good", "warn", "bad", "info", "review", "agent"];
const SURFACES = ["canvas", "surface", "raised", "sunken"];
describe.each(Object.entries(themes))("%s theme", (_name, tokens) => {
  it.each(TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface] as const)))(
    "%s is readable on %s",
    (text, surface) => {
      expect(contrast(tokens[`--hx-${text}`] as string, tokens[`--hx-${surface}`] as string)).toBeGreaterThanOrEqual(
        4.5,
      );
    },
  );
  it("the choices of a segmented control are readable on their darker ground", () => {
    const parts = readFileSync(
      new URL("../src/components/obsidian/analytics/analytics-dashboard.css", import.meta.url),
      "utf8",
    );
    const colour = /\.seg-btn \{[^}]*[^-]color: var\((--hx-[\w-]+)\)/.exec(parts)?.[1] as string;
    const count = /\.seg-count \{[^}]*[^-]color: var\((--hx-[\w-]+)\)/.exec(parts)?.[1] as string;
    const ground = over(tokens["--hx-ink"] as string, 0.045, tokens["--hx-raised"] as string);
    expect(contrast(tokens[colour] as string, ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens[count] as string, over(tokens["--hx-ink"] as string, 0.07, ground))).toBeGreaterThanOrEqual(
      4.5,
    );
  });
  it("the accent does not look like a state that wants attention", () => {
    for (const state of ["good", "warn", "bad", "review"])
      expect(distance(tokens["--hx-agent"] as string, tokens[`--hx-${state}`] as string), state).toBeGreaterThan(0.06);
  });
  it("text on filled buttons is readable", () => {
    expect(contrast(tokens["--hx-agent-ink"] as string, tokens["--hx-agent"] as string)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["--hx-invert"] as string, tokens["--hx-ink"] as string)).toBeGreaterThanOrEqual(7);
  });
});
