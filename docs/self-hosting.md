# Running HELIX for a team

Put HELIX on your own server with HTTPS, keep backups, and upgrade it without surprises.

## What it needs

One container and Postgres 15 or later. Two processor cores and 1 GB of memory are a sensible start for a small team. Agents
do not run here: they run on machines you add as runners.

Settings go in a file named `.env` in the root of this repository. [.env.example](../.env.example) lists them all.

## HTTPS

`compose.yaml` publishes HELIX on this machine only. Put a reverse proxy with a certificate in front of it and set, in `.env`:

```ini title=".env"
PUBLIC_URL=https://helix.example.com
TRUST_PROXY=1
SETUP_TOKEN=a-long-random-text
```

`SETUP_TOKEN` keeps strangers from claiming the instance before you do. `TRUST_PROXY` is the number of proxies in a row in
front of HELIX. HELIX believes only what those wrote about a visitor's address, so a number that is too high lets visitors
invent theirs. A proxy that reaches HELIX from a public address has to be named by its address instead.

A proxy in front of HELIX must not buffer its live updates:

<!-- tabs -->

**Caddy**

This is the whole proxy:

```caddy title="Caddyfile"
helix.example.com {
	reverse_proxy localhost:4000 {
		flush_interval -1
	}
}
```

**nginx**

In the `server` block that has your certificate:

```nginx
location / {
	proxy_pass http://127.0.0.1:4000;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
	proxy_set_header X-Forwarded-Proto $scheme;
	proxy_buffering off;
	proxy_read_timeout 1h;
	client_max_body_size 80m;
}
```

<!-- /tabs -->

Live updates are one long response, so a proxy must not buffer or cut it off. Runners send up to 64 MB at once, and reports
with recordings and files are larger than the 1 MB nginx accepts by default.

## Without Docker

