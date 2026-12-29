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
export const GROUPS = [
  {
    name: "Get started",
    pages: [
      {
        path: "docs/quick-start/",
        image: "quick-start",
        source: "docs/quick-start.md",
        name: "Quick start",
        title: "Quick start: install HELIX and resolve a first issue",
        description:
          "Start HELIX with Docker or Node.js, look around in a demo workspace, add the feedback widget and let a coding agent fix a first issue.",
        card: "From nothing to a first fix",
      },
      {
        path: "docs/concepts/",
        image: "concepts",
        source: "docs/concepts.md",
        name: "Concepts",
        title: "HELIX concepts: feedback, issues, runs and evidence",
        description:
          "The few words HELIX is built from: projects, applications, feedback, issues, errors, runs, runners and evidence, and how they fit together.",
        card: "The words HELIX is built from",
      },
    ],
  },
  {
    name: "Use HELIX",
    pages: [
      {
        path: "docs/feedback/",
        image: "feedback",
        source: "docs/feedback.md",
        name: "Feedback",
        title: "Sort customer feedback and turn it into issues",
        description:
          "How reports reach HELIX, what each one holds, how to sort them, find similar ones, link them to issues and see which customers asked.",
        card: "Sort what customers tell you",
      },
      {
        path: "docs/issues/",
        image: "issues",
        source: "docs/issues.md",
        name: "Issues",
        title: "Track bugs and requests as issues in HELIX",
        description:
          "Create, sort and close issues in HELIX: properties, statuses, sub-issues, duplicates, bulk changes and everything that is gathered on one issue.",
        card: "One issue, the whole story",
      },
      {
        path: "docs/search/",
        image: "search",
        source: "docs/search.md",
        name: "Search and filters",
        title: "Search and filter syntax, with an interactive tester",
        description:
          "Find anything with the command bar, write filters such as status:open label:checkout, and try them on this page with the parser HELIX uses.",
        card: "Find it before you finish typing",
      },
      {
        path: "docs/keyboard-shortcuts/",
        image: "keyboard-shortcuts",
        source: "docs/keyboard-shortcuts.md",
        name: "Keyboard shortcuts",
        title: "HELIX keyboard shortcuts for lists, issues and runs",
        description:
          "Every keyboard shortcut in HELIX, grouped by where it works: everywhere, in lists, on an issue, while sorting feedback and in a review.",
        card: "Everything, from the keyboard",
      },
    ],
  },
  {
    name: "Agents",
    pages: [
      {
        path: "docs/agent-runs/",
        image: "agent-runs",
        source: "docs/agent-runs.md",
        name: "Agent runs",
        title: "Run a coding agent on an issue and review its work",
        description:
          "Start Claude Code, Codex or Cursor on an issue, watch what it does, review the evidence and the diff, then approve, reject or ask for changes.",
        card: "Supervise the agent, not the terminal",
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
        path: "docs/automations/",
        image: "automations",
        source: "docs/automations.md",
        name: "Automations",
        title: "Automate HELIX with rules: triggers, conditions, actions",
        description:
          "Rules that react to feedback, errors, issues and runs. Every trigger, condition and action, with examples, limits and what to be careful about.",
        card: "Rules that do the routine work",
      },
    ],
  },
  {
    name: "Connect",
    pages: [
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
        path: "docs/github/",
        image: "github",
        source: "docs/github.md",
        name: "GitHub",
        title: "Connect GitHub repositories and pull requests to HELIX",
        description:
          "Connect GitHub with a fine-grained token, import repositories, open pull requests from approved runs, and receive checks and merges by webhook.",
        card: "From an approved run to a pull request",
      },
      {
        path: "docs/webhooks/",
        image: "webhooks",
        source: "docs/webhooks.md",
        name: "Webhooks",
        title: "Webhooks and deployment reports for HELIX",
        description:
          "Receive signed events from HELIX, verify their signature, and report deployments from your pipeline so that they count as evidence.",
        card: "Tell your other tools what happened",
      },
      {
        path: "docs/api/",
        image: "api",
        source: "docs/api.md",
        name: "HTTP API",
        title: "HELIX HTTP API reference: every endpoint and field",
        description:
          "Authenticate with a token, make a first request, handle errors and pages, and look up every endpoint with its fields, scope and answer.",
        card: "Every endpoint, with every field",
      },
    ],
  },
  {
    name: "Run it",
    pages: [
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
        path: "docs/configuration/",
        image: "configuration",
        source: "docs/configuration.md",
        name: "Configuration",
        title: "HELIX configuration: every environment variable",
        description:
          "Every setting of the server, the runner and Docker Compose with its default and meaning, and a generator that writes your .env file.",
        card: "Every setting, and an .env maker",
      },
      {
        path: "docs/roles/",
        image: "roles",
        source: "docs/roles.md",
        name: "Roles and permissions",
        title: "Roles, permissions and API token scopes in HELIX",
        description:
          "What owners, admins, members and viewers may do, which scopes an API token can have, how to invite people, and what the audit log keeps.",
        card: "Who may do what",
      },
      {
        path: "docs/troubleshooting/",
        image: "troubleshooting",
        source: "docs/troubleshooting.md",
        name: "Troubleshooting",
        title: "Troubleshoot HELIX: widget, runner, proxy and sign-in",
        description:
          "What to check when the widget does not appear, live updates stop, a runner takes no work, uploads fail or sign-in does not work.",
        card: "When something does not work",
      },
    ],
  },
  {
    name: "Project",
    pages: [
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
      {
        path: "docs/changelog/",
        image: "changelog",
        source: "CHANGELOG.md",
        name: "Changelog",
        title: "HELIX changelog: what is new in each version",
        description:
          "What was added, changed and fixed in each version of HELIX, and what to know before you upgrade a server that is already running.",
        card: "What is new",
      },
    ],
  },
];
export const DOCS = GROUPS.flatMap(({ name: group, pages }) => pages.map((page) => ({ ...page, group })));

export const DOCS_INDEX = {
  path: "docs/",
  image: "docs",
  source: "docs/README.md",
  name: "Introduction",
  title: "HELIX documentation",
  description:
    "Guides for running HELIX, sorting feedback, supervising coding agents, connecting GitHub and MCP, and a reference of every setting and endpoint.",
  card: "Documentation",
};
