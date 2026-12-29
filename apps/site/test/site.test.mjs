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
import { endpointCount } from "../src/reference.mjs";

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
  for (const page of [DOCS_INDEX, ...DOCS]) assert.ok(everything.includes(`Source: ${SITE_URL}${page.path}`));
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
      ...files.filter((file) => /^(site|theme)\..*\.(css|js)$/.test(file)),
      "fonts/hanken-grotesk.woff2",
      "art/hero-dark.webp",
    ].map(size),
  );
  const total = first.reduce((sum, bytes) => sum + bytes, 0);
  assert.ok(total < 250 * 1024, `${Math.round(total / 1024)} KB before anyone scrolls`);
});

test("every picture of the product is there for a light and a dark page, whole, and says its real size", async () => {
  let count = 0;
  for (const [file, text] of html)
    for (const [button] of text.matchAll(/<button type="button" class="zoom"[\s\S]*?<\/button>/g)) {
      const [light, dark] = ["light", "dark"].map(
        (theme) => new RegExp(`<picture class="when-${theme}">([\\s\\S]*?)</picture>`).exec(button)?.[1],
      );
      assert.ok(light && dark, `${file} has a picture for one theme only`);
      assert.equal(light.replaceAll("-light", ""), dark.replaceAll("-dark", ""), `${file}: the themes differ`);
      for (const [, set, width, height] of [light, dark].flatMap((picture) => [
        ...picture.matchAll(/srcset="([^"]+)"[^>]*? width="(\d+)" height="(\d+)"/g),
      ])) {
        const real = await sharp(join(dist, fileOf(set.split(", ").at(-1).split(" ")[0]).file)).metadata();
        assert.ok(Math.abs(real.width / real.height - width / height) < 0.01, `${file}: ${set} would be squeezed`);
        count++;
      }
    }
  assert.ok(count >= 60, `${count} pictures were looked at`);
  // Cutting a picture down to a shape takes this rule. Only the drawn strand may use it, and it fits inside.
  const style = await read((await readdir(dist)).find((name) => /^site\..*\.css$/.test(name)));
  assert.doesNotMatch(style, /object-fit:\s*cover/);
});

test("code is coloured, says what it is and loses none of its text", async () => {
  for (const page of DOCS) {
    const text = html.get(`${page.path}index.html`);
    for (const [, inner] of text.matchAll(/<pre tabindex="0"><code>([\s\S]*?)<\/code>/g))
      assert.doesNotMatch(inner, /style=/);
  }
  const page = html.get("docs/self-hosting/index.html");
  assert.match(page, /<figcaption><code>Caddyfile<\/code>/);
  assert.match(page, /<span class="t-function">docker<\/span>/);
  const markdown = await readFile(new URL("../../../docs/quick-start.md", import.meta.url), "utf8");
  const words = html
    .get("docs/quick-start/index.html")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[name]);
  for (const [, code] of markdown.replaceAll("\r\n", "\n").matchAll(/```\w+[^\n]*\n([\s\S]*?)\n```/g))
    assert.ok(words.includes(code), code);
});

test("search knows every page, every part of it and every endpoint", async () => {
  const { base, pages } = JSON.parse(await read((await readdir(dist)).find((name) => /^search\..*\.json$/.test(name))));
  assert.deepEqual(
    pages.map(({ path }) => path),
    [DOCS_INDEX, ...DOCS].map(({ path }) => path),
  );
  for (const { path, sections } of pages)
    for (const [id] of sections)
      if (id) assert.ok(html.get(`${path}index.html`).includes(`id="${id}"`), `${base}${path}#${id}`);
  assert.equal(
    pages.flatMap(({ sections }) => sections).filter(([id]) => id.startsWith("endpoint-")).length,
    endpointCount,
  );
});
