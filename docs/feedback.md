# Feedback

Collect what customers say, decide what to do with each report, and tell people when their problem is fixed.

## How reports come in

| Way | How it works |
| --- | --- |
| Widget | A button on your site. The customer chooses Problem, Idea or Other and writes a message. |
| By hand | Someone in the team records what a customer said by email, on a call, in a chat or in person. |
| API | A script or service sends `POST /api/v1/feedback` with an API token. |
| MCP | A coding agent stores what a customer said with the `record_feedback` tool. See [MCP](mcp.md). |

Every report belongs to a project.

### Add the widget to a site

Create an application in a project and copy its public key. Put the script before `</body>`, and list the addresses of your site
under **Allowed sites** of the application.

```html
<script src="https://helix.example.com/widget/widget.js"
        data-key="hlx_pub_…" async></script>
```

The settings of an application decide whether sessions are recorded (off, ask first, or always), whether the customer is asked for an
email address, and which of your own questions are shown. The [widget guide](../packages/widget/README.md) has all of it.

### Record feedback by hand

Choose "Record feedback" on the Feedback page, on the page of a customer, or in the command bar. Fill in:

- **What they said**, up to 20,000 characters. You can paste or drop files into it.
- **Who**. Find a person or add a new one. An email address is optional, but without it nobody can write to them when this is fixed.
- **Project**
- **What it is**: Problem, Request or Comment.
- **How it arrived**: Email, Call, Chat or In person.

<kbd>Ctrl</kbd> <kbd>Enter</kbd> saves it. If you close the form before that, HELIX keeps the text for next time.

## What a report holds

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/feedback-dark.webp">
  <img src="images/feedback-light.webp" alt="The feedback list beside one report. Under the words of the customer are three issues that read like it.">
</picture>

The message is shown exactly as it was written, as plain text. HELIX makes the title from the first sentence. Next to it:

| Part | What is in it |
| --- | --- |
| Properties | From, Kind, Project, Came by and Received |
| Where it happened | Environment, release, address of the page, browser, system, device, window size and language |
| Their answers | Answers to your own questions in the widget |
| What was captured | Files, the recording, console messages, requests, errors, clicks and page changes |
| They also wrote | Other reports from the same person |

What was captured depends on how the report came in and on the settings of the widget. Below it is a timeline, where the team can
comment.

## Work through new reports

Open Feedback with <kbd>G</kbd> <kbd>F</kbd>. Every report is in exactly one of four tabs: New, Linked, "Fixed, not told" or Closed.

| Tab | What is in it |
| --- | --- |
| New | Nobody has decided about these yet |
| Linked | On an issue that is still open, grouped under that issue |
| Fixed, not told | The issue is resolved, and a customer you know has not heard about it |
| Closed | Dismissed, fixed and told, fixed with no known sender, or on an issue that was closed without a fix |
| All | Every report |
| Errors | Errors from your connected applications. See [Application errors](#application-errors). |

The sort menu offers "Newest first", "Oldest first" and "Most valuable", which uses the yearly value of the customer. The list
can be filtered too, for example with `source:widget has:recording`. [Search and filters](search.md) lists the fields.

For each new report, choose one of these. The next report then opens by itself.

- **Create issue** (<kbd>C</kbd>) starts an issue in triage with the whole message, where it happened and what was captured. The form also
  offers similar new reports, so that you can put them on the same issue.
- **Link** (<kbd>L</kbd>) puts the report on an issue that already exists. Likely ones come first, marked "Similar".
- **Dismiss** (<kbd>Backspace</kbd>) closes the report without an issue. "Dismiss with reason" (<kbd>Shift</kbd> <kbd>Backspace</kbd>) keeps a reason such as
  "Already answered" or "Works as intended" as a comment on the report.

Select several reports with <kbd>X</kbd> to link, dismiss or turn them into one issue together.

> [!TIP]
> You can change your mind. "Unlink" and "Put back" (<kbd>U</kbd>) return a report to New, and "Move" puts it on another issue.

### Similar reports

"Same problem?" shows issues that read like the report and why HELIX thinks so, for example "Both mention" and the words they share.
"Others who may mean the same" shows reports that are not on an issue yet. Both are suggestions. HELIX links nothing until you choose
"Link".

If an issue is marked as a duplicate, its reports follow the original issue.

## Tell customers

Open a report whose issue is resolved and choose "Tell the customer" (<kbd>T</kbd>). While the issue is still open, the button says "Send an
update". HELIX fills in a message that fits the state of the issue. You can change it, and send it to everyone who reported the problem
or only to this person.

Sending needs an email service under Integrations. Each address gets one email, however many reports it sent. People without an address
are left out, and the form says how many.

Without an email service, copy the message and the addresses, write to people yourself, and choose "I told them". HELIX then records that
they know, and sends nothing.

## Customers

Choose "Customers" on the Feedback page, or press <kbd>G</kbd> <kbd>C</kbd>. People appear there with their first report. "Add customer" adds one by
hand, with a name, email, company, plan and yearly value.

The page of a customer shows what they wrote, which open issues they are waiting for, and under "Fixed, and they do not know yet" what
you can tell them.

What the widget says about a person is not checked. It can fill in what HELIX does not know yet, but it never changes a name, address or
plan that is already there.

## Session replay

If a session was recorded, open it from the report. "What happened" lists the steps and follows the replay. You can jump from problem to
problem, comment at a moment, and copy a link that opens there.

Masked text shows as dots. It was replaced in the browser of the visitor and never sent. Everything typed into a field is always masked.

## Application errors

The Errors tab groups errors that are the same, and shows whether each group is on an issue. Create an issue from an error, link it to
one, or choose "Ignore". HELIX keeps counting an ignored error, but does not say when it spikes or comes back.

If an error returns after its issue was resolved, HELIX offers to reopen the issue.

## Privacy

HELIX deletes recordings after 30 days and diagnostics after 90 days, unless you change this in Settings, under Data and privacy. "Delete
recording" removes a single recording earlier. The report keeps its text, errors and requests.

To forget a person, open their page and choose "Erase customer" under Personal data. This deletes:

- their name, email, company, plan and yearly value
- every recording of their sessions
- the files, diagnostics and page details of their reports

What they wrote stays as text, without their name and addresses. HELIX also removes these from the issues made from their reports, and
from the comments, agent runs and pull requests of those issues.

> [!WARNING]
> Erasing a customer cannot be undone, and nobody can tell them when their problem is fixed.

Deleting a recording and erasing a customer need the role of admin or owner. See [Roles](roles.md).
