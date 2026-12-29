// Reads the built site the way a crawler does.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { BASE } from "../src/layout.mjs";
import { DOCS, DOCS_INDEX, HOME, INDEXNOW_KEY, SITE_URL } from "../src/pages.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const read = (file) => readFile(join(dist, file), "utf8");
const LISTED = [HOME, DOCS_INDEX, ...DOCS];
const html = new Map(
  await Promise.all(
    [...LISTED.map((page) => `${page.path}index.html`), "404.html"].map(async (file) => [file, await read(file)]),
  ),
);
const meta = (text, name) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(text)?.[1];

/** The file an address of the site leads to, or null for one elsewhere. */
const fileOf = (address) => {
  const url = new URL(address, SITE_URL);
  if (!url.href.startsWith(SITE_URL)) return null;
  const path = decodeURIComponent(url.pathname.slice(BASE.length));
  return { file: path === "" || path.endsWith("/") ? `${path}index.html` : path, hash: url.hash.slice(1) };
};

test("every page says what it is, in its own words and within what a search result shows", () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const page of LISTED) {
    const text = html.get(`${page.path}index.html`);
    const title = /<title>([^<]+)<\/title>/.exec(text)[1];
    const description = meta(text, "description");
    assert.ok(title.length <= 65, `${title} is ${title.length} characters`);
    assert.ok(
      description.length >= 70 && description.length <= 160,
      `${page.path} description is ${description.length} characters`,
    );
    assert.equal(text.match(/<h1[ >]/g).length, 1, `${page.path} has one main heading`);
    assert.ok(text.includes(`<link rel="canonical" href="${SITE_URL}${page.path}">`));
    titles.add(title);
    descriptions.add(description);
  }
  assert.equal(titles.size, LISTED.length);
  assert.equal(descriptions.size, LISTED.length);
});

test("every link and file on the site leads somewhere", () => {
  const broken = [];
  for (const [file, text] of html)
    for (const [, address] of text.matchAll(/ (?:href|src)="([^"]+)"/g)) {
      const target = fileOf(
        address.startsWith("#") ? `${SITE_URL}${file.replace(/index\.html$/, "")}${address}` : address,
      );
      if (!target) continue;
      if (!existsSync(join(dist, target.file))) broken.push(`${file}: ${address}`);
      else if (target.hash && target.file.endsWith(".html") && !html.get(target.file)?.includes(`id="${target.hash}"`))
        broken.push(`${file}: ${address} has no such part`);
    }
  assert.deepEqual(broken, []);
});

test("the card of every page has the size networks ask for and a text of its own", async () => {
  for (const page of LISTED) {
    const text = html.get(`${page.path}index.html`);
    const file = join(dist, fileOf(meta(text, "og:image")).file);
    const { width, height } = await sharp(file).metadata();
    assert.deepEqual([width, height], [1200, 630]);
    assert.ok((await stat(file)).size < 600 * 1024, `${file} is too large for some messengers`);
    assert.ok(meta(text, "og:image:alt"));
    assert.equal(meta(text, "twitter:card"), "summary_large_image");
  }
});

test("structured data parses and claims no ratings", () => {
  for (const [file, text] of html) {
    const data = JSON.parse(/<script type="application\/ld\+json">(.+?)<\/script>/s.exec(text)[1]);
    assert.equal(data["@context"], "https://schema.org");
    assert.ok(!/aggregateRating|"review"/.test(JSON.stringify(data)), file);
  }
  const home = JSON.parse(/<script type="application\/ld\+json">(.+?)<\/script>/s.exec(html.get("index.html"))[1]);
  const app = home["@graph"].find((node) => node["@type"] === "SoftwareApplication");
  assert.deepEqual([app.name, app.offers.price], ["HELIX", 0]);
});

test("agents find a list of everything, and every page as Markdown", async () => {
  const llms = await read("llms.txt");
  assert.match(llms, /^# HELIX\n\n> .+\n\nBase URL: https?:\/\/\S+\/\n/);
  for (const [, address] of llms.matchAll(/^- \[[^\]]+\]\(([^)]+)\)/gm)) {
    const target = fileOf(address);
    if (target) assert.ok(existsSync(join(dist, target.file)), address);
  }
  for (const page of LISTED) assert.match(await read(`${page.path}index.md`), /^# /);
  const everything = await read("llms-full.txt");
  for (const page of DOCS) assert.ok(everything.includes(`Source: ${SITE_URL}${page.path}`));
});

test("the sitemap lists exactly the pages that want to be found", async () => {
  const sitemap = await read("sitemap.xml");
  assert.deepEqual(
    [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url),
    LISTED.map((page) => SITE_URL + page.path),
  );
  assert.ok((await read("robots.txt")).includes(`Sitemap: ${SITE_URL}sitemap.xml`));
  assert.equal(await read(`${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
  assert.equal(meta(html.get("404.html"), "robots"), "noindex");
});

test("a first visit stays small", async () => {
  const files = await readdir(dist);
  const size = async (file) => (await stat(join(dist, file))).size;
  const first = await Promise.all(
    [
      "index.html",
      ...files.filter((file) => /^site\..*\.(css|js)$/.test(file)),
      "fonts/hanken-grotesk.woff2",
      "art/hero.webp",
    ].map(size),
  );
  const total = first.reduce((sum, bytes) => sum + bytes, 0);
  assert.ok(total < 250 * 1024, `${Math.round(total / 1024)} KB before anyone scrolls`);
});
