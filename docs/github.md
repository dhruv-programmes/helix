# GitHub

Connect HELIX to GitHub, so that agents can work in your repositories and you can review and merge pull requests.

GitHub is optional. Without it, agents work in [repositories on a runner's machine](#work-without-github).

> [!WARNING]
> The connection has automated tests, but nobody has used it with a real repository on GitHub.com yet. The README says so under
> [Status](../README.md#status). Start with a repository where a mistake does little harm.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/integrations-dark.webp">
  <img src="images/integrations-light.webp" alt="The GitHub page under Integrations, with a field for the token and the permissions it needs.">
</picture>

## Connect GitHub

You need the admin role.

<!-- steps -->

### Create a token

A fine-grained token is the better choice, because you can limit it to the repositories agents may work in. With a machine account,
HELIX's work stays apart from yours.

<!-- tabs -->

**Fine-grained token**

| Repository permission | Access | What it is for |
| --- | --- | --- |
| Contents | Read and write | Fetch the code and push branches |
| Pull requests | Read and write | Open, follow and merge pull requests |
| Checks | Read | Show whether checks pass |
| Commit statuses | Read | Older kinds of checks |
| Deployments | Read | Optional. See deployments that GitHub knows of |
| Workflows | Read and write | Only if agents may change GitHub Actions files |

If GitHub does not offer you the permission for checks, use a classic token. Without it, HELIX shows the checks as unknown.

**Classic token**

| Scope | What it is for |
| --- | --- |
| `repo` | Code, pull requests, checks and deployments |
| `workflow` | Only if agents may change GitHub Actions files |

A classic token reaches every repository its account can reach.

<!-- /tabs -->

### Give it to HELIX

Open **Integrations**, then **GitHub**. Paste it into **Access token** and press **Connect GitHub**. HELIX tries the token before it saves
it.

### Check what it can see

**Ask GitHub** lists the repositories the token reaches, and whether HELIX can push to them or only read.

<!-- /steps -->

The token is stored encrypted and never shown again. HELIX checks it every 6 hours, and tells the admins when GitHub refuses it. Use
**Test** to check now, **Change** to replace it and **Disconnect** to remove it.

## Link a repository

HELIX does not import repositories by itself. Link each one to a project:

1. Open the project, then **Code**, and press **Link a repository**.
2. Choose **On GitHub** and pick the repository. HELIX fills in its default branch.
3. Press **Link repository**, then set the commands.

| Setting | What it does |
| --- | --- |
| Setup | Runs once in every fresh working copy |
| Lint, Build, Tests, Browser check | HELIX runs these after an agent has finished. Their exit codes are evidence |
| Time limit in minutes | A command that takes longer is stopped and counts as failed. From 1 to 120 |
| Never change | Files agents are told to leave alone. A run that changed one is flagged |
| Instructions for agents | Every agent that works here gets this |

> [!IMPORTANT]
> **Unlink repository** deletes its agent runs and pull requests from HELIX, with their logs and evidence. This cannot be undone. The
> repository itself is not touched.

## Hear from GitHub at once

Without a webhook, HELIX asks GitHub about open pull requests every 5 minutes. With one, changes arrive when they happen.

When you connect GitHub, HELIX shows a payload URL and a secret. The secret is shown once. **Make a new secret** replaces it. On GitHub,
open the settings of the repository or the organisation, then **Webhooks**, **Add webhook**:

| Field on GitHub | Value |
| --- | --- |
| Payload URL | The address HELIX shows, `https://helix.example.com/hooks/github/...` |
| Content type | `application/json` |
| Secret | The secret HELIX shows |
| Events | Choose individual events, listed below |

| Event | What it updates |
| --- | --- |
| Pull requests | Title, state and commits |
| Pull request reviews, Pull request review comments | Decisions and comments |
| Check suites, Check runs, Statuses | Whether the checks pass |
| Deployment statuses | Deployments, as evidence on the run |

HELIX verifies the signature of every message and refuses one that does not match. GitHub must be able to reach your server, so this does not
work on `localhost` or a private address.

## What is sent and received

**Sent to GitHub:** the branch with the approved commits, the pull request with its title and description, and a merge when you ask for it.
The description quotes what the agent reported, together with the evidence HELIX has. It is visible to everyone who can see the repository.

**Read from GitHub:** the repositories the token can see, and for linked ones the pull requests, their reviews and comments, checks and
deployments. Comments are taken only from owners, members and collaborators of the repository.

**Sent to a runner:** the token goes with each job on a GitHub repository, so that the runner can fetch and push.

## Pull requests

**Development** lists pull requests, from agents and from people. One made outside HELIX appears too, and is linked to an issue when its title,
description or branch contains the issue's identifier, such as `HEL-42`.

For an agent's change, the pull request is opened after a person approved the run. See [after approval](agent-runs.md#after-approval).

### Checks

Results from GitHub appear on the pull request. If they are about exactly the commit the agent proposed, they also count as evidence for
**Checks in a clean checkout**. See [evidence](evidence.md).

### Merge

The bar below the pull request says what stands in the way. Choose **Squash and merge** or **Merge with a merge commit**.

- Exactly this commit must be approved, in HELIX or on GitHub. New commits need a new approval.
- A draft cannot be merged. Mark it as ready on GitHub first.
- When a reviewer on GitHub asked for changes, that blocks the merge until they decide again, their review is dismissed, or someone approves
  the current commit in HELIX after that.
- Failed or unfinished checks do not block it, but HELIX names them before you confirm.

If someone asks for changes on GitHub, **Send the agent back** starts a run that adds commits to the same pull request.

## GitHub Enterprise Server

Enter the **API address** when you connect. It ends with `/api/v3`, such as `https://github.example.com/api/v3`. If your server is on a private
network, set `ALLOW_PRIVATE_NETWORK=true`. See [private networks](self-hosting.md#private-networks).

## Work without GitHub

A repository can also be a folder on the machine of a runner. In **Link a repository**, choose **On a runner's machine** and enter the full
path. The runner refuses the folder until you start it with permission for it:

```bash
node apps/runner/dist/main.js --allow-path '/srv/git/storefront'
```

Agents work in copies. The files and the branch you have checked out are not touched.

Pull requests for such a repository exist only in HELIX. When you merge one, the runner that holds the commits does it. It does not move the base
branch while that branch is checked out in your folder, so switch to another branch first. A draft becomes ready with **Mark as ready**.
