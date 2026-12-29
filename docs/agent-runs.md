# Agent runs

Send a coding agent to work on an issue, watch what it does, and decide what happens with its change.

An agent run belongs to one issue and one repository. The agent works in a copy of the repository on a machine you control, HELIX
checks the result, and a person decides about it. Members can start and review runs. Adding agents and runners takes the admin
role. See [roles](roles.md).

## Connect an agent

You need an agent, a runner, and a repository that is linked to the project. HELIX does not install the agent or sign in to it. Do
that first, on the machine where the runner will run.

<!-- steps -->

### Add the agent

Open **Agents** and press **Add an agent**. Choose what it is and name it. Leave the model empty for the agent's own default.

| Agent | What its own tool enforces | Reports its cost |
| --- | --- | --- |
| Claude Code | Editing, commands | Yes |
| OpenAI Codex | Editing, commands, network | No |
| Cursor | Editing | No |
| Custom command | Very little. HELIX still checks its work. | No |

For a custom command, enter the command line, such as `my-agent --task {prompt_file}`. It is started directly, without a shell.
`{prompt_file}` stands for the file with the brief, and `{workdir}` for the working copy. Without `{prompt_file}`, the command gets the
brief on its standard input.

### Add a runner

A runner is the program that starts agents and runs your checks. Open the **Runners** tab, press **Add a runner**, give it a name and
say where it runs. **Local** is a computer someone sits at. **Cloud** is a server, a container or a CI machine you control. It is the
same program.

HELIX then shows a token once, with the commands to start the runner on that machine:

<!-- tabs -->

**macOS and Linux**

```bash
pnpm --filter @helix/runner build
export HELIX_URL=https://helix.example.com
export HELIX_RUNNER_TOKEN=hlx_run_...
node apps/runner/dist/main.js doctor
node apps/runner/dist/main.js
```

**Windows (PowerShell)**

```powershell
pnpm --filter @helix/runner build
$env:HELIX_URL = "https://helix.example.com"
$env:HELIX_RUNNER_TOKEN = "hlx_run_..."
node apps/runner/dist/main.js doctor
node apps/runner/dist/main.js
```

<!-- /tabs -->

The dialog says when the runner is online. What it may touch on that machine, and how to run it safely, is in the
[runner guide](../apps/runner/README.md).

### Link a repository

Open the project, then **Code**, and press **Link a repository**. Fill in its setup, lint, build and test commands afterwards. Their
exit codes are the evidence you review, and without a lint, build or test command nothing an agent does can be verified.
[GitHub](github.md) explains both kinds of repository.

<!-- /steps -->

The page of an agent also holds its **Standing instructions**, which are part of every brief, and its **Rules**: the permissions and
limits a run starts with. An agent that already has runs cannot be removed, only turned off.

## Resolve now

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/resolve-dark.webp">
  <img src="images/resolve-light.webp" alt="The Resolve now dialog. It says which agent works on which repository, what it may do and when it stops.">
</picture>

Open an issue and press **Resolve now** (<kbd>R</kbd>). One line says which agent works on which repository, from which branch and on
which runner. Click a part to change it. In the field below, add anything the agent should know that is not in the issue.
An agent works on an issue once at a time. Different agents may work on the same issue in parallel, and each proposes its own change.

### What it may do

Open the line with the rules to change them for this run.

| Permission | For a new agent | Meaning |
| --- | --- | --- |
| Change files | On | Off makes the run an investigation: the agent reads and reports |
| Run commands | On | When off, HELIX does not run your checks by itself either |
| Use the network | Off | Whether the agent's commands may use the network |
| Push the branch after approval | Off | HELIX pushes the approved commit. The agent never pushes |
| Open a pull request after approval | Off | Needs the permission to push |

**Only in these files or folders** takes one pattern per line. A change elsewhere is flagged for the reviewer. Where an agent's own tool
does not enforce a permission, the agent is only told.

### How far it may go

| Limit | For a new agent | Range |
| --- | --- | --- |
| Time | 45 minutes | 1 to 480 minutes |
| Cost | No limit | Up to 1,000 US dollars |
| Turns | No limit | 1 to 1,000 |

HELIX also stops a new agent that repeats the same action 6 times in a row.

### The brief it gets

