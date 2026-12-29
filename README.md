<div align="center">

<a href="https://dhruv-programmes.github.io/helix/"><img src="apps/site/public/og/social.jpg" alt="HELIX. Your agent says it is fixed. HELIX checks. Two silver ribbons wound into a helix, held together by green rungs and one dashed blue rung." width="100%"></a>

<br>

**The open-source, self-hosted workspace for customer feedback, bugs and the coding agents that fix them.**

[Website](https://dhruv-programmes.github.io/helix/) ·
[Documentation](https://dhruv-programmes.github.io/helix/docs/) ·
[Install](#quick-start) ·
[MCP server](docs/mcp.md) ·
[Contribute](CONTRIBUTING.md) ·
[Report a problem](https://github.com/dhruv-programmes/helix/issues/new/choose)

[![CI](https://github.com/dhruv-programmes/helix/actions/workflows/ci.yml/badge.svg)](https://github.com/dhruv-programmes/helix/actions/workflows/ci.yml)
[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache_2.0-45c47c)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](tsconfig.base.json)
[![MCP](https://img.shields.io/badge/MCP-server_included-6ea8ff)](docs/mcp.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/shots/claim-dark-2880.webp">
  <img src="apps/site/public/shots/claim-light-2880.webp" alt="A run in HELIX. The agent report says that all tests pass. Above it, HELIX warns that the agent reported success but its own checks did not pass. The automated tests ended with exit code 1.">
</picture>

<p align="center"><sub>The agent said “All tests pass”. HELIX ran them. From the demo workspace, whose company is invented.</sub></p>

## Why HELIX

Coding agents are good at fixing bugs, and good at saying that they did. Somebody still has to find out whether it is true, and
the reports that started it all usually live in another tool.

HELIX keeps the whole path in one place that you run yourself: from the customer who says "the button is dead", through the
error behind it, to a fix that has been tested, approved, deployed and confirmed. An agent's word is stored as its word.
Everything above that needs a recorded exit code, a signed webhook or a person.

## What it does

| | |
| --- | --- |
| **Collect** | A [feedback widget](packages/widget/README.md) under 18 KB takes reports with a marked-up screenshot, console errors, requests, clicks and, if people agree, a replay. Similar reports are found, and you see who asked. |
| **Understand** | Issues, feedback, errors, documents, runs and pull requests link to each other. `Ctrl K` finds and does everything. Lists and search read from memory and never wait for the network. |
| **Resolve** | Press **Resolve now**. Claude Code, Codex, Cursor or your own command works on a copy of the repository, on [a machine you control](apps/runner/README.md). You see the brief before, the commands during, and the diff after. |
| **Prove** | HELIX runs your checks itself, then again in a clean checkout, and points out what deserves a look: changed tests, a possible secret, files out of scope. |
| **Automate** | Rules, webhooks, email, a GitHub connection, an API and an [MCP server](docs/mcp.md) for the agent you already have open. |
| **Keep** | Your server, your Postgres, your files. No usage statistics, no update checks, and no AI provider needed. |

### Six levels of evidence

| | Level | Who can write it |
| --- | --- | --- |
| 🔵 | **Agent report.** A claim, not proof | The agent |
| 🟢 | **Automated tests.** Exit codes from the agent's working copy | The runner |
| 🟢 | **Checks in a clean checkout.** The same again, away from the agent | The runner, or GitHub |
| 🟢 | **Human approval** of this exact commit | A person |
| 🟢 | **Deployment** | Your pipeline, GitHub or a person |
| 🟢 | **Confirmed resolution.** The problem is gone | A person |

No level is worked out from another, and a pass goes out of date when the commit changes. [How evidence works](docs/evidence.md)

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="apps/site/public/shots/issue-dark-1440.webp"><img src="apps/site/public/shots/issue-light-1440.webp" alt="An issue with steps to reproduce, four replays, 150 errors, an agent run and the customers who reported it"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="apps/site/public/shots/feedback-dark-1440.webp"><img src="apps/site/public/shots/feedback-light-1440.webp" alt="The feedback list beside one report, with three issues that read like it"></picture></td>
  </tr>
  <tr>
    <td align="center"><sub>One issue with everything known about it</sub></td>
    <td align="center"><sub>Feedback, with the issues that read like it</sub></td>
  </tr>
</table>

## Quick start

### With Docker

```bash
git clone https://github.com/dhruv-programmes/helix.git
cd helix
cp .env.example .env     # set POSTGRES_PASSWORD
docker compose up -d
```

Open http://localhost:4000. The first person to open it creates the workspace.

### Without Docker, to try it

You need Node.js 22.12 or later and [pnpm](https://pnpm.io/installation).

```bash
pnpm install
pnpm seed      # optional: a demo workspace to look around in
pnpm dev       # http://localhost:3000
```

This keeps everything in an embedded database, in `apps/api/.helix`. It is meant for trying HELIX and working on it, not for your
team's data: only one program can use it at a time, and it cannot be moved to a Postgres server later.

### For your team

| | |
| --- | --- |
| Docker behind HTTPS | [Self-hosting](docs/self-hosting.md#https), with Caddy or nginx |
| Node.js and your own Postgres | [Without Docker](docs/self-hosting.md#without-docker) |
| Kubernetes | [docker/kubernetes.yaml](docker/kubernetes.yaml) |
| Files in S3 or MinIO | [Storage](docs/self-hosting.md#files-in-s3-or-minio) |
| Backups and upgrades | [Backups](docs/self-hosting.md#backups), [upgrades](docs/self-hosting.md#upgrades) |

Two processor cores and 1 GB of memory are a sensible start. Agents do not run on this server.

## Connect it

**Your application.** Add an application to a project and paste its snippet into your pages:

```html
<script src="https://helix.example.com/widget/widget.js" data-key="hlx_pub_…" async></script>
```

**Coding agents.** Add a runner under Agents, copy its token, and start it on a machine that has git and at least one agent. It only
calls out, so no port has to be open:

```bash
pnpm --filter @helix/runner build
HELIX_URL=http://localhost:4000 HELIX_RUNNER_TOKEN=... node apps/runner/dist/main.js
```

An agent runs as you and can read what you can read. [What a runner does on your machine](apps/runner/README.md) says which limits each
agent really keeps, and which it is only asked to keep.

**The agent in your terminal.** Create an API token, then:

```bash
claude mcp add --transport http --scope user helix https://helix.example.com/mcp --header "Authorization: Bearer $HELIX_TOKEN"
```

[docs/mcp.md](docs/mcp.md) has the same for Codex and Cursor.

## Status

HELIX is young. This is version 0.1, and it holds itself to its own rule: here is what has been shown, and what has not.

| | |
| --- | --- |
| **Shown** | The unit, server, browser and performance tests in this repository, on Windows and Linux. The server tests on Postgres 17. The Docker images build, and the server in them starts. Real runs with Claude Code on two small projects, up to "Ready for review". |
| **With stand-ins only** | Codex, and approving and merging after a run |
| **Not tried for real yet** | An installation that a team works in every day, a session with Cursor, a runner on macOS, a repository on GitHub.com, runs on a large code base, runs that take hours |

If you try one of these, [please say how it went](https://github.com/dhruv-programmes/helix/issues).

## How it is built

```mermaid
flowchart LR
  site["Your website<br>feedback widget"] -->|reports| api
  people["Your team<br>web app"] <-->|changes as they happen| api
  mcp["Claude Code, Codex, Cursor"] <-->|MCP| api
  subgraph server["Your server"]
    api["HELIX API"] --- db[("Postgres")]
    api --- files[("Files or S3")]
  end
  subgraph machine["A machine you control"]
    runner["Runner"] --> agent["Coding agent<br>in a copy of the repository"]
    runner --> checks["Your checks<br>in a clean checkout"]
  end
  runner -->|asks for work, reports exit codes| api
```

TypeScript throughout: Fastify, Drizzle and Postgres on the server, Next.js exported as static files, Zod contracts shared by all of
it. Postgres is the only service it needs. [docs/adr](docs/adr/README.md) has the decisions and what would change them.

## Documentation

| | |
| --- | --- |
| [Quick start](docs/quick-start.md) | From nothing to a first reviewed fix |
| [Concepts](docs/concepts.md) | The words HELIX is built from |
| [Feedback](docs/feedback.md), [issues](docs/issues.md), [search](docs/search.md) | Daily work, with [every keyboard shortcut](docs/keyboard-shortcuts.md) |
| [Agent runs](docs/agent-runs.md), [evidence](docs/evidence.md) | Start an agent, watch it, and see what is shown and what is only claimed |
| [Runner](apps/runner/README.md) | Agents, permissions, repositories, custom commands |
| [Automations](docs/automations.md) | Rules that do the routine work |
| [Feedback widget](packages/widget/README.md) | Install, browser SDK, privacy, content security policy |
| [MCP server](docs/mcp.md), [HTTP API](docs/api.md), [webhooks](docs/webhooks.md), [GitHub](docs/github.md) | Connect HELIX to what you have |
| [Self-hosting](docs/self-hosting.md), [configuration](docs/configuration.md) | HTTPS, backups, upgrades, storage, and every setting |
| [Roles](docs/roles.md), [troubleshooting](docs/troubleshooting.md) | Who may do what, and what to do when something does not work |
| [Decisions](docs/adr/README.md) | Why it is built this way |

The [documentation site](https://dhruv-programmes.github.io/helix/docs/) has the same pages with search and a list of every endpoint.

For language models: [llms.txt](https://dhruv-programmes.github.io/helix/llms.txt) and
[everything in one file](https://dhruv-programmes.github.io/helix/llms-full.txt).

## Contributing

Reports, questions and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to start, and
[AGENTS.md](AGENTS.md) has the rules and the layout, for people and for coding agents.

```bash
pnpm typecheck    pnpm test    pnpm lint    pnpm e2e    pnpm perf
```

Found a security problem? Please [report it privately](SECURITY.md).

## Licence

[Apache 2.0](LICENSE). The interface builds on components from ObsidianUI (MIT). [THIRD_PARTY.md](THIRD_PARTY.md) covers other
people's code in HELIX. Claude Code, Codex, Cursor and GitHub are trademarks of their owners, who have no part in HELIX.
