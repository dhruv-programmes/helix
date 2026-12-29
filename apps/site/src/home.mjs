import { BASE } from "./layout.mjs";
import { codeBlock, tabs, themed } from "./markdown.mjs";
import { REPOSITORY } from "./pages.mjs";

const [width, height] = [1440, 900];
const PANEL = { width: 780, height: 1430 };
/** A whole screen of HELIX for each theme, and a phone's screen for a phone. */
const shot = (name, alt) => {
  const files = Object.fromEntries(
    ["light", "dark"].map((theme) => [
      theme,
      {
        wide: [1, 2].map((scale) => ({
          file: `shots/${name}-${theme}-${width * scale}.webp`,
          width: width * scale,
          height: height * scale,
        })),
        phone: [{ file: `images/${name}-${theme}-phone.webp`, width: 780, height: 1440 }],
      },
    ]),
  );
  return themed({ base: BASE, name: alt.split(/[.:]/)[0], alt, sizes: "(max-width: 1240px) 94vw, 1160px", files });
};
const panel = (alt) =>
  themed({
    base: BASE,
    name: "The feedback panel",
    alt,
    sizes: "390px",
    files: Object.fromEntries(
      ["light", "dark"].map((theme) => [theme, { wide: [{ file: `shots/panel-${theme}-780.webp`, ...PANEL }] }]),
    ),
  });

/** The six levels, as packages/contracts/src/lifecycle.ts has them, with what each looks like in practice. */
const LEVELS = [
  [
    "Agent report",
    "What the agent says it did. A claim, not proof.",
    "“Stock is checked again when an item goes into the basket. All tests pass.”",
    "Written by the agent. It can write nothing further down.",
  ],
  [
    "Automated tests",
    "HELIX runs your checks in the agent’s working copy and records the exit codes.",
    "pnpm test: exit 0, 48 s",
    "Recorded by the runner on your machine.",
  ],
  [
    "Checks in a clean checkout",
    "The same checks again, in a clean checkout of the proposed commit, away from the agent.",
    "Setup, lint, build and tests: exit 0",
    "Recorded by the runner, or by GitHub.",
  ],
  [
    "Human approval",
    "A person read the change and approved this exact commit.",
    "Approved at bc8063a",
    "Goes out of date as soon as the commit changes.",
  ],
  [
    "Deployment",
    "The change was reported as live.",
    "production, success",
    "Reported by your pipeline, GitHub or a person.",
  ],
  [
    "Confirmed resolution",
    "Someone confirmed that the original problem is gone.",
    "“I can pay again.”",
    "Only a person can say this.",
  ],
];

const QUESTIONS = [
  [
    "Is HELIX free?",
    "Yes. All of it is open source under the Apache 2.0 licence, and there is no paid edition. A coding agent such as Claude Code or Codex uses your own account with its maker, and may cost money there.",
  ],
  [
    "Does it work without AI?",
    "Yes. Feedback, issues, errors, documents, search and pull requests work without any AI provider. You can connect one later, or never.",
  ],
  [
    "Which coding agents can it run?",
    "Claude Code, Codex and Cursor, or any command of your own that reads a prompt and changes files.",
  ],
  [
    "Does my code go to HELIX?",
    "HELIX is your own server. The repository stays on the machine where the runner works. Your server stores the changes an agent proposes, so that you can review them. The agent sends what it reads to the model it uses, as it would without HELIX.",
  ],
  [
    "Can an agent merge its own work?",
    "No. An agent cannot approve a change, and HELIX gives it no credentials to push with. A person approves, and HELIX pushes afterwards.",
  ],
  [
    "Is it ready for my team?",
    `HELIX is young: this is version 0.1. It has a large test suite, and real runs with Claude Code on small projects have worked. A Cursor session, GitHub.com and large code bases have not been tried for real yet. <a href="${REPOSITORY}#status">The current state</a> is in the readme.`,
  ],
];

