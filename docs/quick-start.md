# Quick start

Start HELIX on your computer, look around, and take one bug from a report to a reviewed fix.

## Start HELIX

Docker is the shortest way to an installation you can keep. Node.js is the shortest way to look around, because it can fill HELIX
with a demo workspace first.

<!-- tabs -->

**Docker**

You need Docker with Compose, and git.

```bash
git clone https://github.com/dhruv-programmes/helix.git
cd helix
cp .env.example .env
```

Set `POSTGRES_PASSWORD` in `.env`. Use letters and digits only, because it becomes part of an address:

```ini title=".env" {1}
POSTGRES_PASSWORD=choose-letters-and-digits
```

Then start it, and open `http://localhost:4000`:

```bash
docker compose up -d
```

**Node.js**

You need Node.js 22.12 or later, [pnpm](https://pnpm.io/installation) and git.

```bash
git clone https://github.com/dhruv-programmes/helix.git
cd helix
pnpm install
pnpm seed      # a demo workspace to look around in
pnpm dev
```

Open `http://localhost:3000`. `pnpm seed` prints the address and password to sign in with. Leave it out to start with an empty
workspace.

This keeps everything in an embedded database, which is for trying HELIX and not for your team's data.

<!-- /tabs -->

The first person to open an empty HELIX names the workspace and becomes its owner.

> [!IMPORTANT]
> On a server that others can reach, set `SETUP_TOKEN` before you start HELIX. Otherwise whoever finds it first can claim it.
> [Self-hosting](self-hosting.md#https) has the whole setup.

## Look around

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-dark.webp">
  <img src="images/home-light.webp" alt="The Command Center of a HELIX workspace. It shows what needs attention, active agent runs and recent feedback.">
</picture>

Press <kbd>Ctrl</kbd> <kbd>K</kbd> and type what you are looking for. The command bar finds issues, reports, runs and documents, and also runs every
command. <kbd>?</kbd> shows the keys that work where you are.

## From a report to a fix

In an empty workspace, the Command Center lists the same steps and ticks them off.

<!-- steps -->

### Create a project

Choose **Create project**. Its key starts the name of every issue, such as `SHOP-12`, and cannot be changed later.

### Connect your site

In the project, open **Applications**, choose **Add application** and copy the snippet. Put it before `</body>`:

```html title="index.html"
<script src="http://localhost:4000/widget/widget.js"
        data-key="hlx_pub_…" async></script>
```

Add the address of your site under **Allowed sites**. While HELIX runs on your own computer, only pages on your own computer can load
the widget. To try it without a site, use the [demo shop](../packages/widget/README.md#try-it).

### Send a report

Open your page, press the feedback button and describe a problem. The report appears under **Feedback** with what the browser knew at that
moment. Press <kbd>C</kbd> to turn it into an issue.

### Link a repository

In the project, open **Code** and choose **Link a repository**. Fill in the commands that set up, lint, build and test it. HELIX runs these
itself, and their exit codes are what you review later.

### Start a runner

Under **Agents**, add an agent, then open **Runners** and choose **Add a runner**. HELIX shows a token once, with the commands to start the
runner. It uses the Claude Code, Codex or Cursor that is installed and signed in on that machine.

### Resolve the issue

Open the issue and press **Resolve now** (<kbd>R</kbd>). Read the brief, then send it. When the run is **Ready for review**, look at the evidence and
the changes, and decide.

<!-- /steps -->

> [!WARNING]
> An agent runs as you and uses your account with its maker, which may cost money there. Set a limit in the dialog, and read
> [what a runner does on your machine](../apps/runner/README.md) first.

## What next

| | |
| --- | --- |
| Understand what counts as proof | [Evidence](evidence.md) |
| Run it for a team, with HTTPS and backups | [Self-hosting](self-hosting.md) |
| Invite people | [Roles and permissions](roles.md) |
| Open pull requests from approved runs | [GitHub](github.md) |
| Something does not work | [Troubleshooting](troubleshooting.md) |
