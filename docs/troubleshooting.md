# Troubleshooting

Start from what you see. Each part says what causes it and how to fix it.

Two places tell you most. Settings, About HELIX, shows whether the database and the file storage work. The log of the server has
the rest. With Docker, `docker compose logs helix` shows it.

## HELIX does not start

**`Configuration problem:`** is followed by one line for each setting that is not valid. Correct it in `.env` and start again.
[Configuration](configuration.md) lists what each one takes.

**`HELIX_SECRET_KEY must be 32 bytes, as 64 hex characters or base64.`** Make a key with `openssl rand -hex 32`. If HELIX ran
before without this setting, use the key in `secret.key` in the data folder instead. With a new key, stored credentials cannot
be read any more.

**`Set POSTGRES_PASSWORD in .env`** comes from Docker Compose. The file has to be next to `compose.yaml`.

### The embedded database is in use

> Another HELIX process (number 4321) is using the database in /home/ann/helix/apps/api/.helix/db. Stop it first. If it is not HELIX,
> delete /home/ann/helix/apps/api/.helix/db.lock.

The embedded database belongs to one program at a time. Another terminal may still run `pnpm dev` or `pnpm start`, or you ran a
command such as `pnpm reset-password` while HELIX was running. Stop the other one first.

After a crash HELIX sorts this out by itself, which can take up to 10 seconds. Delete the lock file only when you are sure that
nothing uses the folder.

## Signing in

### Changes are refused with "Cross-site request blocked"

> Cross-site request blocked. If HELIX runs behind a proxy, set PUBLIC_URL to the address people use.

HELIX accepts changes only from its own address. Set `PUBLIC_URL` to exactly what people see in the browser, with `https://` and
with the port if there is one.

### You sign in and are back at the sign-in page

When `PUBLIC_URL` starts with `https://`, the sign-in cookie is sent over HTTPS only. Opening the same server over plain
`http://` then loses it. Open HELIX at the address in `PUBLIC_URL`. If you really use plain HTTP, `PUBLIC_URL` has to say
`http://`.

### Links in emails and invitations lead to localhost

`PUBLIC_URL` is not set, so HELIX uses `http://localhost` and its port. Set it and restart. Make a new link for invitations that
have already been sent.

### "Too many requests. Wait a moment and try again."

Signing in is limited to 10 tries a minute for each address. Behind a proxy without `TRUST_PROXY`, everybody seems to come from
the address of the proxy and shares that limit. Set `TRUST_PROXY=1`, or the number of proxies you have.

## A forgotten password without email

"Forgot password?" cannot send a link when no email server is connected. The people who may help are told in their HELIX inbox
instead.

- **An admin** opens Settings, Members, and chooses "Make a password link" in the menu of the person.
- **For the only owner,** or when nobody else may help, make the link on the server:

```bash
docker compose exec helix node reset-password.js you@example.com
```