export const home = () => `
<section class="opening">
  <div class="art"></div>
  <h1>Your agent says it is fixed. HELIX checks.</h1>
  <div class="offer">
    <p>HELIX is an open-source, self-hosted home for customer feedback, bugs and the coding agents that fix them. It runs your tests itself, and never takes an agent’s word for it.</p>
    <p class="actions"><a class="button" href="#install">Install HELIX</a><a class="button quiet" href="${REPOSITORY}">View on GitHub</a></p>
  </div>
</section>

<section class="wide">
  <h2>“All tests pass.” They did not.</h2>
  <p class="lead">In this run the agent reported success. HELIX ran the tests again, saw exit code 1, and says so above everything else.</p>
  <figure class="shot">${shot("claim", "A run in HELIX. At the top: the agent reported success, but HELIX's checks did not pass. The agent report says all tests pass. Below it, automated tests failed with exit code 1 and the failing test is quoted.")}
  <figcaption>From the demo workspace that comes with HELIX. The company in it is invented.</figcaption></figure>
</section>

<section class="evidence" id="evidence">
  <div class="strand" aria-hidden="true">${[0, 1, 2, 3, 4, 5, 6].map((level) => ["light", "dark"].map((theme) => `<img class="when-${theme}" data-level="${level}" src="${BASE}art/strand-${level}-${theme}.webp" width="640" height="1160" alt="" loading="lazy" decoding="async">`).join("")).join("")}</div>
  <div>
    <h2>Six rungs between a claim and a fix</h2>
    <p>Each level is a record of its own, and none is guessed from another. Pick one to see what holds the change together at that point.</p>
    <fieldset class="levels"><legend class="hidden">Level of evidence</legend>
    ${LEVELS.map(([name, meaning, sample, source], i) => `<label><input type="radio" name="level" id="level-${i + 1}"${i === 1 ? " checked" : ""}><span class="name">${name}</span><span class="more"><span>${meaning}</span>${sample.startsWith("“") ? `<q>${sample.slice(1, -1)}</q>` : `<code>${sample}</code>`}<span>${source}</span></span></label>`).join("\n    ")}
    </fieldset>
    <p><a href="${BASE}docs/evidence/">How evidence works</a></p>
  </div>
</section>

<section class="wide split">
  <div>
    <h2>Reports arrive with what happened</h2>
    <p>Put one script on your site. People describe the problem in a small panel, mark up a screenshot if they like, and see exactly what is sent.</p>
    <p>You get their words together with the console errors, requests and clicks that led there, and a replay if they agreed to one. Similar reports are found for you.</p>
    <p>The script is under 18 KB. What looks like a password, token or card number is taken out before anything leaves the page.</p>
    ${codeBlock('<script src="https://helix.example.com/widget/widget.js"\n        data-key="hlx_pub_…" async></script>', 'html title="index.html"')}
    <p><a href="${BASE}docs/widget/">Set up the widget</a></p>
  </div>
  <div class="panel">${panel("The feedback panel of a web shop. A customer writes that the Pay button does nothing, can add a screenshot or files, and can unfold what will be sent.")}</div>
</section>

<section class="wide">
  <h2>One issue holds the whole story</h2>
  <p class="lead">Replays, errors, console and network lines, everyone who reported it, related documents and every attempt to fix it. Press <kbd>Ctrl</kbd> <kbd>K</kbd> to find any of it. Lists and search run in your browser’s memory, so they do not wait for the network.</p>
  <figure class="shot">${shot("issue", "An issue in HELIX with steps to reproduce, four replays, 150 errors, an agent run that passed its checks, and the customers who reported it.")}</figure>
</section>

<section class="prose">
  <h2>You decide what an agent may do</h2>
  <p>Press <strong>Resolve now</strong> and you see the exact brief before anything starts. The agent works in a copy of the repository on a machine you control. You watch its real commands and edits, read the diff, then approve, reject or ask for changes.</p>
  <p>Agents differ in what they can be held to. HELIX shows it for each run, and does not call a request a rule.</p>
  <div class="table"><table>
    <thead><tr><th scope="col">When you turn off</th><th scope="col">Claude Code</th><th scope="col">Codex</th><th scope="col">Cursor</th></tr></thead>
    <tbody>
      <tr><th scope="row">Editing files</th><td>Enforced</td><td>Enforced</td><td>Enforced</td></tr>
      <tr><th scope="row">Running commands</th><td>Enforced</td><td>Enforced</td><td>Asked only</td></tr>
      <tr><th scope="row">The network</th><td>Web tools enforced. Commands depend on the system</td><td>Enforced, except in the simple Windows sandbox</td><td>Asked only</td></tr>
    </tbody>
  </table></div>
  <p>Afterwards the runner tests the changed code as you, with the network. <a href="${BASE}docs/runner/">What a runner does on your machine</a></p>
</section>

<section class="wide split">
  <div>
    <h2>Use it from the agent you already have open</h2>
    <p>HELIX has an MCP server. Claude Code, Codex, Cursor or any other MCP client can look up an issue with its stack traces and customer reports, and write back what it did.</p>
    <p>Text from customers and logs is marked as untrusted, so that a bug report is less likely to turn into an instruction.</p>
    <p><a href="${BASE}docs/mcp/">All tools and scopes</a></p>
  </div>
  ${codeBlock('claude mcp add --transport http --scope user helix \\\n  https://helix.example.com/mcp \\\n  --header "Authorization: Bearer $HELIX_TOKEN"', "bash")}
</section>

<section class="prose big">
  <h2>What leaves your server</h2>
  <p>Nothing, until you connect something: GitHub, email, webhooks, an AI provider or a trace collector. HELIX sends no usage statistics and does not check for updates.</p>
</section>

<section class="prose" id="install">
  <h2>Install HELIX</h2>
  <p>One container and Postgres. Two processor cores and 1 GB of memory are enough for a small team to start.</p>
  ${tabs([
    [
      "Docker",
      `${codeBlock(`git clone ${REPOSITORY}.git\ncd helix\ncp .env.example .env     # set POSTGRES_PASSWORD\ndocker compose up -d`, "bash")}<p>Open <code>http://localhost:4000</code>. The first person to open it creates the workspace.</p>`,
    ],
    [
      "Node.js",
      `${codeBlock(`git clone ${REPOSITORY}.git\ncd helix\npnpm install\npnpm seed     # a demo workspace to look around in\npnpm dev`, "bash")}<p>You need Node.js 22.12 or later and pnpm. Open <code>http://localhost:3000</code>. This uses an embedded database, which is for trying HELIX and not for your team’s data.</p>`,
    ],
  ])}
  <p><a href="${BASE}docs/quick-start/">The first steps after that</a>, or <a href="${BASE}docs/self-hosting/">HTTPS, backups, upgrades and storage</a></p>