HELIX needs Node.js 22.12 or later, [pnpm](https://pnpm.io/installation) and a Postgres database whose owner is the user in the
address. In `.env`:

```ini title=".env"
DATABASE_URL=postgres://helix:password@localhost:5432/helix
PUBLIC_URL=https://helix.example.com
HELIX_DATA_DIR=/var/lib/helix
```

```bash
pnpm install
pnpm build
pnpm start     # http://localhost:4000, or the HELIX_PORT in .env
```

Let your system start `pnpm start` again after a crash or a reboot. Leave out `DATABASE_URL` only to try HELIX: the
embedded database it then uses cannot be moved to a Postgres server.

## Kubernetes

[docker/kubernetes.yaml](../docker/kubernetes.yaml) runs the same image next to a Postgres you already have. The first lines say
what to change. With files in a bucket you can run several replicas; they share their work through the database.

## Health

`/api/v1/system/health` answers 200 when HELIX works and 503 when it cannot reach its database. Its `storage` says whether files
can be written. Settings, About HELIX shows the same, with the version and the work that is waiting. Neither is told to
somebody who is not signed in.

## More than one workspace

Whoever owns a workspace can open another one: "Create workspace" in the menu under the workspace's name, or in the command bar.
Nothing is shared between two workspaces apart from the people in both, who sign in once. A new one starts with its owner only,
so invite the others under Settings, Members. The audit log of the new workspace records who created it.

A browser is in one workspace at a time. After a switch, its other tabs keep what is on screen and ask which workspace to go on in.

## A forgotten password

People choose "Forgot password?" on the sign-in page and enter their address. The page answers the same for every address,
so it tells nobody who has an account. What happens next depends on the workspace:

- **Email is connected** (Settings, Integrations): they get a link that works once, for 30 minutes.
- **Email is not connected:** everybody who may make a link for them is told in their HELIX inbox, once a day at most.

A mail server can be read by whoever runs it. So HELIX sends the link of a person through it only if everybody who can
choose that server, and whoever set it up last, may manage that person anyway. With an admin in the workspace, an owner's
link is therefore not emailed: another owner is told, or you use the command below. When whoever set up email leaves, or did
so with an API token, no links are emailed until somebody opens Email under Settings, Integrations, and saves it again.

### Making a link yourself

An admin opens Settings, Members, and chooses "Make a password link" in the menu of the person. The link works once, for a
day. Whoever opens it chooses a new password, is signed in, and is signed out everywhere else. Send it in a way that only
that person can read. Only owners can make one for another owner, API tokens cannot make any, and the audit log records
both the link and its use.

A new password opens every workspace the person belongs to. So the link is refused when one of them has members the admin
cannot manage. For that person, and for an only owner, whoever runs the server makes the link:

```bash
docker compose exec helix node reset-password.js you@example.com
```

Without Docker the command is `pnpm reset-password you@example.com`. With the embedded database, stop HELIX before it and start
HELIX again before opening the link.

## Backups

Four things belong together: the database, the files, the key that encrypts stored credentials, and `.env`. The key is
`HELIX_SECRET_KEY`, or `secret.key` among the files if you did not set one. In a Linux or macOS shell (on Windows, in WSL):

```bash
docker compose exec -T postgres pg_dump -U helix -Fc helix > helix.dump &&
docker compose exec -T helix tar -C /data -cf - . > helix-data.tar
```

To restore, here or in a new installation, put `.env` back first.

> [!WARNING]
> These commands replace the database that is there.

```bash
docker compose stop helix
docker compose up -d --wait postgres &&
docker compose exec -T postgres sh -c \
  'dropdb -U helix --if-exists --force helix && createdb -U helix helix' &&
docker compose exec -T postgres \
  pg_restore -U helix -d helix --exit-on-error < helix.dump &&
docker compose run --rm -T --no-deps --entrypoint tar helix \
  -C /data -xf - < helix-data.tar &&
docker compose exec -T postgres \
  psql -U helix -d helix -c 'update workspaces set seq = seq + 1000000' &&
docker compose up -d
```

The line with `seq` makes every browser load its workspace again. Without it, browsers that saw changes made after the backup
would keep showing them. Without the key everything works except stored credentials, which have to be entered again.

Without Docker, back up with `pg_dump` and copy `HELIX_DATA_DIR`. For the embedded database, stop HELIX and copy
`apps/api/.helix`: it holds everything. A bucket needs a backup of its own.

## Upgrades

```bash
git pull
docker compose up -d --build
```

Without Docker: `git pull`, then `pnpm install`, `pnpm build`, and start HELIX again.

HELIX updates the database when it starts, one instance at a time. Make a backup first: there is no way back to an older
version except restoring one.

## Files in S3 or MinIO

Set `STORAGE_URL=s3://bucket`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. On AWS also set `S3_REGION`, unless the bucket is in
us-east-1. For any other store set `S3_ENDPOINT`, and `S3_FORCE_PATH_STYLE=false` if it wants the bucket in the host name. If
HELIX cannot use the bucket, it says so in its log when it starts and under Settings, About HELIX.

For a MinIO beside HELIX, use `STORAGE_URL=s3://helix`, `S3_ENDPOINT=http://minio:9000`, choose both keys, and start with
`docker compose --profile minio up -d`. Existing files are not moved.

## A runner in a container

```ini title=".env"
RUNNER_AGENTS="@openai/codex"
HELIX_RUNNER_TOKEN=...
CODEX_API_KEY=...
```

Then `docker compose --profile runner up -d --build`. Repositories from GitHub work as they are. A folder on this machine has to be
mounted and named in `HELIX_ALLOW_PATHS`. If only some of the installed agents should work for HELIX, name them in
`HELIX_AGENTS`, for example `HELIX_AGENTS=codex`.

**Keeping commands off the network.** For a run that may not use the network, Claude Code runs commands in a sandbox made with
`bwrap`. Docker does not let that start. Claude Code is then only told not to use the network, nothing stops a command that
does, and the run lists it as not enforced. To let the sandbox start, add a `compose.override.yaml`:

```yaml title="compose.override.yaml"
services:
  runner:
    security_opt: ["seccomp=unconfined", "apparmor=unconfined", "systempaths=unconfined"]
```

This removes part of what keeps the container away from its machine, so do it only where nothing else of value runs. Some
systems, such as Ubuntu 24.04, may also need `sysctl kernel.apparmor_restrict_unprivileged_userns=0`. The next run without network
shows whether it worked.

## Telling HELIX about deployments

A pipeline can report each deployment, which HELIX then shows on the run that made the change. Create an API token with the
`executions.review` scope. The Integrations page has this ready for GitHub Actions too:

```bash
curl --fail-with-body https://helix.example.com/hooks/deploy \
  -H "Authorization: Bearer $HELIX_TOKEN" -H "Content-Type: application/json" \
  -d '{"sha": "the full commit id", "environment": "production", "status": "success"}'
```

`status` is `success` or `failure`. `url` may hold the address of the deployment. It counts as evidence only when both are
true:

- People can use it. `production: true` or `false` says so. Without it the name of the environment decides: preview, staging,
  dev, test and the like are not live.
- The commit is the merge commit, or one that a person approved in HELIX.

## Private networks

HELIX refuses to call private addresses, so that nobody can use a webhook to reach your internal services. If your AI model or
GitHub Enterprise is on the private network, set `ALLOW_PRIVATE_NETWORK=true`.

## What leaves your server

Nothing, unless you connect it: GitHub, webhooks, an email server, an AI provider or a trace collector. HELIX sends no
usage statistics and checks for no updates.
