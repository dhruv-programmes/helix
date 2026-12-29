# Configuration

Every setting of the HELIX server and of the runner, with its default and what it changes.

Choose what you need here and copy the result into a file named `.env`.

<!-- playground:env -->

## How settings are read

Settings are environment variables. Put them in a file named `.env` in the root of the repository, next to `compose.yaml`. HELIX
reads the same file with and without Docker, and a value set in the shell wins over the file. [.env.example](../.env.example) is
a template with every setting you are likely to need.

```ini title=".env"
POSTGRES_PASSWORD=letters-and-digits-only
PUBLIC_URL=https://helix.example.com
TRUST_PROXY=1
SETUP_TOKEN=a-long-random-text
HELIX_SECRET_KEY=64-hex-characters
```

A variable without a value counts as not set. Settings are read when HELIX starts, so restart it after a change. With Docker,
`docker compose up -d` does that.

If a value is not valid, HELIX does not start. It prints `Configuration problem:` and one line for each variable that is wrong.

True or false settings take `true`, `false`, `1` or `0`.

## Basics

| Name | Default | Meaning |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | none, required with Docker | Password of the database that `compose.yaml` starts. Letters and digits only, because it becomes part of an address. Make one with `openssl rand -hex 24`. |
| `DATABASE_URL` | an embedded database in the data folder | Your own Postgres, such as `postgres://helix:password@localhost:5432/helix`. Also takes `embedded:<folder>`. `compose.yaml` sets it for you. |
| `PUBLIC_URL` | `http://localhost` and the port | Where people reach HELIX, with `https://` or `http://`. Used for links, sign-in cookies and the check of where a request comes from. In development the port is 3000. |
| `HELIX_DATA_DIR` | `apps/api/.helix` | Where the generated key, the files and the embedded database are kept, as a full path. The Docker image uses `/data`, which is a volume. |

> [!WARNING]
> The embedded database is for trying HELIX. It cannot be moved to a Postgres server later.

## Network

| Name | Default | Meaning |
| --- | --- | --- |
| `HELIX_PORT` | `4000` | The port. With Docker, the port on your machine. |
| `HELIX_BIND` | `127.0.0.1` | Who can reach HELIX. `0.0.0.0` opens it to your network over plain HTTP, so set `PUBLIC_URL` to the address of this machine as well. |
| `TRUST_PROXY` | `false` | The reverse proxies in front of HELIX: how many there are in a row, usually `1`, or their addresses. |
| `PORT` | `HELIX_PORT` | Wins over `HELIX_PORT`. The Docker image sets it to 4000 inside the container. |
| `HOST` | `HELIX_BIND` | Wins over `HELIX_BIND`. The Docker image sets it to `0.0.0.0` inside the container. |

`TRUST_PROXY` decides whose `X-Forwarded-For` and `X-Forwarded-Proto` headers HELIX believes. As a number, it also requires that
the nearest proxy is on this machine or on a private network. A proxy with a public address has to be named, for example
`203.0.113.7` or `203.0.113.0/24`. Separate several with commas. A number that is too high lets visitors invent their address.

