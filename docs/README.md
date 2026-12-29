# HELIX documentation

HELIX is an open-source, self-hosted workspace for customer feedback, bugs and the coding agents that fix them. An agent can say that
a bug is fixed. HELIX runs your checks itself, and keeps what the agent claims apart from what has been shown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/claim-dark.webp">
  <img src="images/claim-light.webp" alt="A run in HELIX. The agent reported success, but HELIX's checks did not pass. Automated tests ended with exit code 1.">
</picture>

## Start here

| If you want to | Read |
| --- | --- |
| See HELIX on your own computer in a few minutes | [Quick start](quick-start.md) |
| Know what the words mean before you begin | [Concepts](concepts.md) |
| Run it for your team, with HTTPS and backups | [Self-hosting](self-hosting.md) |
| Put a feedback button on your site | [Feedback widget](../packages/widget/README.md) |
| Let an agent work on an issue, and review what it did | [Agent runs](agent-runs.md) |
| Use HELIX from the agent you already have open | [MCP server](mcp.md) |
| Write a script against HELIX | [HTTP API](api.md) |

## The path of a bug

1. **Someone reports it.** The widget sends their words with a screenshot, errors, requests and clicks. [Feedback](feedback.md) is where you
   sort these reports.
2. **It becomes an issue.** Everything known about the problem gathers there, including everyone who reported it. See [Issues](issues.md).
3. **An agent works on it.** You see its brief before it starts and its commands while it works. See [Agent runs](agent-runs.md).
4. **HELIX checks the change.** It runs your tests itself and records the exit codes. See [Evidence](evidence.md).
5. **You decide.** Approve, reject or ask for changes. Approved work can go to [GitHub](github.md) as a pull request.
6. **You tell the customer.** HELIX keeps a list of people whose problem is fixed and who do not know yet.

You can use the first two steps without any agent, and all of HELIX without an AI provider of its own.

## For agents and scripts

Every page is also plain Markdown: add `index.md` to its address on the website. The site has an
[llms.txt](https://dhruv-programmes.github.io/helix/llms.txt) that lists all pages, and one file with
[everything in it](https://dhruv-programmes.github.io/helix/llms-full.txt).

> [!NOTE]
> HELIX is version 0.1. The [readme](../README.md#status) says what has been tried in practice and what has not.
