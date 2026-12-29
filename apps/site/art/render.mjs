// Draws the pictures of the site with the graphics card of this machine, and the cards that links to it show.
//
//   pnpm --filter @helix/site art                 everything, a few minutes
//   pnpm --filter @helix/site art home strand     only these
//
// The results are kept in public/, so building the site needs neither a browser nor a graphics card.
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { BAYER } from "../src/dither.mjs";
import { DOCS, DOCS_INDEX } from "../src/pages.mjs";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const require = createRequire(import.meta.url);
const QUALITY = process.env.DRAFT ? 0.08 : 1;

/** Cameras. Each leaves room for words where its card or page puts them. */
const VIEWS = {
  sweep: { eye: "3.2,2.2,5.6", target: "-0.9,-0.35,0", roll: -0.62, zoom: 1.35, focus: 6.6 },
  tower: { eye: "0,0.3,7", target: "-1.6,0.2,0", roll: -1.2, zoom: 1.3, focus: 7, shift: "0.4,0" },
  tunnel: { eye: "-3.2,0.5,3.4", target: "1.6,0.9,0", roll: 0.2, zoom: 1.05, focus: 5, shift: "-0.08,-0.2" },
  near: {
    eye: "2.1,1.2,3.4",
    target: "-0.5,0.1,0",
    roll: -0.9,
    zoom: 1.05,
    focus: 3.2,
    aperture: 0.05,
    shift: "-0.04,0.2",
  },
  column: { eye: "0,-3,8.5", target: "0,2.35,0", roll: 1.5708, zoom: 1.7, focus: 9, shift: "0.92,0" },
  rise: { eye: "-2.4,2.6,5.4", target: "0.5,1.25,0", roll: 0.42, zoom: 1.25, focus: 6, shift: "-0.1,-0.16" },
};
/** Where the words go in each view, and which view a page has. Pages next to each other look different. */
const PLACES = { sweep: "low", near: "low", rise: "high", tunnel: "high", tower: "", column: "" };
const VIEW_OF = {
  "self-hosting": "near",
  widget: "rise",
  runner: "tunnel",
  evidence: "column",
  mcp: "tower",
  decisions: "sweep",
  "quick-start": "sweep",
  concepts: "tower",
  feedback: "rise",
  issues: "column",
  search: "near",
  "keyboard-shortcuts": "tunnel",
  "agent-runs": "sweep",
  automations: "near",
  github: "tunnel",
  webhooks: "tower",
  api: "column",
  configuration: "rise",
  roles: "tower",
  troubleshooting: "tunnel",
  changelog: "rise",
};
/** Two or three lines of about the same length, because a card has room for about twenty letters in a line. */
function breakTitle(title) {
  const words = title.split(" ");
  const count = title.length > 38 ? 3 : 2;
  let best = [title];
  const tryFrom = (lines, rest) => {
    if (lines.length === count - 1) {
      const all = [...lines, rest.join(" ")];
      if (Math.max(...all.map((line) => line.length)) < Math.max(...best.map((line) => line.length))) best = all;
      return;
    }
    for (let i = 1; i < rest.length; i++) tryFrom([...lines, rest.slice(0, i).join(" ")], rest.slice(i));
  };
  if (title.length > 14) tryFrom([], words);
  return best.join("\n");
}
const CARDS = [
  { name: "home", view: "sweep", title: "Your agent says it is\nfixed. HELIX checks." },
  { name: DOCS_INDEX.image, view: "tower", title: DOCS_INDEX.card },
  ...DOCS.map(({ image, card }) => ({ name: image, view: VIEW_OF[image], title: breakTitle(card) })),
  { name: "social", view: "sweep", title: "Your agent says it is\nfixed. HELIX checks.", size: [1280, 640] },
].map((card) => ({ ...card, at: PLACES[card.view] }));

/** On a card the words need more room than on the page. */
const CARD_SHIFT = {
  sweep: { shift: "0,0.11" },
  tower: { shift: "0.53,0" },
  near: { shift: "-0.13,0.25" },
};

const CELL = 10;
/** How far the ribbon has to stay away from the words. */
const CLEAR = 22;

/** Dots that thin out from the corners, behind the ribbon and away from the words. Fails if the ribbon touches a word. */
async function dither(art, words, name) {
  const { data, info } = await sharp(art).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const isGround = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return true;
    const i = (Math.round(y) * width + Math.round(x)) * channels;
    return data[i] < 24 && data[i + 1] < 24 && data[i + 2] < 30;
  };
  for (const { left, top, right, bottom } of words)
    for (let y = top - CLEAR; y <= bottom + CLEAR; y += 2)
      for (let x = left - CLEAR; x <= right + CLEAR; x += 2)
        if (!isGround(x, y))
          throw new Error(`${name}: the ribbon comes too close to the words at ${Math.round(x)}, ${Math.round(y)}`);
  const away = (x, y) =>
    Math.min(
      ...words.map(({ left, top, right, bottom }) =>
        Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)),
      ),
    );
  const circles = [];
  for (let row = 0; row * CELL < height; row++)
    for (let column = 0; column * CELL < width; column++) {
      const [x, y] = [column * CELL + CELL / 2, row * CELL + CELL / 2];
      const corner = Math.hypot(Math.min(x, width - x) / 1.5, Math.min(y, height - y));
      const shade = Math.max(0, 1 - corner / 210) ** 1.3 * Math.min(1, Math.max(0, away(x, y) - 14) / 70);
      if (shade <= (BAYER[row % 8][column % 8] + 0.5) / 64) continue;
      if (
        ![
          [0, 0],
          [5, 0],
          [-5, 0],
          [0, 5],
          [0, -5],
        ].every(([dx, dy]) => isGround(x + dx, y + dy))
      )
        continue;
      circles.push(`<circle cx="${x}" cy="${y}" r="2.1"/>`);
    }
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" fill="#8d8da3">${circles.join("")}</svg>`,
  );
}