[Self-hosting](self-hosting.md#https) has a complete proxy configuration for Caddy and nginx.

## Storage

Screenshots, attachments, recordings and exports go to a folder unless you name a bucket.

| Name | Default | Meaning |
| --- | --- | --- |
| `STORAGE_URL` | the folder `files` in the data folder | `file:` and a folder, or `s3://` and the name of a bucket. |
| `S3_ENDPOINT` | none | Address of the store. Needed for every store that is not AWS. |
| `S3_REGION` | `us-east-1` | Region of the bucket. Matters on AWS. |
| `S3_ACCESS_KEY_ID` | none | Access key. Used only when the secret key is set as well. |
| `S3_SECRET_ACCESS_KEY` | none | Secret key. |
| `S3_FORCE_PATH_STYLE` | `true` | Set it to `false` if your store wants the bucket in the host name. |

The `minio` profile of `compose.yaml` starts a MinIO that uses the same two keys:

```ini title=".env"
STORAGE_URL=s3://helix
S3_ENDPOINT=http://minio:9000
S3_ACCESS_KEY_ID=choose-a-name
S3_SECRET_ACCESS_KEY=choose-a-long-password
```

## Security

| Name | Default | Meaning |
| --- | --- | --- |
| `HELIX_SECRET_KEY` | generated on the first start | Encrypts stored credentials. 32 bytes, as 64 hex characters or base64. Make one with `openssl rand -hex 32`. |
| `SETUP_TOKEN` | none | The first-run page asks for it, so nobody else can claim a new instance on a public address. |
| `ALLOW_PRIVATE_NETWORK` | `false` | Lets webhooks, AI models and GitHub Enterprise be on your private network. |

> [!IMPORTANT]
> Without `HELIX_SECRET_KEY`, HELIX writes a key to `secret.key` in the data folder. Back it up together with the database. If the key is
> lost, stored credentials have to be entered again.

## Observability

| Name | Default | Meaning |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | none | Address of an OpenTelemetry collector. HELIX sends traces over HTTP to `/v1/traces` below it, and none when this is not set. |

## Images and built files

You rarely need these.

| Name | Default | Meaning |
| --- | --- | --- |
| `HELIX_IMAGE` | `helix:local` | Server image for `compose.yaml`, if you use a registry of your own. |
| `HELIX_RUNNER_IMAGE` | `helix-runner:local` | The same for the runner. |
| `WEB_DIR` | `apps/web/out` in production | Folder with the built web app. The Docker image sets it. |
| `WIDGET_DIR` | `packages/widget/dist` | Folder with the built widget. The Docker image sets it. |
| `NODE_ENV` | `production` for the built server | `development`, `production` or `test`. `development` when HELIX runs from source, as with `pnpm dev`. |

## Runner container

These are for `docker compose --profile runner` only. `compose.yaml` passes them to the runner, not to the server.

| Name | Default | Meaning |
| --- | --- | --- |
| `HELIX_RUNNER_TOKEN` | none, required | The token HELIX shows when you add a runner. |
| `RUNNER_AGENTS` | none | Packages to install when the image is built, such as `@openai/codex`. Separate several with spaces. |
| `HELIX_AGENTS` | every agent found | Agents that may work for HELIX. |
| `HELIX_ALLOW_PATHS` | none | Folders with local repositories. They have to be mounted into the container too. |
| `HELIX_AGENT_ENV` | none | Names of extra variables that every agent may see. |
| `HELIX_COMMAND_ENV` | none | The same, for custom commands only. |
| `ANTHROPIC_API_KEY` | none | Sign-in for Claude Code. |
| `CODEX_API_KEY` | none | Sign-in for Codex. |
| `OPENAI_API_KEY` | none | Sign-in for Codex when `CODEX_API_KEY` is not set and nobody has signed in with `codex login`. |
| `OPENAI_BASE_URL` | none | Where Codex sends its requests. |
| `CURSOR_API_KEY` | none | Sign-in for Cursor. |

`compose.yaml` hands on only the variables above. To give an agent another one, name it in `HELIX_AGENT_ENV` and add it to the
environment of the `runner` service in a `compose.override.yaml`.

## Runner options

A runner that you start yourself takes command line options or variables. An option wins over its variable. The runner does not
read `.env`.

| Option | Variable | Default | Meaning |
| --- | --- | --- | --- |
| `--url` | `HELIX_URL` | required | Address of HELIX. |
| `--token` | `HELIX_RUNNER_TOKEN` | required | The runner's token, which starts with `hlx_run_`. Better set in the environment, because other programs can read a command line. |
| `--name` | | the machine's name | Shown in the runner's own log. |
| `--concurrency` | | `1` | How many agents work at once, from 1 to 32. |
| `--work-dir` | `HELIX_WORK_DIR` | `~/.helix-runner` | Where clones and working copies are kept. The runner container uses `/work`. |
| `--allow-path` | `HELIX_ALLOW_PATHS` | none | Local repositories are used only inside these folders. Repeat the option. In the variable, separate folders with `:`, or with `;` on Windows. |
| `--agents` | `HELIX_AGENTS` | every agent found | A comma-separated list of `claude_code`, `codex`, `cursor` and `command`. |
| | `HELIX_AGENT_ENV` | none | Names of extra variables every agent may see, separated by commas. |
| | `HELIX_COMMAND_ENV` | none | The same, for custom command agents only. |
| `--version`, `--help` | | | Print the version, or this list. |

Agents do not see the runner's environment. Each gets a short list of usual variables, such as `PATH` and `HOME`, and the
variables of its own sign-in. Names that start with `HELIX_` are never passed on, even when `HELIX_AGENT_ENV` lists them.

> [!TIP]
> `node apps/runner/dist/main.js doctor` checks the options, git, the agents and the connection before any work starts.

[The runner's README](../apps/runner/README.md) says what each agent is held to.
