# Search and filters

Find anything in HELIX, and narrow any list to what you need.

## The command bar

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/search-dark.webp">
  <img src="images/search-light.webp" alt="The command bar with the word checkout typed. It lists issues, a label and feedback, beside a preview of the first issue.">
</picture>

Press <kbd>Ctrl</kbd> <kbd>K</kbd> anywhere, also while you type in a field. <kbd>/</kbd> works too when you are not typing. The bar finds things and runs
commands.

Before you type, it shows what you opened recently, what you can create, where you can go and your last searches. As you type, it searches
these tabs:

| Tab | What it searches |
| --- | --- |
| Everything | All of the below |
| Issues | Issues |
| Feedback | Reports, customers and application errors |
| Runs | Agent runs, agents and runners |
| Code | Pull requests, commits, files and repositories |
| Documents | Documents |
| Commands | What you can do |

<kbd>Tab</kbd> goes to the next tab and <kbd>Shift</kbd> <kbd>Tab</kbd> back. Start with `>` to see only commands.

From three characters on, "In text and code" adds what was found inside comments, documents, logs and code, and "Activity" adds what
happened.

| Key | What it does |
| --- | --- |
| <kbd>Enter</kbd> | Open |
| <kbd>Ctrl</kbd> <kbd>Enter</kbd> | Open in a new tab |
| <kbd>Ctrl</kbd> <kbd>K</kbd> | Show what you can do with the chosen result |
| <kbd>Esc</kbd> | Clear the text, then close |

### Typing mistakes

The beginning of a word is enough, and small mistakes are forgiven. A missing letter, an extra one, a wrong one, or two neighbours in the
wrong order each count as one mistake.

| Word | Mistakes allowed |
| --- | --- |
| Up to 3 letters, or with a digit in it | None |
| 4 to 7 letters | One |
| 8 letters or more | Two |

### Plain sentences

You can also type what you want in English. HELIX uses fixed rules for this and no language model. It always shows the filter it made of
your words, so you can check it.

| You type | HELIX looks for |
| --- | --- |
| my urgent bugs | `is:mine priority:urgent type:bug` |
| issues older than 30 days | `created:<30d` |
| maya's tickets due this week | `assignee:maya due:this_week` |
| failed executions today | `state:failed finished:today` |
| claude runs waiting for review | `agent:claude state:ready` |
| PRs merged yesterday | `merged:yesterday` |
| feedback from acme with recordings | `customer:acme has:recording` |

Questions about the past work as well: "who closed HEL-42", "assigned to maya" or "pull requests merged by maya".

> [!NOTE]
> HELIX has to understand every word. If it does not, it searches for the words instead. Sentences with "not" or "or" are never turned
> into a filter. Write those as a filter yourself.

## Write a filter

A filter is a field, a colon and a value. Type it in the command bar, or in the filter bar of a list, which opens with <kbd>F</kbd> and suggests
fields and values. Words without a colon are searched for as text.

```query
is:open priority:urgent,high label:checkout timeout
```

This finds open issues that are urgent or high, have the label "checkout" and mention "timeout".

<!-- playground:query -->

| Write | To get | Example |
| --- | --- | --- |
| A space | Both must be true | `is:open is:mine` |
| `,` | Any of these | `status:todo,in_progress` |
| `-` in front | Everything except this | `-label:frontend` |
| `"…"` | A value with spaces or commas in it | `project:"web app"` |
| `>` `>=` `<` `<=` | A comparison | `priority:>=high` |
| `none` | What has no value | `assignee:none` |
| `me` | Yourself | `reporter:me` |

- Comparisons work for dates, numbers, priority and severity.
- Capitals, spaces, `_` and `-` in a value do not matter: `in_progress` and `"In progress"` are the same.
- The beginning of a value is enough. `status:in` finds both In progress and In review.
- Numbers can be short: `value:>10k` or `value:>=1.5m`.
- A word with a colon that is not a field is searched for as text.

### Dates

Dates are in your own time zone, and weeks start on Monday.

| Write | Meaning |
| --- | --- |
| `today`, `yesterday`, `tomorrow` | That day |
| `friday` | The last Friday, or for `due` the next one |
| `this_week`, `last_month`, `next_year` | This, last or next week, month or year |
| `2026-01-31`, `2026-01`, `2026` | That day, month or year |
| `7d` | The last 7 days, or for `due` the next 7 |

Lengths of time use `min`, `h`, `d`, `w`, `m` for months and `y`.

