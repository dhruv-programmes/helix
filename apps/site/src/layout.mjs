import { AUTHOR, DOCS, DOCS_INDEX, HOME, REPOSITORY, SITE_URL, VERSION } from "./pages.mjs";

/** The folder the site is served from, such as "/helix/". Links start with it, so that the 404 page works at any depth. */
export const BASE = new URL(SITE_URL).pathname;
export const escapeHtml = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const person = { "@type": "Person", "@id": `${SITE_URL}#author`, name: AUTHOR.name, url: AUTHOR.url };
const site = {
  "@type": "WebSite",
  "@id": `${SITE_URL}#site`,
  name: "HELIX",
  url: SITE_URL,
  inLanguage: "en",
  publisher: { "@id": person["@id"] },
};

/** What search engines read. Only what is true: there are no ratings or reviews, so none are named. */
function graph(page, modified) {
  const url = SITE_URL + page.path;
  const image = `${SITE_URL}og/${page.image}.jpg`;
  if (page.path === "")
    return [
      person,
      site,
      {
        "@type": "SoftwareApplication",
        "@id": `${SITE_URL}#app`,
        name: "HELIX",
        url,
        image,
        description: page.description,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Linux, macOS, Windows, Docker",
        softwareVersion: VERSION,
        softwareRequirements: "Node.js 22.12 or later and Postgres 15 or later, or Docker",
        license: "https://www.apache.org/licenses/LICENSE-2.0",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
        screenshot: `${SITE_URL}shots/claim-dark-2880.webp`,
        author: { "@id": person["@id"] },
      },
      {
        "@type": "SoftwareSourceCode",
        name: "HELIX",
        codeRepository: REPOSITORY,
        programmingLanguage: "TypeScript",
        runtimePlatform: "Node.js",
        license: "https://www.apache.org/licenses/LICENSE-2.0",
        targetProduct: { "@id": `${SITE_URL}#app` },
      },
    ];
  const trail = [
    ["HELIX", SITE_URL],
    ["Documentation", SITE_URL + DOCS_INDEX.path],
    ...(page.source ? [[page.name, url]] : []),
  ];
  return [
    person,
    site,
    {
      "@type": "BreadcrumbList",
      itemListElement: trail.map(([name, item], i) => ({ "@type": "ListItem", position: i + 1, name, item })),
    },
    {
      "@type": page.source ? "TechArticle" : "CollectionPage",
      headline: page.title,
      name: page.title,
      description: page.description,
      url,
      image,
      inLanguage: "en",
      isPartOf: { "@id": site["@id"] },
      ...(modified ? { dateModified: modified } : {}),
      ...(page.source ? { author: { "@id": person["@id"] } } : {}),
    },
  ];
}

const speculation = JSON.stringify({
  prerender: [
    { where: { and: [{ href_matches: `${BASE}*` }, { not: { href_matches: `${BASE}*.*` } }] }, eagerness: "moderate" },
  ],
});

/** A whole page. `assets` has the addresses of the style sheet and the script, which change with their content. */
export function layout({ page, body, assets, modified, isListed = true }) {
  const url = SITE_URL + page.path;
  const image = `${SITE_URL}og/${page.image}.jpg`;
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const alt = escapeHtml(
    page.alt ?? `HELIX: ${page.card}. Two silver ribbons wound into a helix, held together by green rungs.`,
  );
  const data = JSON.stringify({ "@context": "https://schema.org", "@graph": graph(page, modified) }).replaceAll(
    "<",
    "\\u003c",
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
${
  isListed
    ? `<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
<link rel="canonical" href="${url}">
<link rel="alternate" type="text/markdown" href="${url}index.md" title="This page as Markdown">`
    : `<meta name="robots" content="noindex">`
}
<link rel="describedby" type="text/plain" href="${SITE_URL}llms.txt">
<link rel="sitemap" type="application/xml" href="${SITE_URL}sitemap.xml">
<meta property="og:type" content="${page.source ? "article" : "website"}">
<meta property="og:site_name" content="HELIX">
<meta property="og:locale" content="en_GB">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${alt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="${alt}">
<meta name="author" content="${AUTHOR.name}">
<meta name="theme-color" content="#0b0b10">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; font-src 'self'; style-src 'self'; script-src 'self' 'inline-speculation-rules'; manifest-src 'self'; base-uri 'none'; form-action 'none'">
<link rel="icon" href="${BASE}favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="192x192" href="${BASE}icon-192.png">
<link rel="apple-touch-icon" href="${BASE}apple-touch-icon.png">
<link rel="manifest" href="${BASE}site.webmanifest">
<link rel="preload" as="font" type="font/woff2" href="${BASE}fonts/hanken-grotesk.woff2" crossorigin>
<link rel="stylesheet" href="${assets.style}">
<script type="module" src="${assets.script}"></script>
<script type="speculationrules">${speculation}</script>
<script type="application/ld+json">${data}</script>
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <a class="brand" href="${BASE}"><img src="${BASE}icon-192.png" width="32" height="32" alt="">HELIX</a>
  <nav aria-label="Main">
    <a href="${BASE}docs/"${page.path.startsWith("docs/") ? ' aria-current="true"' : ""}>Docs</a>
    <a href="${BASE}#install">Install</a>
    <a href="${REPOSITORY}">GitHub</a>
  </nav>
</header>
<main id="main">
${body}
</main>
<footer class="end">
  <div>
    <a class="brand" href="${BASE}"><img src="${BASE}icon-192.png" width="32" height="32" alt="" loading="lazy">HELIX</a>
    <p>Free under the Apache 2.0 licence. Made by <a href="${AUTHOR.url}">${AUTHOR.name}</a>.</p>
  </div>
  <nav aria-label="Documentation">
    ${DOCS.map((doc) => `<a href="${BASE}${doc.path}">${doc.name}</a>`).join("\n    ")}
  </nav>
  <nav aria-label="Project">
    <a href="${REPOSITORY}">Source code</a>
    <a href="${REPOSITORY}/issues">Report a problem</a>
    <a href="${REPOSITORY}/blob/main/CONTRIBUTING.md">Contribute</a>
    <a href="${REPOSITORY}/security/policy">Security</a>
    <a href="${BASE}llms.txt">llms.txt</a>
  </nav>
</footer>
</body>
</html>
`;
}

export const docsMenu = (current) => `<nav class="menu" aria-label="Documentation pages">
${[DOCS_INDEX, ...DOCS].map((doc) => `<a href="${BASE}${doc.path}"${doc.path === current ? ' aria-current="page"' : ""}>${doc.name ?? "Overview"}</a>`).join("\n")}
</nav>`;
export { HOME };
