# Decisions

Short records of choices that shape HELIX, and what would make us revisit them.

## 1. Postgres is the only required service

The specification prefers Redis or Valkey, Temporal and MinIO next to Postgres. People who host their own tools name
"too many services to run" as a main frustration, so HELIX asks for one.

- **Live updates and wake-ups** use Postgres `LISTEN/NOTIFY` in place of Redis.
- **Background jobs** are rows claimed with `FOR UPDATE SKIP LOCKED`, with retries, schedules and leases. They commit in
  the same transaction as the change that caused them, so a job is neither lost nor run for a change that was rolled back.
  Temporal would add a server, a database schema and a worker for workflows that here have three or four steps.
- **Files** go to a folder, or to MinIO or any S3 store when `STORAGE_URL` names a bucket.
- **An embedded Postgres** (PGlite) runs inside the process for trying HELIX without a database server.

Revisit when one instance needs thousands of jobs per second, or many API instances share one database.

## 2. The client holds the workspace in memory

The interface must answer in under 100 ms, which a request per click cannot promise. The client loads a compact copy of the
workspace, keeps it in IndexedDB, and reads lists, search, previews and navigation from memory. Changes arrive as numbered
deltas over server-sent events. Edits show at once and roll back if the server refuses them. Long text, logs, diffs and
recordings are fetched when opened.

Server-sent events were chosen over WebSockets because traffic flows one way, they pass through ordinary proxies, and the
browser reconnects by itself.

Revisit when a workspace has more than about 100,000 open objects. The bootstrap already leaves out old closed ones.

## 3. The web app is a static page

Next.js exports one page that the API serves. Self-hosting needs one container, no Node renderer runs beside the API, and
the content security policy needs no inline scripts. Server rendering would gain little for an app behind a sign-in whose
data is already on the device.

## 4. Evidence has levels, and agents reach only the lowest

An agent saying "all tests pass" is stored as `agent_report`. `automated_tests` needs exit codes the runner recorded itself.
`independent` needs a clean checkout, compared with the base commit, or a signed webhook. A pass goes stale when the commit
it was about is no longer the latest. `packages/contracts/src/lifecycle.ts` holds the rules, and one function on the server
applies them.

## 5. Runners call out

A runner is a small program on a laptop, server or CI machine that asks HELIX for work. HELIX never connects to it, so
nothing has to be opened in a firewall and the code stays on that machine. "Cloud execution" is the same program on a
machine you rent. Agents commit in a copy of the repository with a `.git` of its own, so they cannot touch your checkout, and
never push. After a person approves, HELIX pushes.

## 6. Search runs in the browser first

An index in memory answers on every key press, with tolerance for typos, word order, hyphens and partial words. The server
adds matches in long text (comments, documents, logs, changed files) with Postgres full-text and trigram indexes, below what
is already on screen. `pgvector` is not used: it needs an embedding model, and HELIX must work without an AI provider.

- A run's log is indexed once, when the run is over: what the agent said and the end of each output, up to a limit. It goes
  when the events it came from go.
- A commit is found by the first seven or more characters of its hash.
- "maya approved" is read as a person and what they did, and answered from the activity table with an index on the person.
  Indexing a sentence for every entry would cost more on each write than the search saves. In return, a new kind of entry is
  only found once its verb and the words for it are in `packages/search/src/activity.ts`.
