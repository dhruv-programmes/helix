# Concepts

HELIX is built from a few things that link to each other. Know these, and the rest of the interface explains itself.

## How it fits together

```text
Workspace
└── Project                 SHOP
    ├── Application         your site or app, with a public key for the widget
    │   ├── Feedback        what people wrote, and what their browser recorded
    │   └── Error           the same failure, counted however often it happens
    ├── Repository          the code, with the commands that check it
    └── Issue               SHOP-12, the problem and everything known about it
        └── Agent run       one attempt by one agent
            ├── Evidence    what the attempt has shown, in six levels
            └── Pull request
```

Runners and agents belong to the workspace and work for every project in it.

## Where things live

| Word | What it is |
| --- | --- |
| **Workspace** | A team with its data. Nothing is shared between two workspaces apart from the people in both. |
| **Project** | A product or a part of one. Issues, feedback and runs belong to a project. |
| **Application** | One site or app that reports to HELIX. Each has its own key, so that production and staging can be told apart. |
| **Repository** | Code that agents may work on, from GitHub or a folder on the runner's machine, with its setup, lint, build and test commands. |

## What people report

**Feedback** is one message from one person, kept word for word. The **[widget](../packages/widget/README.md)** adds what happened in the browser:
errors, console lines, requests, clicks and, with consent, a replay.

An **error** is a failure that an application reported by itself. HELIX groups equal ones, counts them, and notices when one comes back.

An **issue** is the problem that your team decided to look at. Many reports and errors can point to one issue, which is how you know who is
waiting for the fix. Feedback is what somebody said, and an issue is what you will do about it. [More about feedback](feedback.md)

## What agents do

| Word | What it is |
| --- | --- |
| **Agent** | A coding agent that HELIX may start: Claude Code, Codex, Cursor or a command of your own. HELIX does not contain one. |
| **Runner** | A small program on a machine you control. It starts the agents, runs your checks and only calls out. |
| **Run** | One attempt by one agent at one issue, in a copy of the repository. The interface also says execution. |
| **Brief** | The exact text the agent gets. You can read it before anything starts. |

## What counts as proof

What a run has shown is kept in six levels, and none is guessed from another. The lowest is what the agent says about its own work. The levels
above it need an exit code that HELIX recorded, a signed message from GitHub or your pipeline, or a person. [Evidence](evidence.md) explains
who can write each one.

> [!IMPORTANT]
> An issue and a run each have a status of their own. A run that ends well does not resolve its issue, because only you and your users
> can tell whether the problem is gone.

## What can act on its own

- **[Automations](automations.md)** are rules that react to something, such as a new error, and do the routine part.
- **[Webhooks](webhooks.md)** tell your other tools what happened.
- **[API tokens](roles.md)** let a script or an agent use HELIX, within the scopes you choose.
- **[MCP](mcp.md)** gives the agent in your terminal the same issues that you see.

None of these can approve a change.
