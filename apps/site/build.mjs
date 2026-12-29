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
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";
import { home, homeMarkdown } from "./src/home.mjs";
import { BASE, docsMenu, escapeHtml, layout } from "./src/layout.mjs";
import { DOCS, DOCS_INDEX, HOME, INDEXNOW_KEY, REPOSITORY, SITE_URL, TAGLINE, VERSION } from "./src/pages.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dist = join(here, "dist");
const require = createRequire(import.meta.url);

const write = async (path, content) => {
  const file = join(dist, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
};
/** Style sheet and script get their content into their address, so a browser keeps them for as long as they are the same. */
const hashed = async (name) => {
  const content = await readFile(join(here, "src", name));
  const [stem, end] = name.split(".");
  const file = `${stem}.${createHash("sha256").update(content).digest("hex").slice(0, 10)}.${end}`;
  await write(file, content);
  return BASE + file;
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

const pageOf = new Map(DOCS.map((doc) => [doc.source, doc]));
/** Where a link in a Markdown file of the repository leads on the site: to its page, or to the file on GitHub. */
function resolveLink(source, href, toPage) {
  if (/^(?:[a-z]+:|#)/i.test(href)) return href;
  const [file, hash] = href.split("#");
  const target = posix.normalize(posix.join(posix.dirname(source), file));
  const page = pageOf.get(target);
  const address = page ? toPage(page) : `${REPOSITORY}/${extname(target) ? "blob" : "tree"}/main/${target}`;
  return hash ? `${address}#${hash}` : address;
}

const slug = (text) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>|&\w+;|`/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

function render(doc, text) {
  const headings = [];
  const seen = new Map();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text: raw }) {
        const base = slug(raw);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        const inner = this.parser.parseInline(tokens);
        if (depth === 1) return `<h1>${inner}</h1>\n`;
        if (depth === 2) headings.push([id, inner.replace(/<[^>]+>/g, "")]);
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${inner}</a></h${depth}>\n`;
      },
      code({ text: code }) {
        return `<figure class="code"><pre tabindex="0"><code>${escapeHtml(code)}</code></pre><button type="button" data-copy aria-label="Copy this code">Copy</button></figure>\n`;
      },
      link({ href, title, tokens }) {
        const address = resolveLink(doc.source, href, (page) => BASE + page.path);
        return `<a href="${escapeHtml(address)}"${title ? ` title="${escapeHtml(title)}"` : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  const html = marked
    .parse(text)
    .replaceAll("<table>", '<div class="table"><table>')
    .replaceAll("</table>", "</table></div>");
  return { html, headings };
}
/** The Markdown as published: links work from anywhere, and code is left alone. */
const portable = (doc, text) =>
  text
    .split(/(```[\s\S]*?```)/)
    .map((part) =>
      part.startsWith("```")
        ? part
        : part.replace(
            /\]\(([^)\s]+)\)/g,
            (_, href) => `](${resolveLink(doc.source, href, (page) => `${SITE_URL}${page.path}index.md`)})`,
          ),
    )
    .join("");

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
  const assets = { style: await hashed("site.css"), script: await hashed("site.js") };

  await write("index.html", layout({ page: HOME, body: home(), assets }));
  await write("index.md", homeMarkdown());

  const texts = new Map();
  for (const [i, doc] of DOCS.entries()) {
    const text = (await readFile(join(root, doc.source), "utf8")).replaceAll("\r\n", "\n");
    const { html, headings } = render(doc, text);
    const next = DOCS[i + 1];
    const modified = changed(doc.source);
    const body = `<div class="docs">
${docsMenu(doc.path)}
<article>
${html}
<p class="after"><a href="${REPOSITORY}/edit/main/${doc.source}">Improve this page</a>${next ? `<a href="${BASE}${next.path}">Next: ${next.name}</a>` : ""}</p>
</article>
<nav class="toc" aria-label="On this page">
${headings.map(([id, name]) => `<a href="#${id}">${name}</a>`).join("\n")}
</nav>
</div>`;
    await write(`${doc.path}index.html`, layout({ page: doc, body, assets, modified }));
    const markdown = portable(doc, text);
    texts.set(doc, markdown);
    await write(`${doc.path}index.md`, markdown);
  }
  const list = DOCS.map(
    (doc) =>
      `<li><a href="${BASE}${doc.path}"><strong>${doc.name}</strong><span>${escapeHtml(doc.description)}</span></a></li>`,
  ).join("\n");
  await write(
    `${DOCS_INDEX.path}index.html`,
    layout({
      page: DOCS_INDEX,
      assets,
      body: `<div class="docs">\n${docsMenu(DOCS_INDEX.path)}\n<article><h1>Documentation</h1>\n<p>New here? Start with <a href="${BASE}#install">installing HELIX</a>, then add the widget to a page, then connect a runner.</p>\n<ul class="pages">\n${list}\n</ul>\n<p>Every page here is also plain Markdown: add <code>index.md</code> to its address. <a href="${BASE}llms.txt">llms.txt</a> lists them for agents.</p></article>\n</div>`,
    }),
  );
  await write(
    `${DOCS_INDEX.path}index.md`,
    `# HELIX documentation\n\n${DOCS.map((doc) => `- [${doc.name}](${SITE_URL}${doc.path}index.md): ${doc.description}`).join("\n")}\n`,
  );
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

${DOCS.map((doc) => `- [${doc.name}](${doc.path}index.md): ${doc.description}`).join("\n")}
- [Everything in one file](llms-full.txt): all of the pages above

## Source

- [Repository](${REPOSITORY}): code, issues and releases
- [AGENTS.md](${REPOSITORY}/blob/main/AGENTS.md): rules and layout for whoever changes the code, people and agents alike
- [Environment variables](${REPOSITORY}/blob/main/.env.example): every setting of the server
- [API contract](${REPOSITORY}/tree/main/packages/contracts/src): schemas of every entity and endpoint
`,
  );
  await write(
    "llms-full.txt",
    `${homeMarkdown()}\n${DOCS.map((doc) => `\n---\n\nSource: ${SITE_URL}${doc.path}\n\n${texts.get(doc)}`).join("\n")}`,
  );

  const listed = [
    [HOME, changed("apps/site/src")],
    [DOCS_INDEX, changed("apps/site/src/pages.mjs")],
    ...DOCS.map((doc) => [doc, changed(doc.source)]),
  ];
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
      background_color: "#0b0b10",
      theme_color: "#0b0b10",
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

if (process.argv.includes("--serve")) {
  const TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".xml": "application/xml",
    ".webmanifest": "application/manifest+json",
    ".md": "text/markdown",
    ".txt": "text/plain",
  };
  createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    if (!pathname.startsWith(BASE)) return response.writeHead(302, { location: BASE }).end();
    let file = posix.normalize(decodeURIComponent(pathname.slice(BASE.length)) || "index.html");
    if (file.endsWith("/")) file += "index.html";
    const found = file.startsWith("..") ? null : await readFile(join(dist, file)).catch(() => null);
    const type = TYPES[extname(file)] ?? "text/plain";
    response.writeHead(found ? 200 : 404, { "content-type": `${found ? type : "text/html"}; charset=utf-8` });
    response.end(found ?? (await readFile(join(dist, "404.html"))));
  }).listen(4030, "127.0.0.1", () => console.log(`http://localhost:4030${BASE}`));
}
