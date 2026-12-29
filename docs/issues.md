# Issues

Create issues, keep them in order, and find everything that is known about a problem in one place.

## Create an issue

Press <kbd>C</kbd> anywhere, or choose "New issue". You need a project first.

Write a title that says what is wrong or what is needed, and describe the rest in Markdown. You can paste or drop files into the
description. Once the title says enough, "Already reported?" shows up to three similar open issues.

A new issue is a bug in triage with no priority, in the project you used last. Change that below the text. <kbd>Ctrl</kbd> <kbd>Enter</kbd> creates the
issue. <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Enter</kbd> creates it and starts another. If you close the form, HELIX keeps the text.

Issues also come from other places:

- a customer report, or several at once. See [Feedback](feedback.md).
- an error in one of your applications
- the "+" at the top of a board column
- a coding agent, with the `create_issue` tool. See [MCP](mcp.md).
- the API, with `POST /api/v1/issues`

Each issue gets a number in its project, such as HEL-42. Moving it to another project gives it a new number there.

## Statuses

| Status | Counts as | In a filter |
| --- | --- | --- |
| Triage | Open | `status:triage` |
| Backlog | Open | `status:backlog` |
| To do | Open | `status:todo` |
| In progress | Open | `status:in_progress` |
| In review | Open | `status:in_review` |
| Resolved | Not open | `status:resolved` |
| Closed | Not open | `status:closed` |

Change the status with <kbd>S</kbd>. An issue that is opened again after it was resolved or closed shows how often that happened.

### Closed reasons

A closed issue always has a reason.

| Reason | How to set it |
| --- | --- |
| Won't fix | "Closed as won't fix" in the status menu |
| Cannot reproduce | "Closed, cannot reproduce" in the status menu |
| Not a bug | "Closed, not a bug" in the status menu |
| Duplicate | "Mark as duplicate of" (<kbd>Shift</kbd> <kbd>X</kbd>), then choose the original |

> [!NOTE]
> The status of an issue and the state of an agent run are separate. A run that finishes does not resolve the issue. A setting of the
> workspace can move issues to In progress and In review as runs move. It is off at first.

## Properties

| Property | Values | Key |
| --- | --- | --- |
| Type | Bug, Feature, Task | |
| Priority | Urgent, High, Medium, Low, No priority | <kbd>P</kbd> |
| Severity | Critical, Major, Minor, Trivial, No severity | <kbd>Shift</kbd> <kbd>S</kbd> |
| Assignee | One person, or nobody | <kbd>A</kbd>, or <kbd>I</kbd> for yourself |
| Labels | Any number up to 30 | <kbd>L</kbd> |
| Project | One project | <kbd>Shift</kbd> <kbd>P</kbd> |
| Parent | One issue | <kbd>Shift</kbd> <kbd>M</kbd> |
| Due date | A day | |

For a due date, choose a suggestion such as Tomorrow or "In two weeks", or type one: `2026-05-01`, `friday` or `3 weeks`. An issue is
overdue when that day has ended and the issue is still open.

Environment, reporter and the dates of creation and resolution are shown, but not changed here.

## Connect issues

These commands are in the command bar and in the menu you get by right-clicking an issue.

| Command | What it does |
| --- | --- |
| Set parent issue | Puts the issue under another one |
| Create sub-issue | Starts a new issue under this one. The parent shows how many are done. |
| Relate to issue | Links two issues that have something to do with each other |
| Mark as blocking | Says that another issue has to wait for this one |
| Mark as duplicate of | Closes this issue as a duplicate. Its customer reports follow the original. |

## What an issue gathers

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/issue-dark.webp">
  <img src="images/issue-light.webp" alt="An issue with its steps, four replays, its properties and what it is related to.">
</picture>

The page of an issue collects what is known about the problem:

- **What was captured**: files, session recordings and diagnostics from the linked reports and errors
- **Where it happened**: the environment of the report
- **Relations** and **Sub-issues**
- **Agent runs**: every run, its evidence and its pull request. "Resolve now" (<kbd>R</kbd>) starts one. See [Agent runs](agent-runs.md).
- **Reported by**: the customers and errors behind it
- the timeline, with every change and comment

Click the title or the description to edit it.

## Comments

Press <kbd>M</kbd> to add a comment. Comments use Markdown, and files can be pasted or dropped. You can edit and delete your own comments.

Someone you mention in a comment or a description gets a notification in their inbox. So does someone you assign an
issue to.

## Change several issues at once

Select issues with <kbd>X</kbd>, extend the selection with <kbd>Shift</kbd> <kbd>Down</kbd> or <kbd>Shift</kbd> <kbd>Up</kbd>, or take the whole list with <kbd>Ctrl</kbd> <kbd>A</kbd>. The bar that
appears changes the status, priority, assignee and labels of all of them.

Other commands also apply to the whole selection: severity, type, due date, project, parent and duplicate. Find them with <kbd>Ctrl</kbd> <kbd>J</kbd>.
Renaming, relating and deleting work on one issue at a time.

A script can do the same with `POST /api/v1/issues/bulk`, for up to 500 issues. Either all of them change or none.

## Lists and boards

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/issues-dark.webp">
  <img src="images/issues-light.webp" alt="The list of open issues, grouped by status, with labels, numbers of reports and projects.">
</picture>

The Issues page has the tabs Open, Mine, Triage, Closed and All. Press <kbd>F</kbd> to filter a tab. [Search and filters](search.md) explains
what you can type.

"Display" decides how the issues are shown:

| Setting | Options |
| --- | --- |
| Layout | List or Board. <kbd>V</kbd> switches. |
| Group by, or Columns on a board | No groups, Status, Priority, Severity, Assignee, Project, Label |
| Sort by | Priority, Severity, Status, Last change, Created, Due date, By hand |
| Reverse order, Show empty groups | On or off |
| Columns in a row | Priority, Number, Status, Labels, Project, Agent run, Reports, Severity, Assignee, Last change, Created |

Your browser remembers these choices for each place.

### Move cards on a board

Drag a card to another column to change what the column stands for, such as its status or assignee. With the keyboard, <kbd>Shift</kbd> <kbd>Right</kbd> and
<kbd>Shift</kbd> <kbd>Left</kbd> move the card. Cards cannot be moved between columns when these are labels. Sort "By hand" to keep cards in the order
you drop them.

A card dropped in the Closed column is closed as "Won't fix". To give another reason, use <kbd>S</kbd> instead.

### Save a view

Filter and arrange the list, then choose "Save view" or press <kbd>Ctrl</kbd> <kbd>S</kbd>. Give it a name and decide whether to share it with the
workspace. It becomes a tab beside the others.

If you change a view of your own, "Save changes" keeps the change and "Reset" goes back. Deleting a view leaves its issues alone.

## Delete an issue

"Delete issue" removes the issue with its comments, history and runs. It needs the role of admin or owner. See [Roles](roles.md).

> [!WARNING]
> Deleting an issue cannot be undone. Close it instead if you want to keep the record.
