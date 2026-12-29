# Roles and permissions

What each person, API token and agent may do in a workspace, and how to change it.

A person has one role in each workspace. The server checks it on every request, for the web app and the API alike.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/members-dark.webp">
  <img src="images/members-light.webp" alt="Members of a workspace with their roles, above a table of what each role can do.">
</picture>

## The four roles

| Role | For |
| --- | --- |
| Viewer | People who read along. A viewer changes nothing that others see, apart from saved views they share. |
| Member | People who work on issues, feedback and documents, and who send and review agents. |
| Admin | People who set up projects, agents and connections, and manage people. |
| Owner | Everything, including workspace settings and other owners. |

Each role can do what the one before it can. Roles cannot be edited, and they are the same in every workspace.

## What each role can do

The first column is the name of the permission. API token scopes use the same names.

| Permission | What it allows | Viewer | Member | Admin | Owner |
| --- | --- | :-: | :-: | :-: | :-: |
| `workspace.read` | Read issues, feedback, runs, documents and analytics | Yes | Yes | Yes | Yes |
| `issues.write` | Create and change issues, comments and labels | | Yes | Yes | Yes |
| `feedback.write` | Record and sort feedback, edit customers | | Yes | Yes | Yes |
| `documents.write` | Write documents | | Yes | Yes | Yes |
| `executions.dispatch` | Send agents to work, pause and cancel runs, run the checks again | | Yes | Yes | Yes |
| `executions.review` | Approve or reject runs, open and merge pull requests, record a deployment, confirm that a problem is gone | | Yes | Yes | Yes |
| `projects.manage` | Set up projects, repositories and applications, delete issues and recordings, erase customers | | | Yes | Yes |
| `integrations.manage` | Connect GitHub, email, AI and webhooks, create and revoke API tokens | | | Yes | Yes |
| `automations.manage` | Write automations | | | Yes | Yes |
| `agents.manage` | Add and change agents, add and remove runners | | | Yes | Yes |
| `members.manage` | Invite people, change roles, deactivate people, make password links | | | Yes | Yes |
| `audit.read` | Read the audit log | | | Yes | Yes |
| `workspace.manage` | Change the workspace's name and settings, choose how long data is kept, export everything | | | | Yes |

Some rules depend on more than the role:

- Only an owner can add, change or remove an owner.
- Nobody can change their own role. Another owner or admin does it.
- A workspace always keeps at least one active owner.
- Only the author can edit a comment. The author, an admin or an owner can delete it.
- Only the person who made a saved view can change it.
- Only somebody who owns a workspace on this server can create another one.

> [!WARNING]
> Members can send agents to work, and an agent runs as the person who started the runner. If the people in your workspace should not
> have a shell on that machine, use a separate account, a container or a virtual machine for the runner.

## Invite people

1. Open Settings, Members, and choose "Invite someone".
2. Enter an email address and choose Viewer, Member or Admin.
3. If email is connected, HELIX sends the link. Otherwise copy the link and send it yourself.

The link works once, for 7 days. Somebody who already has an account on this server joins with their existing password. A new
invitation to the same address replaces the one before.

Nobody can be invited as an owner. Invite them with another role first, and let an owner change it once they have joined.

## Change or remove access

Settings, Members, has the role of each person and a menu with "Deactivate" and "Make a password link".

Deactivating somebody signs them out of the workspace at once and revokes the API tokens they made here. Invitations they made
that nobody has accepted yet are withdrawn. Their issues, comments and reviews stay, and so do the runners they added. You can
reactivate them later.

Somebody who becomes a member or a viewer also loses the open invitations they made.

[A forgotten password](self-hosting.md#a-forgotten-password) explains who may make a password link for whom.

## API tokens

Admins and owners create tokens under Settings, API tokens. A token belongs to one workspace, has a name, a list of scopes and
an expiry of 30 days, 90 days, a year or never. HELIX shows the token once and keeps only a hash of it.

A scope is one of the permissions in the table above. Three rules keep a token below its maker:

- You cannot give a token a permission you do not have.
- If the role of its maker is lowered later, the token loses those permissions too.
- If its maker is deactivated, the token is revoked.

Some things need a signed-in person, whatever the scopes of a token say:

| A token cannot | Even with the scope |
| --- | --- |
| Approve, reject or ask for changes on a run | `executions.review` |
| Push an approved commit of a run that was not allowed to push | `executions.review` |
| Create another token | `integrations.manage` |
| Add a runner | `agents.manage` |
| Invite somebody, change a role or make a password link | `members.manage` |

A token also has no profile, preferences, saved views or notifications of its own. With `executions.review` it can still record
evidence and open or merge a pull request for a commit that a person approved.

> [!TIP]
> Give a token only the scopes it needs. To connect a coding tool over [MCP](mcp.md), `workspace.read` is enough for reading.

## Runner tokens

Adding a runner creates a token for it. It works for the [runner protocol](../apps/runner/README.md) and nothing else, and has
no scopes. If you revoke it, the runner can no longer report, so a run it is working on does not finish. To use the machine
again, add it as a new runner.

## An agent's own token

When HELIX starts an agent, the agent gets a token for that run. It opens the [MCP server](mcp.md) only, and has the single
scope `workspace.read`. With it an agent can read every project in the workspace, including feedback. It cannot create, change
or comment on anything.

The token is revoked when the agent's work ends, and expires after 12 hours at the latest.

What an agent may do to code is a separate choice, made for each run: edit files, run commands, use the network, push a branch,
open a pull request, and which paths it may change. [Agent runs](agent-runs.md) covers those. [Evidence](evidence.md) explains
why no agent can approve its own work.

## Sessions

Signing in starts a session for one browser. It ends 30 days after it was last used. Settings, Profile, "Where you are signed
in" lists yours, with the browser, the address and when each was last used, and lets you sign any of them out.

Changing your password signs out every other browser. So does choosing a new one through a password link.

## Audit log

Settings, Audit log, shows who did what, when, and from which address. Admins and owners can read it. Entries cannot be edited,
and you can filter them by person and by topic:

| Topic | Examples |
| --- | --- |
| Sign-in, members and tokens | Signing in, a changed password, invitations, a changed role, a token created or revoked |
| Runs, agents and pull requests | A run sent off, reviewed or delivered, a pull request opened or merged, a runner added |
| Settings and connections | Workspace settings, repositories, applications, integrations, webhooks, automations |
| Deletions and exports | A deleted issue or recording, an erased customer, an export |

## How long data is kept

Settings, Data and privacy, says how many days each kind of data stays. Everybody can read it, and only an owner can change it.

| Data | Default | Shortest |
| --- | --- | --- |
| Session recordings | 30 days | 1 day |
| Diagnostics: console messages, network requests and errors | 90 days | 1 day |
| Run logs: what an agent did, step by step | 180 days | 1 day |
| Audit log | 365 days | 30 days |

The longest is 3,650 days. HELIX deletes older data once a day. Issues, feedback, comments and documents stay until somebody
deletes them, and so do the result, the diff and the review of a run.

> [!IMPORTANT]
> Choosing fewer days deletes what is older within a day. This cannot be undone.
