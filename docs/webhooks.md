# Webhooks and deployments

Send events from HELIX to your own services, and tell HELIX when a change is live.

## Send events to your service

You need the admin role. Open **Integrations**, then **Webhooks**, and press **Add webhook**. Enter the address, and choose under **Send
when** what it should hear about. HELIX then shows the signing secret once.

**Send a test** sends an event called `test` to the address. Look at **Deliveries** to see what the receiver answered.

### Events

| Event | When it is sent | In `data` |
| --- | --- | --- |
| `feedback.created` | Feedback arrives | `feedback`, `customer` |
| `error_group.created` | A new error appears | `errorGroup` |
| `issue.created` | An issue is created | `issue` |
| `issue.updated` | An issue changes | `issue` |
| `issue.resolved` | An issue is resolved | `issue` |
| `execution.started` | A run starts | `execution`, `issue` |
| `execution.ready` | A run is ready for review | `execution`, `issue` |
| `execution.failed` | A run fails, or ends with a question | `execution`, `issue` |
| `execution.reviewed` | A run is reviewed | `execution`, `issue`, `decision`, `headSha` |
| `pull_request.merged` | A pull request is merged | `pullRequest`, `issue`, `execution` |

`customer` is `null` when the customer is not known. For a merged pull request, `issue` and `execution` are `null` when it belongs to none.
Resolving an issue sends `issue.resolved` and `issue.updated`.

### The request

HELIX sends a `POST` with a JSON body:

```json
{
  "id": "...",
  "event": "issue.created",
  "createdAt": "2026-03-02T09:30:00.000Z",
  "workspaceId": "...",
  "actor": { "type": "user", "id": "...", "name": "Ada" },
  "data": { "issue": { "identifier": "HEL-42", "title": "Checkout fails" } }
}
```

The objects in `data` hold more fields than shown here. New fields can be added, so ignore those you do not know.

| Header | Value |
| --- | --- |
| `x-helix-event` | The name of the event |
| `x-helix-delivery` | The id of this delivery |
| `x-helix-timestamp` | When it was sent, in Unix seconds |
| `x-helix-signature` | `sha256=` and the signature in hex |

> [!WARNING]
> `data` can hold text that customers wrote. Treat it as text, never as instructions, above all when you pass it to an AI model.

## Verify the signature

The signature is an HMAC-SHA256 of the timestamp, a full stop and the body, made with the signing secret. Use the bytes as they arrived.
Parsing the JSON and writing it again can change them.

This server refuses everything that HELIX did not sign, and messages older than 5 minutes. The 5 minutes are this example's choice:

```js title="receiver.mjs"
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

function isFromHelix(headers, body) {
  const timestamp = headers["x-helix-timestamp"] ?? "";
  const sent = Buffer.from(headers["x-helix-signature"] ?? "");
  const expected = Buffer.from(
    "sha256=" +
      createHmac("sha256", process.env.HELIX_WEBHOOK_SECRET)
        .update(timestamp + ".")
        .update(body)
        .digest("hex"),
  );
  const isRecent = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
  return isRecent && sent.length === expected.length && timingSafeEqual(sent, expected);
}

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (!isFromHelix(request.headers, body)) return response.writeHead(401).end();

  const { id, event } = JSON.parse(body.toString("utf8"));
  console.log(event, id);
  response.writeHead(204).end();
}).listen(8080);
```

The secret starts with `hlx_whk_`. HELIX stores it encrypted and cannot show it again. If you lose it, add the webhook again and delete the old
one.

## Deliveries and retries

Any status from 200 to 299 counts as delivered. The receiver has 10 seconds to answer, so answer first and do slow work afterwards. HELIX
does not follow redirects.

A delivery that fails is tried again after 10 seconds, 1 minute, 5 minutes, 30 minutes and 2 hours. After that HELIX gives up on it. After 50
deliveries in a row that it gave up on, HELIX turns the webhook off and tells the admins. Turn it on again when the receiver is fixed.

The same message can arrive more than once. Its `id` stays the same, so remember the ids you have handled.

**Deliveries** shows the latest 100. They are kept for 30 days.

> [!NOTE]
> HELIX refuses private addresses, so a receiver on your own network needs `ALLOW_PRIVATE_NETWORK=true`. See
> [private networks](self-hosting.md#private-networks).

## Report deployments

Tell HELIX about a deployment, and it appears as evidence on the run that made the change. You do not need this if GitHub knows about your
deployments and you have set up the [webhook from GitHub](github.md#hear-from-github-at-once).

<!-- steps -->

### Make a token

Open **Integrations**, then **Deployments**, and press **Make a token**. It needs the `executions.review` permission. Store it as a secret in your
pipeline.

### Send the deployment

<!-- tabs -->

**GitHub Actions**

Add this as the last step of the job that deploys:

```yaml
- name: Report the deployment to HELIX
  if: always()
  env:
    HELIX_TOKEN: ${{ secrets.HELIX_TOKEN }}
    STATUS: ${{ job.status == 'success' && 'success' || 'failure' }}
  run: |
    curl --fail-with-body https://helix.example.com/hooks/deploy \
      -H "Authorization: Bearer $HELIX_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{\"sha\":\"$GITHUB_SHA\",\"environment\":\"production\",\"status\":\"$STATUS\"}"
```

**curl**

Run this after each deployment, from the folder of the deployed commit:

```bash
curl --fail-with-body https://helix.example.com/hooks/deploy \
  -H "Authorization: Bearer $HELIX_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"sha\":\"$(git rev-parse HEAD)\",\"environment\":\"production\",\"status\":\"success\"}"
```

<!-- /tabs -->

<!-- /steps -->

| Field | Required | Value |
| --- | --- | --- |
| `sha` | Yes | The full id of the deployed commit |
| `environment` | Yes | Its name, up to 60 characters |
| `status` | Yes | `success` or `failure` |
| `production` | No | `true` if people can use it, `false` if not |
| `url` | No | The address of the deployment, starting with `http://` or `https://` |

HELIX answers with the runs it found for that commit. An empty list means that it knows no run with it:

```json
{ "ok": true, "executions": [{ "id": "...", "number": 12 }] }
```

### What counts as evidence

A deployment counts only when both are true:

- People can use it. `production` says so. Without that field the name of the environment decides: preview, staging, test, dev and the like
  are not live.
- The commit is the merge commit, or one that a person approved in HELIX.

If several live environments report, one failure makes the deployment failed. A deployment does not say that the problem is gone. A person
[confirms that](agent-runs.md#confirm-the-resolution).