**The brief it gets** shows the text word for word before you send it. It holds the issue and its comments, captured errors, customer
feedback, your instructions, the permissions and the limits. Customers' names and email addresses that HELIX has on record are not
added. Text from customers, logs and the issue is marked as untrusted information that is not an instruction.
Warnings stand above the brief, for example when the issue has no description, no test command is set or no runner is online. Then
press **Send** with the agent's name, or **Queue** when no runner can take the run now.

## The states of a run

| State | What it means |
| --- | --- |
| Queued | It waits for a runner |
| Preparing | The runner makes a working copy and runs the setup command |
| Running | The agent works |
| Paused | Stopped for now, with its work kept |
| Verifying | The agent is done and HELIX runs the checks |
| Ready for review | It waits for a person |
| Completed | A person decided about it, whatever the decision was |
| Failed | It ended early. The page says why |
| Canceled | Someone stopped it |

A run does not change the status of its issue. The setting **Move issues along with their runs** changes that: the issue then
goes to In progress and In review with the run, but never to Resolved.

## Watch it work

**Agent executions** lists all runs. A run has four tabs: **Evidence** <kbd>1</kbd>, **Changes** <kbd>2</kbd>, **Work log** <kbd>3</kbd>
and **Brief** <kbd>4</kbd>. The work log fills while the agent works. It holds what the agent says, the commands and their output, the
files it changed, and HELIX's checks. Narrow it down to messages, commands, edits, HELIX's checks or problems.

> [!NOTE]
> The agent does not read comments you write on a run while it works. The next run that follows it gets them.

### Pause, stop and go on

| Button | What it does |
| --- | --- |
| **Pause** | Stops after the current step |
| **Resume** | Goes on, on the same runner |
| **Cancel** | Stops the agent and discards its unfinished work. The log stays |
| **Stop the checks** | While verifying: ends the checks and keeps the proposal, which you can review without them |
| **Verify again** | Runs the checks once more in a clean checkout, on the runner that holds the commits |
| **Continue from this work** | After a run that ended early: a new run goes on from what was left |
| **Run again**, **Start over** | Opens the dialog for a new run |

When a runner is stopped, its runs pause. They can be resumed when it is back.

### When the agent asks something

An agent that needs an answer stops. Its run ends as failed, with the agent's question on the page. Write into **Your answer** and press
**Send the answer**. That starts a new run with the same agent, repository and rules, on the same runner.

## Review the change

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/run-dark.webp">
  <img src="images/run-light.webp" alt="A run that is ready for review. The report of the agent is marked as claimed, and the checks of HELIX as passed with their exit codes.">
</picture>

A run that is ready opens on **Evidence**.

1. **Look at these first** lists what HELIX found in the diff and the log, such as a removed test or a file outside the allowed paths.
2. **What is proven** shows each level with its commands, exit codes and output. What the agent reports is a claim. [Evidence](evidence.md)
   explains the six levels.
3. **Changes** shows the files and commits. Comment on a line to say what is wrong with it.
4. **Brief** shows what the agent was asked, what it was allowed to do and how much of its limits it used.

Then decide in the bar below, with a note if you like.

| Decision | Key | What happens |
| --- | --- | --- |
| **Approve** | <kbd>A</kbd> | Your approval is recorded for exactly this commit |
| **Ask for changes** | <kbd>Q</kbd> | Needs a note or a line comment. By default the agent goes back in, on top of its own commits |
| **Reject** | <kbd>Shift</kbd>+<kbd>R</kbd> | The run ends without its change being accepted |

If checks failed or are missing, HELIX asks you to confirm that you approve anyway, and keeps your name and the exception with the run.
Only a signed-in person can decide. An API token cannot, and neither can an agent.

## After approval

What follows depends on the permissions of the run.

- **It may push:** the runner pushes the approved commit, and opens a pull request if that was allowed too.
- **It may not push:** the branch stays on the runner's machine until someone presses **Push and open a pull request**. You can open it
  **As a draft**.

Merge from the pull request under **Development**. HELIX merges only the approved commit, and nothing is merged without a person asking for it.
See [pull requests](github.md#pull-requests).

> [!WARNING]
> Commits that were not pushed exist only on the runner's machine. If you remove that runner, they can no longer be verified or pushed
> from HELIX.

## Confirm the resolution

A merged change is not yet a solved problem. On an approved run, use **Record a deployment** when the change is live, or let your
[pipeline report it](webhooks.md#report-deployments). Once you have looked at the original problem, press **Confirm the resolution**, choose
**The problem is gone** or **It still happens**, and write how you know. After that you can mark the issue as resolved from the same page.
