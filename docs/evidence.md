# Evidence

A coding agent can say that all tests pass when they do not. HELIX writes that down as what it is, the agent's word, and
then finds out for itself. What a change has shown is kept in six separate levels.

## The six levels

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/claim-dark.webp">
  <img src="images/claim-light.webp" alt="A run where the agent reported success and the checks of HELIX did not pass. The failing test is quoted under exit code 1.">
</picture>

| Level | What it means | Who can write it |
| --- | --- | --- |
| Agent report | What the agent says it did. A claim, not proof. | The agent |
| Automated tests | HELIX ran the repository's checks in the agent's working copy and recorded the exit codes. | The runner |
| Checks in a clean checkout | HELIX ran the checks again in a clean checkout of the proposed commit, away from the agent. | The runner, or GitHub through a signed webhook |
| Human approval | A person reviewed the change and approved this exact commit. | A person |
| Deployment | The change was reported as deployed. | A person, your pipeline, or GitHub |
| Confirmed resolution | Someone confirmed that the original problem is gone. | A person |

No level is ever worked out from another. Passing tests do not approve a change, and a deployment does not say that the
problem is gone. The server checks who may write a level each time something is written, so an agent can only ever fill in the
first one.

## What each level can say

A level is **waiting**, **running**, **passed**, **failed**, **skipped** or **out of date**. It goes out of date when the commit
it was about is no longer the latest one, so an approval never slides over to code that nobody has read.

Checks are the setup, lint, build and test commands in the repository's settings. HELIX keeps each command, its exit code, how long
it took and the end of its output. If a check already failed before the change, HELIX says so and does not blame the change.

If a run may not use commands, HELIX does not run the checks by itself, because they run code the agent wrote. The run then says
that nothing was tested. A person can still start the checks with "Verify again".

## What HELIX points out

Before you read a diff, HELIX lists what deserves a look. It works these out from the diff and the log, never from what the agent
says:

- The agent reported success, but HELIX's checks did not pass
- Tests were removed or skipped, or existing tests were changed
- No test file was added or changed, or there is no test command at all
- A script that the checks run was changed
- Files outside the allowed paths were changed
- Build or CI configuration, or dependencies, were changed
- The diff may contain a credential
- The change is large, or the agent repeated the same action several times
- A commit message can close issues on GitHub

## What this does not prove

Passing checks say that your tests pass, not that they test the right thing. A clean checkout removes leftovers of the
agent's work, and it runs on the same machine. The last two levels exist because only you and your users can tell whether the problem
is gone.

The rules are in [lifecycle.ts](../packages/contracts/src/lifecycle.ts).