</section>

<section class="prose" id="questions">
  <h2>Questions</h2>
  ${QUESTIONS.map(([question, answer]) => `<details name="question"><summary>${question}</summary><p>${answer}</p></details>`).join("\n  ")}
</section>
`;

const plain = (text) => text.replace(/<a href="([^"]+)">([^<]+)<\/a>/g, (_, href, words) => `[${words}](${href})`);
/** The same page for whoever prefers to read Markdown. */
export const homeMarkdown = () => `# HELIX

Your agent says it is fixed. HELIX checks.

HELIX is an open-source, self-hosted home for customer feedback, bugs and the coding agents that fix them. It runs your tests
itself, and keeps what an agent claims apart from what has been shown.

- Source code: ${REPOSITORY}
- Licence: Apache 2.0, free, no paid edition

## What it does

- **Collect.** A widget under 18 KB takes reports with screenshots, console errors, requests, clicks and, if people agree, a replay.
- **Understand.** An issue links its reports, errors, replays, documents, agent runs and pull requests. Search runs in the browser.
- **Resolve.** Claude Code, Codex, Cursor or your own command works on an issue, on a machine you control. You approve the change.
- **Check.** HELIX runs the repository's checks itself, twice, and records the exit codes.

## The six levels of evidence

${LEVELS.map(([name, meaning, , source], i) => `${i + 1}. **${name}.** ${meaning} ${source}`).join("\n")}

## Install

With Docker:

\`\`\`
git clone ${REPOSITORY}.git
cd helix
cp .env.example .env     # set POSTGRES_PASSWORD
docker compose up -d
\`\`\`

Open http://localhost:4000. To try it without Docker, with Node.js 22.12 or later and pnpm: \`pnpm install\`, \`pnpm seed\`,
\`pnpm dev\`, then open http://localhost:3000.

## What leaves your server

Nothing, until you connect something: GitHub, email, webhooks, an AI provider or a trace collector. No usage statistics.

## Questions

${QUESTIONS.map(([question, answer]) => `### ${question}\n\n${plain(answer)}`).join("\n\n")}
`;
