// What the public site consists of. Titles and descriptions are what a search result shows, so each says one thing.

export const REPOSITORY = "https://github.com/dhruv-programmes/helix";
/** Where the site is published. A copy elsewhere sets SITE_URL, and every address on the page follows. */
export const SITE_URL = `${(process.env.SITE_URL || "https://dhruv-programmes.github.io/helix").replace(/\/+$/, "")}/`;
/** Tells search engines that whoever announces a change also controls the site. Not a secret. */
export const INDEXNOW_KEY = "7c0f4b1e9d2a46538be1f6a37d90c24e";
export const VERSION = "0.1.0";
export const AUTHOR = { name: "Dhruv", url: "https://github.com/dhruv-programmes" };

export const TAGLINE =
  "Open-source, self-hosted workspace for customer feedback, bug tracking and coding agents you supervise.";

export const HOME = {
  path: "",
  image: "home",
  title: "HELIX: self-hosted bug tracking and feedback with coding agents",
  description:
    "Collect feedback with a widget, see what broke, and let Claude Code, Codex or Cursor fix it. HELIX runs the checks itself and keeps claims apart from proof.",
  alt: "Two silver ribbons wound into a helix, held together by green rungs and one dashed blue rung, beside the words: Your agent says it is fixed. HELIX checks.",
};

/** The documentation, in reading order. `source` is the file in the repository each page is made from. */
export const DOCS = [
  {
    path: "docs/self-hosting/",
    image: "self-hosting",
    source: "docs/self-hosting.md",
    name: "Self-hosting",
    title: "Self-host HELIX with Docker or Node.js and Postgres",
    description:
      "Run HELIX on your own server: HTTPS with Caddy or nginx, backups, upgrades, S3 or MinIO storage, Kubernetes, runners and deployments.",
    card: "Run it on your own server",
  },
  {
    path: "docs/widget/",
    image: "widget",
    source: "packages/widget/README.md",
    name: "Feedback widget",
    title: "Feedback widget and browser SDK for bug reports",
    description:
      "Add a feedback button under 18 KB to any website. It sends screenshots, console errors, network requests and session replay, with masking and consent.",
    card: "Bug reports that show what happened",
  },
  {
    path: "docs/runner/",
    image: "runner",
    source: "apps/runner/README.md",
    name: "Runner",
    title: "Run Claude Code, Codex or Cursor on your own machine",
    description:
      "The HELIX runner starts coding agents on a machine you control, only calls out, and records what really happened. Permissions, limits and custom commands.",
    card: "Coding agents, on a machine you control",
  },
  {
    path: "docs/evidence/",
    image: "evidence",
    source: "docs/evidence.md",
    name: "Evidence",
    title: "How HELIX checks what a coding agent claims",
    description:
      "Six levels of evidence, from the agent's own report to a confirmed fix. Who may write each one, when it goes stale, and what HELIX flags for review.",
    card: "Six steps from a claim to a fix",
  },
  {
    path: "docs/mcp/",
    image: "mcp",
    source: "docs/mcp.md",
    name: "MCP server",
    title: "MCP server for issues, feedback and errors",
    description:
      "Connect Claude Code, Codex, Cursor or any MCP client to your HELIX workspace. Every tool, the scope it needs, and how untrusted text is marked.",
    card: "Your issues, inside your coding agent",
  },
  {
    path: "docs/decisions/",
    image: "decisions",
    source: "docs/adr/README.md",
    name: "Decisions",
    title: "Why HELIX is built this way: architecture decisions",
    description:
      "Postgres as the only service, the workspace in browser memory, a static web app, runners that call out, and what would make us change our minds.",
    card: "Why HELIX is built this way",
  },
];

export const DOCS_INDEX = {
  path: "docs/",
  image: "docs",
  title: "HELIX documentation",
  description:
    "Guides for running HELIX, adding the feedback widget, connecting coding agents through a runner or MCP, and understanding its evidence.",
  card: "Documentation",
};
