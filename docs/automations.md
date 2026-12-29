# Automations

Write rules that do the routine work when something happens, such as turning a new error into an issue.

Open **Automations**. Everyone can read the rules. Admins can write them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/automations-dark.webp">
  <img src="images/automations-light.webp" alt="Four automations, each written out as a sentence, with a switch and the number of times it ran.">
</picture>

## Write a rule

Press **New rule**, or start from an example. A rule reads as a sentence:

- **When** one thing happens, in any project or in one
- **If** all conditions hold. Without a condition the rule runs every time
- **Then** one or more actions

Beside the rule, HELIX shows how often it would have matched in the last 30 days. That preview does not exist for status changes, priority
changes and error spikes. **Create rule** saves it, and **Turn it on when it is saved** decides whether it starts at once. You can turn a
rule off and on later, rename, duplicate or delete it. Its history is deleted with it.

## Triggers

| When | What the conditions can look at |
| --- | --- |
| an issue is created | The issue |
| an issue changes status | The issue, **New status**, **Status before** |
| an issue changes priority | The issue, **New priority**, **Priority before** |
| feedback arrives | The feedback and its customer |
| a new kind of error appears | The error |
| an error suddenly happens more often | The error, and the issue if there is one |
| an agent run is ready for review | The run and its issue |
| an agent run fails | The run, **Why it failed**, and its issue |
| an agent run is approved | The run and its issue |
| a pull request is merged | The pull request, and its issue if it has one |

An error counts as happening more often when it occurred at least 10 times in the last hour and more than 5 times its usual rate. The same
error sets this off at most once in 6 hours. A run that ended with a question does not count as failed here.

## Conditions

| About | Fields |
| --- | --- |
| Issue | Type, Priority, Severity, Status, Labels, Assignee, Title, Reported by, Number of customer reports, Number of errors seen, Times reopened, Environment |
| Feedback | Kind, Source, What they wrote, Application, Errors captured with it |
| Customer | Plan, Yearly value, Company, Email address, Whether the customer is known |
| Error | Message, Where in the code, Application. For a spike also Times in the last hour and Times in total |
| Run | Agent, Repository, Files changed, Lines added, Started by. For a failed run also Why it failed |
| Pull request | Repository, Author, Merged into, Checks, Files changed, Whether it belongs to an issue |

How a field is compared depends on what it holds:

| Kind of field | Comparisons |
| --- | --- |
| A choice, such as priority | is, is any of, is not. If it can be empty: is set, is not set |
| Labels | include, include any of, do not include |
| Text | contains, is, is not. "Contains" ignores upper and lower case |
| Number | is more than, is less than, is |

A field that has no value matches nothing, except "is not set".

## Actions

| Action | Notes |
| --- | --- |
| Create an issue from it | Only for feedback and both error triggers. Always happens first, in the same or another project. Skipped if there is an issue already |
| Set the status | |
| Set the priority | |
| Assign the issue | To a person, or to nobody |
| Add a label | |
| Comment on the issue | The same text every time, as Markdown, up to 5,000 characters |
| Notify people | Up to 50 people, with a message of up to 500 characters |
| Start an agent | A chosen agent, on a local or a cloud runner |

An action that needs an issue is skipped when there is none. For feedback and errors, add **Create an issue from it** as well.

## Examples

**Start from an example** offers these. Parts that depend on your workspace are left open for you to fill in.

| Example | When | If | Then |
| --- | --- | --- | --- |
| Turn new errors into issues | a new kind of error appears | | Create an issue, priority high |
| Raise the alarm when an error spikes | an error suddenly happens more often | | Create an issue, priority urgent, notify you |
| Turn bug reports into issues | feedback arrives | its kind is a problem | Create an issue |
| Hear at once when an important customer writes | feedback arrives | the plan is one you choose | Notify you |
| Move an issue to review when an agent is done | an agent run is ready for review | | Status In review, notify you |
| Resolve an issue when its fix is merged | a pull request is merged | | Status Resolved |
| Let an agent try small bugs | an issue is created | it is a bug, of medium or low priority, with a label you choose | Start an agent |

Use "Resolve an issue when its fix is merged" only if merging also puts the change live for you.

## Rules that start agents

A rule can start an agent, but it never approves or merges anything. These limits hold:

- The run gets the agent's own permissions and limits. Set them on the page of the agent.
- The project must have exactly one repository, and the agent must be turned on.
- Nothing starts while an agent is already working on the issue.
- One rule starts at most 3 runs for the same issue.
- The person who saved the rule last must still be allowed to start agents.

> [!WARNING]
> Such a rule spends money without asking. Set a time limit on the agent, and a cost limit if the agent reports its cost, before you
> turn the rule on.

### Take care with customer text

Anyone who can send feedback can write text that tries to steer an agent. HELIX marks such text as untrusted in the brief. That helps, but
it is no guarantee, and an agent that is connected to HELIX can read your projects, including other feedback.

So keep a person between the report and the agent. Let one rule turn reports into issues. Let another start the agent when **an issue
changes status**, with the new status one that only your team sets after reading the issue. Make sure no other rule sets that status.

> [!IMPORTANT]
> There is no trigger for adding a label. A condition on a label is checked when the trigger happens, so with "an issue is created" the
> label must already be there at that moment.

## History and limits

The history of a rule lists its latest 100 results as **Applied**, **Skipped** or **Failed**, with the reason. Events that did not meet the
conditions are not listed. Results are deleted after 90 days.

- Rules run in the order they were created.
- The actions of a rule are applied together. If one fails, nothing is changed.
- You can only save a rule whose actions you may do yourself.
- Rules can set each other off, at most 3 in a row. HELIX stops the chain after that and records it as skipped.
- The editor warns about rules that undo each other, conditions that can never hold, and an agent whose runners are offline.