const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);
await Promise.all(["art", "og"].map((folder) => mkdir(path(`../public/${folder}`), { recursive: true })));

const browser = await chromium.launch({
  channel: "msedge",
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
/** One traced picture as a PNG. */
async function draw(width, height, samples, view) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(String(error).slice(0, 800)));
  const query = new URLSearchParams({ width, height, samples: Math.max(8, Math.round(samples * QUALITY)), ...view });
  await page.goto(`${pathToFileURL(path("helix.html"))}?${query}`);
  await page.waitForFunction("window.done", null, { timeout: 300_000 });
  const png = await page.locator("canvas").screenshot({ type: "png" });
  await page.close();
  return png;
}
const report = async (file) => {
  const { size } = await sharp(file)
    .toBuffer({ resolveWithObject: true })
    .then((r) => r.info);
  console.log(`${file.split(/[\\/]public[\\/]/)[1]}  ${Math.round(size / 1024)} KB`);
};

try {
  // Once for a dark page and once for a light one.
  for (const [theme, day] of [
    ["dark", 0],
    ["light", 1],
  ]) {
    if (wanted("hero")) {
      const file = path(`../public/art/hero-${theme}.webp`);
      await sharp(await draw(2000, 1050, 420, { ...VIEWS.sweep, day }))
        .webp({ quality: 80, effort: 6 })
        .toFile(file);
      await report(file);
    }
    if (!wanted("strand")) continue;
    // One picture for each level that has been reached. The page shows them on top of each other.
    for (let level = 0; level <= 6; level++) {
      const view = {
        eye: "1.4375,-3,8.5",
        target: "1.4375,0,0",
        roll: 1.5708,
        zoom: 2.2,
        focus: 9,
        rungs: "0,5",
        half: 0.27,
      };
      const file = path(`../public/art/strand-${level}-${theme}.webp`);
      await sharp(await draw(640, 1160, 420, { ...view, day, proven: level - 1 }))
        .webp({ quality: 78, effort: 6 })
        .toFile(file);
      await report(file);
    }
  }

  const font = await readFile(
    require.resolve("@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2"),
    "base64",
  );
  const icon = (
    await sharp(path("../../web/public/icon-512.png")).resize(72, 72, { kernel: "lanczos3" }).png().toBuffer()
  ).toString("base64");
  const cache = new Map();
  for (const { name, view, title, at, size: [width, height] = [1200, 630] } of CARDS.filter((c) => wanted(c.name))) {
    const key = `${view} ${width}`;
    if (!cache.has(key)) cache.set(key, await draw(width, height, 700, { ...VIEWS[view], ...CARD_SHIFT[view] }));
    const art = cache.get(key);
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      @font-face { font-family: H; src: url(data:font/woff2;base64,${font}); font-weight: 100 900; }
      * { margin: 0; box-sizing: border-box; }
      body { width: ${width}px; height: ${height}px; color: #f4f4f6; font-family: H; position: relative; }
      .brand { position: absolute; left: 64px; top: 56px; display: flex; align-items: center; gap: 18px; font-size: 38px; font-weight: 600; letter-spacing: 0.01em; }
      h1 { position: absolute; left: 60px; bottom: 54px; font-size: ${title.length > 34 ? 72 : 84}px; line-height: 1.04; font-weight: 600; letter-spacing: -0.035em; white-space: pre; }
      .low h1 { left: auto; right: 56px; }
      .high .brand { left: 560px; }
      .high h1 { left: 556px; bottom: auto; top: 156px; }
    </style><body class="${at ?? ""}"><div class="brand"><img src="data:image/png;base64,${icon}" width="72" height="72">HELIX</div><h1>${title}</h1>`);
    await page.evaluate(() => document.fonts.ready);
    // A long line gets smaller until it keeps the same distance from the edge as everything else.
    await page.evaluate((width) => {
      const heading = document.querySelector("h1");
      for (let size = Number.parseFloat(getComputedStyle(heading).fontSize); size > 40; size--) {
        heading.style.fontSize = `${size}px`;
        const { left, right } = heading.getBoundingClientRect();
        if (left >= 50 && right <= width - 50) return;
      }
      throw new Error("The title does not fit on its card");
    }, width);
    const words = await page.evaluate(() =>
      [...document.querySelectorAll(".brand, h1")].map((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
      }),
    );
    const text = await page.screenshot({ omitBackground: true });
    await page.close();
    const dots = await dither(art, words, name);
    const file = path(`../public/og/${name}.jpg`);
    await sharp(art)
      .composite([{ input: dots }, { input: text }])
      .jpeg({ quality: 88, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toFile(file);
    await report(file);
  }
} finally {
  await browser.close();
}