> [!TIP]
> `>` always means later. `created:>2026-01-31` is after that day, and `created:<30d` is more than 30 days ago.

## Fields by list

"Also" lists other names for the same field. Fields marked with * accept `none`.

### Issues

| Field | Also | Values |
| --- | --- | --- |
| `is` | | `open`, `closed`, `mine`, `unassigned`, `overdue`, `blocked`, `duplicate`, `reopened` |
| `status` | `state` | `triage`, `backlog`, `todo`, `in_progress`, `in_review`, `resolved`, `closed` |
| `priority` | `prio` | `urgent`, `high`, `medium`, `low`, `none` |
| `severity` * | `sev` | `critical`, `major`, `minor`, `trivial` |
| `type` | `kind` | `bug`, `feature`, `task` |
| `assignee` * | `assigned`, `owner` | A person |
| `reporter` | `author`, `by` | A person |
| `label` * | `labels`, `tag`, `tags` | A label |
| `project` | `proj` | The name or key of a project |
| `execution` * | | The state of the latest run, as `state` under [Agent runs](#agent-runs) |
| `has`, `no` | `without` for `no` | `assignee`, `label`, `feedback`, `execution`, `due`, `severity`, `priority`, `comments`, `parent`, `environment` |
| `created`, `updated`, `resolved` | | A date |
| `due` * | | A date |
| `environment` * | `env` | Text |
| `reason` * | | `wont_fix`, `duplicate`, `cannot_reproduce`, `not_a_bug` |
| `feedback`, `comments` | | How many |
| `occurrences` | `count` | How many |

### Feedback

| Field | Also | Values |
| --- | --- | --- |
| `is` | | `new`, `linked`, `dismissed`, `notified` |
| `status` | `state` | `new`, `linked`, `dismissed` |
| `kind` | `type` | `bug` for Problem, `feature` for Request, `general` for Comment |
| `source` | | `widget`, `email`, `api`, `webhook`, `manual` |
| `project` | `proj` | The name or key of a project |
| `customer` * | | A name, company or email address |
| `plan` * | | The plan of the customer |
| `has`, `no` | `without` for `no` | `issue`, `customer`, `recording`, `attachment`, `errors` |
| `created`, `updated` | | A date |
| `errors` | | How many |

### Agent runs

| Field | Also | Values |
| --- | --- | --- |
| `is` | | `active`, `finished`, `mine`, `reviewed`, `flagged`, `judged`, `failing` |
| `state` | `status` | `queued`, `preparing`, `running`, `paused`, `verifying`, `ready`, `completed`, `failed`, `canceled` |
| `agent` | | An agent |
| `project` | `proj` | The name or key of a project |
| `by` | `author`, `reporter` | The person who started it |
| `review` * | | `approved`, `changes_requested`, `rejected` |
| `checks` * | `tests` | `pending`, `running`, `passed`, `failed`, `skipped`, `stale` |
| `flag` * | `flags` | What HELIX pointed out, such as `tests_deleted`, `out_of_scope` or `possible_secret` |
| `reason` * | `failure` | Why it failed, such as `timeout`, `setup_failed` or `needs_answer` |
| `environment` | `env` | `local`, `cloud` |
| `branch` * | | Text |
| `has`, `no` | `without` for `no` | `changes`, `pr`, `flags`, `review` |
| `created`, `started`, `finished`, `updated` | | A date |
| `files` | | How many files changed |
| `cost` | | Dollars |

### Pull requests

| Field | Also | Values |
| --- | --- | --- |
| `is` | | `open`, `closed`, `merged`, `draft`, `mine` |
| `state` | `status` | `draft`, `open`, `merged`, `closed` |
| `project` | `proj` | The name or key of a project |
| `author` | `by` | A person |
| `review` * | | `approved`, `changes_requested`, `rejected` |
| `checks` * | `tests` | `pending`, `running`, `passed`, `failed`, `skipped`, `stale` |
| `branch` | `head` | Text |
| `base` | | Text |
| `has`, `no` | `without` for `no` | `issue`, `execution`, `review` |
| `created`, `updated`, `merged` | | A date |
| `files` | | How many files changed |
| `lines` | `size` | How many lines were added and removed |

### Customers

| Field | Also | Values |
| --- | --- | --- |
| `plan` * | | A plan |
| `company` * | | Text |
| `value` | | Yearly value |
| `feedback` | | How many reports |
| `has`, `no` | `without` for `no` | `feedback`, `email`, `company`, `plan`, `value` |
| `seen`, `created`, `updated` | | A date |
