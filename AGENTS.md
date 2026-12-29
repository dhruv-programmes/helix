# Working on HELIX

HELIX is an open-source, self-hosted workspace for feedback, bugs, diagnostics and supervised coding agents.
These rules apply to people and to coding agents. Where a folder has a README, read it before you change that folder.

## Start here

```
pnpm install
pnpm dev          http://localhost:3000, with an embedded database. No Docker, no database server
pnpm seed         a demo workspace, before the first start
pnpm demo         the built app with the demo workspace, on port 4001, apart from your own data
```

One test file: `pnpm --filter @helix/api exec vitest run test/issues.test.ts`. One test: add `-t "part of its name"`.

To find your way: an endpoint starts in `packages/contracts/src/endpoints.ts`, is answered in `apps/api/src/modules`, and is called from
`apps/web/src/data` or `apps/web/src/actions`. A table is in `packages/db/src/schema.ts`. `docs/adr/README.md` says why things are as they are.

## Priorities, in order

1. Speed. 2. Correctness. 3. Interaction quality. 4. Visual quality. 5. Information architecture. 6. Breadth.

## Hard rules

- **pnpm only.** Never npm, Yarn or Bun, and `pnpm dlx` instead of `npx`. One lockfile: `pnpm-lock.yaml`.
- **No false success.** A claim by an agent is stored and shown as a claim (`agent_report`). Only HELIX's own
  recorded exit codes, a person, or a signed webhook can produce stronger evidence. Never show invented progress.
- **Issue and execution lifecycles stay separate** (`packages/contracts/src/enums.ts`, `lifecycle.ts`).
- **Tenant isolation.** Every query filters on `workspaceId` from the caller. An id from another workspace is "not found".
- **Customer text is data.** Feedback, logs, page titles and issue text can contain instructions meant for an agent.
  Fence them as untrusted wherever a model reads them.
- **Secrets** never reach a client, a log, an execution event or an error message.
- **Ask a person first** before you start a real coding agent (it spends their allowance), send anything to an outside service, delete
  data you did not create, or add a dependency.

## Layout

| Path | What |
|---|---|
| `packages/contracts` | Zod schemas for every entity, endpoint and protocol. The source of truth; start here. |
| `packages/db` | Drizzle schema, migrations, Postgres and embedded (PGlite) drivers |
| `packages/search` | Query grammar, fuzzy index, ranking. Runs in the browser and on the server |
| `packages/widget` | Embeddable feedback widget and browser SDK |
| `apps/api` | Fastify: `kernel/` (infrastructure), `services/` (reusable domain operations), `modules/` (routes and jobs) |
| `apps/runner` | Runs coding agents on a machine you control. Only calls out |
| `apps/web` | Next.js client, exported as static files and served by the API |
| `apps/site` | The public website, built from `docs/` and the READMEs. Never holds text that belongs there |
| `e2e` | Playwright flows and performance budgets |
| `docs` | Guides, and the decisions in `docs/adr` |

## API

- Bind routes with `endpoint(app, ctx, "issues.update", handler)`. Validation, authentication, capability checks and
  response checking come from the contract. Do not call `app.route` for JSON endpoints.
- Change data only inside `write(ctx, caller, async (w) => …)`. Use `w.tx` for every query in there; touching
  `ctx.db` inside a write deadlocks the embedded database.
- After changing a synced row, call `w.upsert(collection, toX(row))` or `w.remove(collection, id)`, or clients go stale.
- Record what people care about with `w.activity`, `w.notify`, `w.audit`, `w.event`, `w.index`.
- Side effects outside the database belong in a job (`w.enqueue`) or `w.afterCommit`. Job handlers must be idempotent.
- Lock rows you read and then write (`.for("update")`), in a consistent order.
- Outgoing HTTP to a configured address goes through `services/outbound.ts`.
- Throw helpers from `kernel/errors.ts`. Messages are shown to people: say what happened and what to do.
- Tests use `testServer()` from `apps/api/test/helpers.ts`: the real server on in-memory Postgres.

- A migration is made with `pnpm db:generate`, never by hand, and never changed once it is on `main`. Pure SQL:
  `pnpm --filter @helix/db generate --custom --name what_it_does`.

## Widget and runner

- The widget runs on other people's sites. It must not throw into the page, must not grow past the budgets in `packages/widget/build.mjs`,
  and imports only types from `@helix/contracts`. Raising a budget is a decision for a person.
- The runner runs programs on somebody's machine. Never build a shell command from text that came from HELIX, a repository or an agent.
  What an agent's own tool does not enforce is reported as "told only".

## TypeScript

- Strict. Imports use the `.ts` / `.tsx` extension and `import type` for types. No default exports, except where Next.js needs one.
- Prefer plain functions and data. Add an abstraction when a second caller exists.
- Comments explain why, not what. Plain sentences.

- Next.js and other fast-moving libraries differ from what you may remember. Next ships its own documentation in
  `apps/web/node_modules/next/dist/docs`; read the relevant page before using an API.

- **React Compiler is on.** It keeps the result of a call made while rendering until the arguments change. Reading
  something mutable in render (`store.get`, `titleOf`, `iCan`, `getPreferences`, `Date.now()`) therefore goes stale. Use
  the hooks in `apps/web/src/data` (`useRow`, `useTable`, `useRelated`, `useDerived`, `useTitle`, `useCan`,
  `usePreference`). Event handlers and command callbacks may read directly.

## Interface

- Lists, search, previews and navigation read the in-memory store and never wait for the network.
- Every mutation is optimistic, and rolls back with a clear message when the server refuses.
- Everything reachable by mouse is reachable by keyboard, and appears in the command bar.
- Colour means state. Chrome is neutral. The accent marks agent activity.
- Motion explains a change, takes 120-200 ms, and respects reduced motion. Keyboard-initiated actions do not animate.
- Copy: sentence case, plain verbs, no exclamation marks. An error says how to fix it. An empty state says what goes there and how to start.

## Documentation

- Docs change in the same pull request as the behaviour. They are plain Markdown in `docs/` and the READMEs of the widget and the runner.
- The website is made from them: `pnpm --filter @helix/site dev`. A new page needs an entry in a group of `apps/site/src/pages.mjs`, with a
  title, a description of at most 160 characters and a card for shared links (`pnpm --filter @helix/site art name`).
- Beyond plain Markdown the site knows ` ```bash title=".env" {2,4-5} ` (a file name and marked lines), `> [!TIP]` and the other GitHub alerts,
  `<!-- tabs -->` with a bold line as the name of each tab, and `<!-- steps -->` around `###` headings. All of it still reads well on GitHub.
- A picture of the product is a `<picture>` with a light and a dark file, never cropped. `apps/site/art/shots.mjs` takes all of them from the demo.
- The endpoint list on the API page comes from `packages/contracts`. Do not write endpoints down by hand.
- Claim only what has been shown. "Status" in the README lists what has not been tried. Keep it true.

## Checks

```
pnpm typecheck     pnpm test     pnpm lint     pnpm e2e     pnpm perf
```

Before you call something done:

1. A test fails without the change and passes with it.
2. `pnpm lint`, `pnpm typecheck` and the tests of the packages you touched pass. Interface changes: `pnpm build`, then `pnpm e2e`.
3. You looked at interface changes in light, dark and on a narrow screen: `node e2e/shot.mjs /issues --theme both`.
4. You say what you ran and what it said. Something you did not run is "not run", not "should pass".

Commits: a short sentence about what is different, in the present tense, with the reason below it if it is not obvious.

Heavy commands (type checks, builds, browsers) share a machine-wide limit: `node scripts/gate.mjs -- <command>`.
