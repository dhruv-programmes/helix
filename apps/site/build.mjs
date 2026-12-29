// Builds the public site into dist/: plain files that any web server or GitHub Pages can serve.
//
//   pnpm --filter @helix/site build
//   pnpm --filter @helix/site dev        and looks at it on http://localhost:4030
//   SITE_URL=https://helix.example.com pnpm --filter @helix/site build
//
// Every documentation page is made from a Markdown file of the repository, so there is one text to keep right. Next to each
// page lies its Markdown, for agents, and llms.txt says where everything is.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { ditherSvg } from "./src/dither.mjs";
import { home, homeMarkdown } from "./src/home.mjs";
import { icon } from "./src/icons.mjs";
import { BASE, docsMenu, layout } from "./src/layout.mjs";
import { renderMarkdown } from "./src/markdown.mjs";
import { DOCS, DOCS_INDEX, HOME, INDEXNOW_KEY, REPOSITORY, SITE_URL, TAGLINE, VERSION } from "./src/pages.mjs";
import * as playground from "./src/playground.mjs";
import { endpointCount, endpointsMarkdown, reference } from "./src/reference.mjs";
import { escapeHtml } from "./src/text.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dist = join(here, "dist");
const require = createRequire(import.meta.url);

const write = async (path, content) => {
  const file = join(dist, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
};
/** Files get their content into their address, so a browser keeps them for as long as they are the same. */
const hashed = async (name, content) => {
  const [stem, end] = name.split(".");
  const file = `${stem}.${createHash("sha256").update(content).digest("hex").slice(0, 10)}.${end}`;
  await write(file, content);
  return BASE + file;
};
/** Scripts and styles without the comments, and with what they import. */
const bundled = async (name) => {
  const { outputFiles } = await bundle({
    entryPoints: [join(here, "src", name)],
    bundle: true,
    minify: true,
    write: false,
    format: name === "theme.js" ? "iife" : "esm",
    target: ["chrome123", "firefox121", "safari17.5"],
    external: ["*.woff2", "*.svg", "*.webp"],
    legalComments: "none",
    logLevel: "warning",
  });
  return hashed(name, outputFiles[0].contents);
};
/** The day a page last changed, from git. Null in a copy without history, where any date would be made up. */
const changed = (...sources) => {
  try {
    const date = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...sources], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return date.trim() || null;
  } catch {
    return null;
  }
};

const PAGES = [DOCS_INDEX, ...DOCS];
const pageOf = new Map(PAGES.map((doc) => [doc.source, doc]));
/** Where a link in a Markdown file of the repository leads on the site: to its page, or to the file on GitHub. */
function resolveLink(source, href, toPage) {
  if (/^(?:[a-z]+:|#)/i.test(href)) return href;
  const [file, hash] = href.split("#");
  const target = posix.normalize(posix.join(posix.dirname(source), file));
  const page = pageOf.get(target);
  const address = page ? toPage(page) : `${REPOSITORY}/${extname(target) ? "blob" : "tree"}/main/${target}`;
  return hash ? `${address}#${hash}` : address;
}

/** The Markdown as published: links work from anywhere, and code is left alone. */
const portable = (doc, text) =>
  text
    .split(/(```[\s\S]*?```)/)
    .map((part) =>
      part.startsWith("```")
        ? part
        : part
            .replace(
              /<picture>[\s\S]*?<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[\s\S]*?<\/picture>/g,
              (_, file, alt) => `![${alt}](${SITE_URL}images/${posix.basename(file)})`,
            )
            .replace("<!-- endpoints -->", () => endpointsMarkdown())
            .replace(/<!--[\s\S]*?-->\n*/g, "")
            .replace(
              /\]\(([^)\s]+)\)/g,
              (_, href) => `](${resolveLink(doc.source, href, (page) => `${SITE_URL}${page.path}index.md`)})`,
            ),
    )
    .join("");

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
/** One page of the documentation, between the header and the footer that every page has. */
function docsPage({ doc, title, lead, html, headings, modified, i }) {
  const address = SITE_URL + doc.path;
  const ask = encodeURIComponent(`Read ${address}index.md so that I can ask you about it.`);
  const contents = headings
    .map(({ id, depth, name }) => `<a class="depth-${depth}" href="#${id}">${escapeHtml(name)}</a>`)
    .join("\n");
  const [previous, next] = [PAGES[i - 1], PAGES[i + 1]];
  const problem = `${REPOSITORY}/issues/new?${new URLSearchParams({ title: `Docs: ${doc.name}`, body: `About ${address}\n\n` })}`;
  return `<div class="docs">
${docsMenu(doc.path)}
<article>
<header>
${doc.group ? `<p class="crumbs"><a href="${BASE}docs/">Docs</a><span aria-hidden="true">/</span>${doc.group}</p>` : ""}
<h1>${escapeHtml(title)}</h1>
<p class="intro">${lead}</p>
<div class="tools">
<button type="button" class="needs-script" data-copy-page>${icon("copy")}${icon("check")}Copy page</button>
<details class="more"><summary>Open in${icon("chevron")}</summary><div>
<a href="index.md">Markdown</a>
<a href="https://claude.ai/new?q=${ask}" rel="noopener">Claude</a>
<a href="https://chatgpt.com/?q=${ask}" rel="noopener">ChatGPT</a>
<a href="${REPOSITORY}/blob/main/${doc.source}">GitHub</a>
</div></details>
</div>
</header>
${headings.length > 1 ? `<details class="here"><summary>On this page${icon("chevron")}</summary><nav aria-label="On this page">${contents}</nav></details>` : ""}
${html}
<footer>
<p>${modified ? `Last changed on <time datetime="${modified}">${day.format(new Date(modified))}</time>.` : ""} <a href="${REPOSITORY}/edit/main/${doc.source}">Edit this page</a> <a href="${escapeHtml(problem)}">Report a problem with it</a></p>
<nav class="around" aria-label="Next and previous page">
${previous ? `<a rel="prev" href="${BASE}${previous.path}"><span>Previous</span>${previous.name}</a>` : "<span></span>"}
${next ? `<a rel="next" href="${BASE}${next.path}"><span>Next</span>${next.name}</a>` : ""}
</nav>
</footer>
</article>
<nav class="toc" aria-label="On this page">
${headings.length > 1 ? `<p>On this page</p>\n${contents}` : ""}
</nav>
</div>`;
}

