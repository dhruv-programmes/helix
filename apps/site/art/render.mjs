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
/** Where the title of a card continues on the next line. */
const CARD_BREAKS = {
  "self-hosting": / own/,
  widget: / that| what/g,
  runner: / on a| you/g,
  evidence: / a claim/,
  mcp: / your coding/,
  decisions: / built/,
};
const CARDS = [
  { name: "home", view: "sweep", title: "Your agent says it is\nfixed. HELIX checks.", at: "low" },
  { name: DOCS_INDEX.image, view: "tower", title: DOCS_INDEX.card },
  ...DOCS.map(({ image, card }, i) => ({
    name: image,
    view: ["near", "rise", "tunnel", "column", "tower", "sweep"][i],
    title: card.replace(CARD_BREAKS[image] ?? "", (space) => space.replace(" ", "\n")),
    at: ["low", "high", "high", "", "", "low"][i],
  })),
  { name: "social", view: "sweep", title: "Your agent says it is\nfixed. HELIX checks.", at: "low", size: [1280, 640] },
];

/** On a card the words need more room than on the page. */
const CARD_SHIFT = {
  sweep: { shift: "0,0.11" },
  tower: { shift: "0.53,0" },
  near: { shift: "-0.13,0.25" },
};

// The usual 8 by 8 pattern that turns shades into dots.
const BAYER = [0, 1, 2].reduce(
  (m) => [
    ...m.map((row) => [...row.map((v) => 4 * v), ...row.map((v) => 4 * v + 2)]),
    ...m.map((row) => [...row.map((v) => 4 * v + 3), ...row.map((v) => 4 * v + 1)]),
  ],
  [[0]],
);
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
  if (wanted("hero")) {
    const file = path("../public/art/hero.webp");
    await sharp(await draw(2000, 1050, 420, VIEWS.sweep))
      .webp({ quality: 80, effort: 6 })
      .toFile(file);
    await report(file);
  }
  if (wanted("strand"))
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
      const file = path(`../public/art/strand-${level}.webp`);
      await sharp(await draw(640, 1160, 420, { ...view, proven: level - 1 }))
        .webp({ quality: 78, effort: 6 })
        .toFile(file);
      await report(file);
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
