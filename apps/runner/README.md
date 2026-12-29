# HELIX runner

Runs coding agents on a machine you control and reports to HELIX what really happened. It only calls out, so no
port has to be open.

## Start

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/images/agents-dark.webp">
  <img src="../../docs/images/agents-light.webp" alt="The Agents page with Claude Code, Codex and Cursor, what each may do and how its latest runs ended.">
</picture>

You need Node.js 22 or later, git 2.31 or later, and at least one agent: Claude Code, Codex, Cursor, or a command of
your own. In HELIX, add a runner under Agents and copy its token. Then, from a checkout of HELIX:

```bash
pnpm --filter @helix/runner build
export HELIX_URL=https://helix.example.com
export HELIX_RUNNER_TOKEN=hlx_run_...
node apps/runner/dist/main.js doctor
node apps/runner/dist/main.js
```

`doctor` checks git, the agents, the work folder and the connection, and says what to do about what is missing.
`--help` lists all options. A runner takes work for every agent it finds on the machine. To keep it to some of them, for
example because the others are signed in to an account you do not want to use, start it with `--agents codex`. Pass the token through the environment, because other programs can read a command line.

## Repositories

- **GitHub** repositories are cloned once into `~/.helix-runner` (`--work-dir`). HELIX sends the GitHub token
  of its GitHub connection with each job. Git gets it through its environment, only to fetch and to push, and never
  where an agent works. It is not written to a file, an address or a command line. Use a fine-grained token that is
  limited to the repositories HELIX looks after.
- **Local** repositories are refused unless you allow their folder: `--allow-path ~/code`. HELIX works in copies
  of its own and never touches your checkout, index or current branch. It adds branches, and moves the base branch
  only when someone merges in HELIX and you do not have that branch checked out. With several runners, one that may not
  use the folder leaves the run to another.

The setup, lint, build and test commands in a repository's settings run on this machine as you. Only workspace admins
can change them. An agent runs as you too, so use a separate account, a container or a virtual machine if you would
not give the people who use HELIX a shell here.

## What an agent gets

The brief has the issue, its latest 20 comments, errors, console and network lines, linked feedback, the permissions and
the repository's checks. "The brief it gets" in the Resolve dialog shows it word for word before anything starts.

Pictures and text files attached to the issue, its comments and linked feedback, up to 12 files and 40 MB, are put in the folder
`.helix-files` of the working copy. Git ignores that folder, and it is gone before the checks run. Whatever is in the brief or in those
files goes to the model the agent uses, and the dialog says so when a customer sent some of them.

## What each agent is held to

| Permission turned off | Claude Code                                                              | Codex             | Cursor            | Custom command     |
| --------------------- | ------------------------------------------------------------------------ | ----------------- | ----------------- | ------------------ |
| Edit files            | enforced                                                                 | enforced          | enforced          | checked afterwards |
| Run commands          | enforced                                                                 | enforced          | told only         | told only          |
| Network               | web tools enforced, commands on macOS and Linux with `bwrap` and `socat` | enforced, see below | told only         | told only          |
| Spending limit        | enforced                                                                 | cost not reported | cost not reported | if it reports cost |

**The checks are not the agent.** When an agent has changed files, the runner runs the repository's setup, lint, build and
test commands on the result: as you, with the network, and outside the agent's sandbox. They run code the agent wrote, so
"no network" holds for the agent and not for them. Without "Run commands" HELIX does not start them by itself, the run says
that nothing was tested, and a person can still choose "Verify again".

**An agent can read the workspace.** Its token for HELIX's MCP server lets it read every project, including feedback, and
change nothing. An issue or a report can hold text that tries to steer an agent. HELIX marks such text as untrusted, which
helps and is no guarantee. Think twice before a rule starts agents on customer reports without a person in between.

What a repository itself configures for an agent can start programs, so HELIX leaves it out where it can. Claude Code
runs without the repository's settings and without hooks, and is told to read `CLAUDE.md` and `AGENTS.md`. Codex treats the
working copy as a folder you do not trust, so `.codex/config.toml` in it is ignored, and is told to read `AGENTS.md`. Cursor does not start the
servers named in `.cursor/mcp.json`, but it does run the hooks in `.cursor/hooks.json`, and the run says so.

**On Windows** Codex uses the sandbox you chose in its own settings. If you never chose one, HELIX asks for the simple one, since
Codex refuses every command and edit without any. The simple one keeps edits and commands inside the working copy and the
temporary folder, but only asks programs to stay off the network. Cursor and Claude Code have no sandbox on Windows: Claude Code's
editing tools stay inside the working copy, unless your own Claude Code settings allow them more, and commands are held back by nothing but their instructions.

`helix-runner doctor` says which agents it found and which of them are not signed in. Codex takes `CODEX_API_KEY`, or `OPENAI_API_KEY`
when nobody has signed in with `codex login`, and sends its requests to `OPENAI_BASE_URL` if that is set.

Every run shows this list for its own settings. Whatever the agent, a run that was not allowed to edit fails if it
changed files, and the time limit and loop detection always apply. When HELIX stops an agent, what it had changed is
committed to the run's branch on this machine.

Agents and commands do not see the runner's environment, only a short list of usual variables and the agent's own
sign-in, such as `ANTHROPIC_API_KEY`. Agents cannot `git push` to other machines, which guards against mistakes. It is
not a wall against an agent that works around it: an agent runs as you, and can read what you can read.

## Custom commands

`{prompt_file}` and `{workdir}` are replaced inside arguments. Without `{prompt_file}` the prompt arrives on standard
input. The command runs in the working copy, and exit code 0 means it finished. It may:

- print lines in Claude Code's `stream-json` format, which HELIX shows as messages, commands and edits
- print a JSON line with `total_cost_usd`, so that the spending limit works
- end with `Outcome: solved` or `Outcome: not solved`, which HELIX records as the agent's claim
- read HELIX's MCP server from `MCP_SERVER_URL` and `MCP_BEARER_TOKEN`

Name extra variables it needs in `HELIX_COMMAND_ENV`, separated by commas. `HELIX_AGENT_ENV` does the same for every
agent, for example for the key of your own model provider in Codex.

## Good to know

- Ctrl+C pauses running agents and stops the runner. They can be resumed in HELIX when it is back.
- Submodules are not fetched. Add `git submodule update --init` to the setup command if you need them.
- What an agent leaves running in the background is ended with its run. On macOS and Linux, a program that starts a
  process group of its own can escape that.
