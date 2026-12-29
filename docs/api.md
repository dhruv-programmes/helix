# HTTP API

Call HELIX from a script: sign in with a token, make a first request, handle errors and pages, and follow live changes.

The web app uses the same API. A script can do what the scopes of its token allow, and a few things need a signed-in person.

## Base address

Every JSON endpoint is under `/api/v1` on the address where you open HELIX, such as `https://helix.example.com/api/v1`. Paths on
this page start after that.

Requests and answers are JSON in UTF-8. Send `Content-Type: application/json` with a body. A JSON body can be up to 2 MB. Times
are ISO 8601 in UTC, such as `2026-03-02T09:30:00.000Z`.

## Authentication

1. Open Settings, API tokens. You need to be an admin or an owner.
2. Choose "New token", give it a name that says what uses it, and choose when it expires.
3. Tick only the scopes it needs. `workspace.read` is chosen to begin with.
4. Copy the token. HELIX shows it once and keeps only a hash of it.

A token starts with `hlx_api_` and belongs to one workspace, so no request has to name the workspace. [Roles and
permissions](roles.md#api-tokens) lists the scopes and what a token can never do.

Send the token with each request, as `Authorization: Bearer hlx_api_...`.

> [!WARNING]
> A token opens your workspace to whoever has it. Keep it in an environment variable or a secret store, not in code or in a page that a
> browser loads.

## Your first request

Read an issue by the identifier you see on screen, or by its id. This needs `workspace.read`.

```bash
export HELIX_TOKEN=hlx_api_...
curl https://helix.example.com/api/v1/issues/HEL-42 \
  -H "Authorization: Bearer $HELIX_TOKEN"
```

```json
{
  "id": "iss_01k2m3n4p5q6r7s8t9v0w1",
  "projectId": "prj_01k2m3n4p5q6r7s8t9v0w2",
  "number": 42, "identifier": "HEL-42",
  "title": "Pay now does nothing in Safari",
  "excerpt": "Nothing happens after a click on Pay now.",
  "type": "bug", "status": "triage", "closedReason": null,
  "priority": "high", "severity": "major",
  "reporter": {
    "type": "user",
    "id": "usr_01k2m3n4p5q6r7s8t9v0w3",
    "name": "Ann Lee"
  },
  "assigneeId": null, "labelIds": [], "parentId": null, "duplicateOfId": null,
  "environment": "production", "dueDate": null,
  "sortOrder": -1772443800000,
  "commentCount": 0, "feedbackCount": 0, "occurrenceCount": 0, "reopenedCount": 0,
  "latestExecutionId": null, "resolvedAt": null,
  "createdAt": "2026-03-02T09:30:00.000Z", "updatedAt": "2026-03-02T09:30:00.000Z",
  "description": "Nothing happens after a click on **Pay now**.",
  "environmentInfo": null
}
```

An answer is the object itself, without an envelope around it.

### Create something

This needs `issues.write`. Only `projectId` and `title` are required, and the answer has the same shape as above.

```bash
curl https://helix.example.com/api/v1/issues \
  -H "Authorization: Bearer $HELIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "projectId": "prj_01k2m3n4p5q6r7s8t9v0w2",
    "title": "Pay now does nothing in Safari",
    "type": "bug",
    "priority": "high"
  }'
```

`PATCH` changes only the fields you send.

### Find projects, people and lists

There is no endpoint that lists issues or projects one page at a time. `GET /sync/bootstrap` answers with everything a client
keeps in memory: `tables` holds `projects`, `users`, `labels`, `issues`, `feedback` and more. That answer can be large, so ask
for it once and follow the changes from there. `truncated` names the tables that were cut off at their limit.

To look for something, use `GET /search?q=pay+now`. It searches what the snapshot leaves out, such as descriptions and comments.

## Errors

Every error has the same shape. `message` is written for people. `fields` is there when a certain input is the problem, and maps
its path to what is wrong.

```json
{
  "error": {
    "code": "forbidden",
    "message": "You cannot give a token access you do not have: workspace.manage",
    "fields": { "scopes": "More than your own access" }
  }
}
```

Decide by `code`, not by the message.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | Some of the input is not valid. |
| 401 | `unauthorized` | There is no token, or it is wrong, expired or revoked. Also when an endpoint needs a signed-in person. |
| 403 | `forbidden` | The token does not have the scope, or the action is not for tokens. |
| 404 | `not_found` | It does not exist, or it belongs to another workspace. |
| 409 | `conflict` | The change does not fit the current state. |
| 409 | `stale` | What you acted on has changed since you read it. Read it again and decide again. |
| 409 | `workspace_changed` | Only for browsers: another tab switched to another workspace. |
| 413 | `too_large` | The body or a file is larger than HELIX accepts. |
| 429 | `rate_limited` | Too many requests. Wait and try again. |
| 500 | `internal` | Something went wrong on the server. The details are in its log. |
| 503 | `unavailable` | A service that HELIX needs for this did not answer, such as the AI provider. |

`GET /system/health` is the exception. It answers 503 with its usual body when the database cannot be reached.

## Paging

`GET /activity` and `GET /audit` return a page, newest first, as `{ "items": [], "nextCursor": "..." }`. Send `nextCursor` back as `cursor` to get the next page. `null` means there is no more. `limit` is from 1 to 200, and 50 if you
leave it out.

The log of a run, `GET /executions/:id/events`, counts instead. Send the last `seq` you have as `after`, and go on while
`hasMore` is true. There `limit` goes up to 2,000 and is 500 by default.

## Rate limits

An address may make 1,200 requests a minute. Some endpoints have a lower limit of their own:

| Requests | Limit a minute |
| --- | --- |
| Signing in, setting up, invitations and passwords | 10 |
| Uploading files | 120 |
| Refreshing a pull request from GitHub | 60 |
| Asking the assistant | 30 |
| Saving or testing an integration | 30 |
| Sending a test webhook | 20 |
| Exporting the workspace | 6 |

Answers carry `x-ratelimit-limit`, `x-ratelimit-remaining` and `x-ratelimit-reset`. A refused request also has `retry-after`, in
seconds.

## Ids

An id is a prefix of three letters, an underscore and 22 characters, such as `iss_01k2m3n4p5q6r7s8t9v0w1`. Ids sort by the time
they were made. Common prefixes are `iss` for an issue, `prj` for a project, `fbk` for feedback, `exe` for an agent run and
`usr` for a person.

You may choose the `id` yourself when you create an issue, comment, link, label, feedback, document or agent run. That makes a
repeated request safe. If the first answer got lost, the second request is refused with `conflict` and a message for `id` in
`fields`, which tells you that the object is stored.

## Mutation ids

A client that shows a change before the server has confirmed it can send `X-Mutation-Id` with the request: up to 64 letters,
digits, hyphens and underscores. The live stream repeats it as `mutationId` with the change, so the client knows which of its
own changes has arrived. It does not make a request safe to repeat. Use an `id` for that.

## Live stream

`GET /sync/stream` keeps one response open and sends each change as a server-sent event. It needs `workspace.read`.

```bash
curl -N "https://helix.example.com/api/v1/sync/stream?since=1042" \
  -H "Authorization: Bearer $HELIX_TOKEN"
```

```text
event: hello
data: {"seq":1042}

id: 1043
event: delta
data: {"seq":1043,"changes":[{"collection":"labels","op":"delete","id":"lbl_01k2m3n4p5q6r7s8t9v0w5"}],"mutationId":null}
```

1. Read `GET /sync/bootstrap` and keep its `seq`.
2. Open the stream with that number as `since`.
3. Apply each `delta`. An `upsert` carries the whole object in `data`, a `delete` only its id.
4. After a lost connection, open the stream again with the last `seq`, or send it as `Last-Event-ID`.

`seq` has no gaps, so you can tell when you missed something. The event `reset` means that the changes in between are too many
or too old to be sent: read the snapshot again. HELIX keeps changes for 3 days.

With `?execution=<id>` the stream sends `execution` events with the log of that one run instead. A comment line every 20 seconds
keeps the connection open.

To hear about events without an open connection, use [webhooks](webhooks.md).

## Files

These are not JSON, so they are not in the list below.

| Request | What it does |
| --- | --- |
| `POST /files?subjectType=issue&subjectId=<id>` | Uploads one file of up to 25 MB as `multipart/form-data`, in a part named `file`. `subjectType` is `issue`, `comment`, `feedback` or `document`. |
| `GET /files/<id>` | Downloads a file. |
| `GET /recordings/<id>/chunks/<seq>` | One part of a session recording. |

## OpenAPI

Your server describes its own API at `/api/openapi.json`, outside `/api/v1`. It needs no sign-in, so you can give the address to
a client generator. It always matches the version that is running. `POST /hooks/deploy` is in it too.
[Self-hosting](self-hosting.md#telling-helix-about-deployments) explains that one.

## Versions

> [!NOTE]
> HELIX is at version 0.1 and does not promise yet that the API stays as it is. Read the [changelog](../CHANGELOG.md) before you
> upgrade, and compare the OpenAPI document if a script depends on it.

`info.version` in the OpenAPI document is the version of HELIX. The `v1` in the address is the same for every release so far.

## Endpoints

These are all JSON endpoints, defined with their input and output in [endpoints.ts](../packages/contracts/src/endpoints.ts).

<!-- endpoints -->
