// Makes every size of the HELIX icon, and of the picture on its author's card, from the artwork in brand/. Run it after the artwork changes:
// pnpm --filter @helix/web icons
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** The tile alone, square. The artwork has a wide margin with faint specks in it, which would shrink the icon. */
async function tile(theme) {
  const { data, info } = await sharp(path(`../../brand/helix-icon-transparent-${theme}.png`))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let [left, top, right, bottom] = [info.width, info.height, 0, 0];
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const alpha = (y * info.width + x) * 4 + 3;
      if (data[alpha] <= 8) {
        data[alpha] = 0;
        continue;
      }
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  const [width, height] = [right - left + 1, bottom - top + 1];
  const side = Math.max(width, height);
  const [x, y] = [Math.floor((side - width) / 2), Math.floor((side - height) / 2)];
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extract({ left, top, width, height })
    .extend({ left: x, right: side - width - x, top: y, bottom: side - height - y, background: CLEAR })
    .png()
    .toBuffer();
}

/** An .ico file is a short table of contents followed by ordinary PNG files. */
function ico(images) {
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  for (const [i, { size, png }] of images.entries()) {
    const at = 6 + i * 16;
    head.writeUInt8(size, at);
    head.writeUInt8(size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  }
  return Buffer.concat([head, ...images.map(({ png }) => png)]);
}

const [dark, light] = await Promise.all([tile("dark"), tile("light")]);
const at = (source, size) => sharp(source).resize(size, size, { kernel: "lanczos3" });
const png = (source, size) => at(source, size).png({ compressionLevel: 9 }).toBuffer();

// Inside HELIX the icon follows the theme. A browser that shrinks a larger picture blurs the ribbon, so there is a
// lossless one for the exact number of pixels of each size below, on each common screen scaling. All of the sizes are
// multiples of four, which keeps them whole pixels at 125, 150 and 175 percent.
const SIZES = [20, 32, 48, 72];
const DENSITIES = [1, 1.25, 1.5, 1.75, 2, 3];
const assets = path("src/assets/mark");
await mkdir(assets, { recursive: true });
const widths = [...new Set(SIZES.flatMap((size) => DENSITIES.map((density) => size * density)))];
for (const [theme, source] of Object.entries({ light, dark }))
  await Promise.all(
    widths.map((width) =>
      at(source, width).webp({ lossless: true, effort: 6 }).toFile(`${assets}/${theme}-${width}.webp`),
    ),
  );
const AUTHOR = 56;
const author = path("../../brand/dhruv-programmes.png");
await Promise.all(
  DENSITIES.map((density) =>
    at(author, AUTHOR * density)
      .webp({ quality: 95, effort: 6 })
      .toFile(`${assets}/author-${AUTHOR * density}.webp`),
  ),
);
// Each picture serves every scaling above the previous one: browsers zoom to values in between. These are media
// queries because Turbopack does not follow addresses inside image-set().
const picture = (selector, file) => `${selector} {\n  background-image: url("./mark/${file}.webp");\n}\n`;
const pictures = (density) =>
  [
    ...SIZES.flatMap((size) => [
      picture(`.hx-mark-${size}`, `light-${size * density}`),
      picture(`.dark .hx-mark-${size}`, `dark-${size * density}`),
    ]),
    picture(".hx-author", `author-${AUTHOR * density}`),
  ].join("");
const box = (selector, size) =>
  `${selector} {\n  width: ${size}px;\n  height: ${size}px;\n  background: center / 100% 100% no-repeat;\n}\n`;
await writeFile(
  path("src/assets/mark.css"),
  `/* Written by icons.mjs. */\n${SIZES.map((size) => box(`.hx-mark-${size}`, size)).join("")}${box(".hx-author", AUTHOR)}${DENSITIES.map(
    (density, i) =>
      i === 0
        ? pictures(density)
        : `@media (min-resolution: ${DENSITIES[i - 1] + 0.01}dppx) {\n${pictures(density).replace(/^(?=.)/gm, "  ")}}\n`,
  ).join("")}`,
);

// Last, because a development server that is running still shows the old ones until it reads the new style sheet.
const wanted = new Set([
  ...widths.flatMap((width) => [`light-${width}.webp`, `dark-${width}.webp`]),
  ...DENSITIES.map((density) => `author-${AUTHOR * density}.webp`),
]);
for (const file of await readdir(assets)) if (!wanted.has(file)) await rm(`${assets}/${file}`);

// Browser tabs and home screens can be any colour. The dark icon stands out on all of them, even at 16 pixels.
await writeFile(
  path("public/favicon.ico"),
  ico(await Promise.all([16, 20, 24, 28, 32, 48, 64].map(async (size) => ({ size, png: await png(dark, size) })))),
);
for (const size of [192, 512]) await writeFile(path(`public/icon-${size}.png`), await png(dark, size));
// Phones cut their own corners and paint what is transparent black, so this one is filled to the edge.
await sharp(await png(dark, 200))
  .flatten({ background: "#14131b" })
  .extract({ left: 10, top: 10, width: 180, height: 180 })
  .png({ compressionLevel: 9 })
  .toFile(path("public/apple-touch-icon.png"));