Without Docker, run `pnpm reset-password you@example.com`. Stop HELIX first if it uses the embedded database, and start it again
before you open the link. The link works once, for a day. [Self-hosting](self-hosting.md#a-forgotten-password) has the rules
behind this.

## Live updates do not arrive

The dot beside your name in the sidebar says "Connecting" or "Offline. Changes are kept and sent later.", and changes by others
show up only after a reload.

Live updates are one long response. A proxy that buffers it keeps the changes to itself, and one with a short time limit cuts it
off. For nginx:

```nginx title="nginx.conf"
location / {
	proxy_pass http://127.0.0.1:4000;
	proxy_buffering off;
	proxy_read_timeout 1h;
}
```

With Caddy, add `flush_interval -1`. [Self-hosting](self-hosting.md#https) has both in full. To see whether the proxy is the
cause, open the stream with an [API token](api.md#authentication). `event: hello` has to appear at once:

```bash
curl -N https://helix.example.com/api/v1/sync/stream \
  -H "Authorization: Bearer $HELIX_TOKEN"
```

If it appears only when you ask HELIX directly, on port 4000, the proxy holds it back.

## Uploads are refused

**"The file could not be stored."** or a report from the widget that fails only with files: nginx accepts 1 MB by default and
refuses the rest before HELIX sees it. Set `client_max_body_size 80m;` in the `server` block. Runners send up to 64 MB at once,
so a lower limit can stop them too.

**"A file can be up to 25 MB"** comes from HELIX itself. The widget accepts 5 files of up to 10 MB each.

**"This application has received too many files today."** One application may send 2 GB of files and recordings in 24 hours.
Reports without files still arrive.

## Files cannot be stored

The log says `files cannot be stored: check STORAGE_URL and the S3 settings` when HELIX starts, and Settings, About HELIX, shows
File storage as "Not reachable". The log line also has the error itself.

- **A folder:** the user that runs HELIX has to be able to write to it, and the disk must not be full.
- **A bucket:** it has to exist, and both keys have to be set. On AWS check `S3_REGION`. For any other store set `S3_ENDPOINT`, and
  `S3_FORCE_PATH_STYLE=false` if it wants the bucket in the host name.
- **`STORAGE_URL must start with file: or s3://`:** the setting is an address and not a path.

## The widget button does not appear

Open the console of the browser on your site. The widget says there why it did not start:

| Message | Fix |
| --- | --- |
| `[Helix] The widget is not available: This site may not send feedback to this application` | Add the site to **Allowed sites** of the application, with `https://` and without a path. `https://*.example.com` covers the names in front of `example.com`, but not `example.com` itself. |
| `[Helix] The widget is not available: This key is not valid` | Copy the public key of the application again. It changes when somebody replaces it. |
| `[Helix] init needs a key and a host` | Give `init` both, or set `data-key` on the script tag. |

Without such a message, check these:

- **The script was blocked.** A Content Security Policy has to allow your HELIX address in `script-src` and `connect-src`.
- **`data-trigger="hidden"` is set.** Then there is no button, and your page opens the widget with `Helix.open()`.
- **HELIX runs on your own computer.** Browsers do not let a public site reach `localhost`. Try it with a page on the same computer.

[The widget's README](../packages/widget/README.md) has all options.

## A runner does not pick up work

Start with `doctor` on the machine of the runner, with the same variables and options as the runner. It checks Node.js, git, the
work folder, the agents and the connection, and says what to do about each `fail`:

```bash
node apps/runner/dist/main.js doctor
```

Then look at what the run says it is waiting for:

| The run says | Cause and fix |
| --- | --- |
| `Waiting for a local runner with Claude Code. None was online when this was queued` | No runner of that environment, `local` or `cloud`, is online with that agent. Start one, or run it again with another environment or agent. |
| `Waiting for build-1, which was offline when this was queued` | The run was sent to that runner only. Start it. |
| `Waiting for build-1, which did not have Codex when this was queued` | Install the agent there. If the runner was started with `--agents`, that list has to include it. |

HELIX shows a runner as offline 90 seconds after it last heard from it. A runner works on one agent run at a time unless you
start it with a higher `--concurrency`, so the run may also be waiting for its turn.

### Messages of the runner

**`This token is not valid here, or it has expired or been revoked`** The runner was removed or its token was revoked. Add a
runner under Agents and use the token it shows.

**`This runner does not allow /srv/shop. To allow it, start the runner with --allow-path "/srv/shop" on its own machine.`**
Local repositories are refused until you allow their folder.

**`Another runner is already using ...`** Two runners need a work folder each. Choose another with `--work-dir`.

**`... sends the runner on to ...`** The address redirects, often from `http://` to `https://`. Set `HELIX_URL` to the final
address.

**`Runner 0.1.0 does not understand this HELIX server.`** Build the runner again from the same version as the server.

## The agent is not signed in

`doctor` and the run say so. Sign in on the machine of the runner, with the account that the runner uses, or set a key for the
runner and restart it.

| Agent | Sign in with | Or set |
| --- | --- | --- |
| Claude Code | `claude`, once | `ANTHROPIC_API_KEY` |
| Codex | `codex login` | `CODEX_API_KEY` or `OPENAI_API_KEY` |
| Cursor | `cursor-agent login` | `CURSOR_API_KEY` |

A runner in a container takes the keys from `.env`.

## An address on your private network is refused

> ghe.internal is on a private network. Set ALLOW_PRIVATE_NETWORK=true if this server should reach it.

HELIX does not call private addresses, so that nobody can use a webhook to reach your internal services. If a webhook, an AI
model or GitHub Enterprise really is there, set `ALLOW_PRIVATE_NETWORK=true` and restart.

> [!WARNING]
> This opens the whole private network of the server to everybody who can add webhooks and connections: admins, owners and API tokens with
> `integrations.manage`.

## Webhooks fail

Open Integrations and look at the recent deliveries of the webhook. Each has its status and the reason. "Send a test" tries once
and shows the answer at once.

| Reason | Fix |
| --- | --- |
| `The receiver answered with status 500` | Anything outside 200 to 299 is a failure, and so is a redirect. Enter the final address, and look in the log of the receiver. |
| `No answer within 10 seconds` | Answer first and do the work afterwards. |
| `... is on a private network. ...` | See [the section above](#an-address-on-your-private-network-is-refused). |
| `The signing secret cannot be read, because this server's secret key changed.` | Delete the webhook and add it again. |
| `The webhook was turned off` | Turn it on again. |

HELIX tries again after 10 seconds, 1 minute, 5 minutes, 30 minutes and 2 hours, then gives up. After 50 deliveries in a row
that never arrived, it turns the webhook off and tells the admins. Fix the receiver, then turn it on again.
[Webhooks](webhooks.md) shows how to check the signature.

## Stored credentials cannot be read

> The stored credential cannot be read, because this server's secret key changed. Enter it again.

The server uses another key than the one the credential was encrypted with, for example after a restore without `secret.key`.
Put the old key back as `HELIX_SECRET_KEY`, or enter the credentials again under Integrations.

## Still stuck

[Open an issue](https://github.com/dhruv-programmes/helix/issues) with the version from Settings, About HELIX, what you did, and
the line from the log. Report security problems [privately](../SECURITY.md) instead.