async function build() {
  await rm(dist, { recursive: true, force: true });
  await cp(join(here, "public"), dist, { recursive: true });
  for (const name of ["favicon.ico", "icon-192.png", "icon-512.png", "apple-touch-icon.png"])
    await cp(join(root, "apps", "web", "public", name), join(dist, name));
  for (const [name, file] of [
    ["hanken-grotesk", "@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2"],
    ["jetbrains-mono", "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2"],
  ]) {
    await cp(require.resolve(file), join(dist, "fonts", `${name}.woff2`));
    await cp(
      join(dirname(require.resolve(`${file.split("/files/")[0]}/package.json`)), "LICENSE"),
      join(dist, "fonts", `${name}-LICENSE.txt`),
    );
  }
  await write("dither.svg", ditherSvg());
  const [style, script, theme, search, tools] = await Promise.all(
    ["site.css", "site.js", "theme.js", "search.js", "playground.js"].map(bundled),
  );

  const inserts = {
    "playground:query": { html: playground.query.replace("data-play=", `data-playground="${tools}" data-play=`) },
    "playground:env": { html: playground.env.replace("data-play=", `data-playground="${tools}" data-play=`) },
    endpoints: reference(),
  };
  const rendered = new Map();
  const images = new Set();
  for (const doc of PAGES) {
    const text = (await readFile(join(root, doc.source), "utf8")).replaceAll("\r\n", "\n");
    const page = await renderMarkdown(text, {
      source: doc.source,
      root,
      inserts,
      pictures: `${BASE}images/`,
      link: (href) => resolveLink(doc.source, href, (to) => BASE + to.path),
    });
    for (const image of page.images) images.add(image);
    rendered.set(doc, { ...page, text });
  }
  for (const image of images) await cp(image, join(dist, "images", posix.basename(image.replaceAll("\\", "/"))));

  const START = ["quick-start", "self-hosting", "widget", "agent-runs", "api"];
  const index = await hashed(
    "search.json",
    JSON.stringify({
      base: BASE,
      pages: PAGES.map((doc) => ({
        path: doc.path,
        name: doc.name,
        title: doc.title,
        group: doc.group ?? "Documentation",
        description: doc.description,
        isStart: START.includes(doc.image) || undefined,
        sections: rendered
          .get(doc)
          .sections.map(({ id, title, text, keywords }, _i) => [id, title, text, ...(keywords ? [keywords] : [])]),
      })),
    }),
  );
  const assets = { style, script, theme, search, index };

  await write("index.html", layout({ page: HOME, body: home(), assets }));
  await write("index.md", homeMarkdown());

  const texts = new Map();
  for (const [i, doc] of PAGES.entries()) {
    const { title, lead, html, headings, text } = rendered.get(doc);
    const modified = changed(doc.source);
    await write(
      `${doc.path}index.html`,
      layout({ page: doc, assets, modified, body: docsPage({ doc, title, lead, html, headings, modified, i }) }),
    );
    const markdown = portable(doc, text);
    texts.set(doc, markdown);
    await write(`${doc.path}index.md`, markdown);
  }
  await write(
    "404.html",
    layout({
      page: {
        ...HOME,
        path: "404.html",
        title: "Page not found: HELIX",
        description: "There is no page at this address.",
      },
      assets,
      isListed: false,
      body: `<section class="prose lost"><h1>There is no page here</h1><p>The address may have changed. Look in the <a href="${BASE}docs/">documentation</a>, or go to the <a href="${BASE}">front page</a>.</p></section>`,
    }),
  );

  await write(
    "llms.txt",
    `# HELIX

> ${TAGLINE} HELIX runs a repository's checks itself and keeps what a coding agent claims apart from what has been shown.

Base URL: ${SITE_URL}

HELIX ${VERSION} is a TypeScript application (Fastify, Next.js, Postgres) under the Apache 2.0 licence. It is free, has no paid
edition and no hosted version: people run it on their own server. It is young software, so check the readme for what has been
tried in practice.

Facts that are easy to get wrong:

- HELIX does not contain a coding agent. A runner starts Claude Code, Codex, Cursor or a custom command on a machine the user controls.
- An agent's own report is the lowest of six levels of evidence and never counts as proof.
- HELIX works without any AI provider.
- The project uses pnpm only, never npm, Yarn or Bun.

## Start

- [Overview](index.md): what HELIX does, how to install it, common questions

## Documentation

Guides for people who run HELIX or connect something to it.

${PAGES.map((doc) => `- [${doc.name}](${doc.path}index.md): ${doc.description}`).join("\n")}
- [Everything in one file](llms-full.txt): all of the pages above

## Source

- [Repository](${REPOSITORY}): code, issues and releases
- [AGENTS.md](${REPOSITORY}/blob/main/AGENTS.md): rules and layout for whoever changes the code, people and agents alike
- [Environment variables](${REPOSITORY}/blob/main/.env.example): every setting of the server
- [API contract](${REPOSITORY}/tree/main/packages/contracts/src): schemas of every entity and of the ${endpointCount} endpoints
`,
  );
  await write(
    "llms-full.txt",
    `${homeMarkdown()}\n${PAGES.map((doc) => `\n---\n\nSource: ${SITE_URL}${doc.path}\n\n${texts.get(doc)}`).join("\n")}`,
  );

  const listed = [[HOME, changed("apps/site/src")], ...PAGES.map((doc) => [doc, changed(doc.source)])];
  await write(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${listed
  .map(
    ([page, date]) =>
      `  <url><loc>${SITE_URL}${page.path}</loc>${date ? `<lastmod>${date}</lastmod>` : ""}<image:image><image:loc>${SITE_URL}og/${page.image}.jpg</image:loc></image:image></url>`,
  )
  .join("\n")}
</urlset>
`,
  );
  // Crawlers only read this at the root of a host. Under a folder, as on GitHub Pages, it is there for the day the site moves.
  await write(
    "robots.txt",
    `# Search engines and AI assistants are welcome, for search, answers and training.
User-agent: *
Allow: /

Sitemap: ${SITE_URL}sitemap.xml
`,
  );
  await write(`${INDEXNOW_KEY}.txt`, INDEXNOW_KEY);
  await write(
    "site.webmanifest",
    JSON.stringify({
      name: "HELIX",
      short_name: "HELIX",
      description: TAGLINE,
      start_url: BASE,
      scope: BASE,
      display: "browser",
      background_color: "#ffffff",
      theme_color: "#ffffff",
      icons: [192, 512].map((size) => ({
        src: `${BASE}icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: "image/png",
      })),
    }),
  );
  // Without this, GitHub Pages would run the files through Jekyll.
  await write(".nojekyll", "");
  console.log(`Built ${listed.length} pages for ${SITE_URL}`);
}

await build();
if (process.argv.includes("--serve")) await import("./serve.mjs");
