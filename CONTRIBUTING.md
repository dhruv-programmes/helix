# Contributing to HELIX

Thank you for looking into it. Small fixes can go straight to a pull request. For anything that changes how HELIX behaves, please
open an issue first, so that nobody writes something that cannot be merged.

## Start

You need Node.js 22.12 or later, git, and [pnpm](https://pnpm.io/installation). HELIX uses pnpm only.

```bash
git clone https://github.com/dhruv-programmes/helix.git
cd helix
pnpm install
pnpm seed      # a demo workspace
pnpm dev       # http://localhost:3000
```

No database server or Docker is needed: development uses an embedded Postgres in `apps/api/.helix`.

[AGENTS.md](AGENTS.md) has the layout and the rules. They hold for people as well as for coding agents.

## Before you open a pull request

```bash
pnpm lint
pnpm typecheck
pnpm test
```

Changes to the interface also need `pnpm e2e`, and changes to loading, lists or search `pnpm perf`. Both use the built app, so run
`pnpm build` first.

- Add a test that fails without your change.
- Write what you ran and what it said. If you could not run something, say that instead.
- Keep one change per pull request, with a title that says what is different for the person using HELIX.
- For the interface, add a picture in light and dark.

## Changes written with a coding agent

They are welcome. You answer for them: read every line, run the checks yourself, and say in the pull request which agent helped. Please
do not paste an agent's summary as proof. HELIX exists because that is not one.

## Documentation

The pages at [dhruv-programmes.github.io/helix](https://dhruv-programmes.github.io/helix/) are made from the Markdown files in this
repository. Change the file, and the page follows. `pnpm --filter @helix/site dev` shows them on your machine.
What you can use besides plain Markdown is in [AGENTS.md](AGENTS.md#documentation).

## Licence

By contributing you agree that your work is published under the [Apache 2.0 licence](LICENSE).
