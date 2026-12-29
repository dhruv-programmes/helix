import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Actor,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_WORKSPACE_SETTINGS,
  type ObjectType,
} from "@helix/contracts";
import { ACTIVITY_VERBS } from "@helix/search";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { write } from "../src/kernel/write.ts";
import { createIssue } from "../src/services/issues.ts";
import { indexRunLog } from "../src/services/run-log.ts";
import { hashesIn, identifiersIn } from "../src/services/server-search.ts";
import { applyRetention } from "../src/services/workspace-retention.ts";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
let owner: Client;
beforeAll(async () => {
  server = await testServer();
  owner = await server.workspace();
  await server.ctx.db
    .insert(schema.projects)
    .values({ id: "prj_search", workspaceId: owner.workspaceId, key: "HEL", name: "Shop", hue: 1 });
  await issue(owner, "prj_search", "Checkout hangs on payment", "The spinner never stops after paying.");
  await issue(owner, "prj_search", "Emails are not received", "Customers complain about missing receipts.");
  await add(owner, "document", "doc_a", "Runbook", "Restart the payment worker when the checkout is hanging.");
  await add(owner, "document", "doc_b", "Payment providers", "Names and contacts.");
  await add(owner, "feedback", "fbk_a", "It is slow", "The page takes ages.", { type: "issue", id: "iss_parent" });
}, 60_000);
afterAll(() => server.close());

const add = (
  who: Client,
  type: ObjectType,
  id: string,
  title: string,
  body: string,
  parent?: { type: ObjectType; id: string },
) => write(server.ctx, systemCaller(who.workspaceId), (w) => w.index({ type, id, title, body, parent }));
const issue = (who: Client, projectId: string, title: string, description: string) =>
  write(server.ctx, systemCaller(who.workspaceId), (w) =>
    createIssue(w, {
      projectId,
      title,
      description,
      type: "bug",
      status: "triage",
      priority: "none",
      severity: null,
      assigneeId: null,
      labelIds: [],
      parentId: null,
      environment: null,
      dueDate: null,
    }),
  );
const search = async (q: string, query: { types?: string; limit?: number } = {}, who = owner) =>
  (await who.call("search.query", { query: { q, ...query } })).hits;
const titles = async (q: string, query: { types?: string; limit?: number } = {}) =>
  (await search(q, query)).map((hit) => hit.title);

describe("identifiers", () => {
  it.each([
    ["HEL-42", ["HEL-42"]],
    ["hel 42", ["HEL-42"]],
    ["hel42", ["HEL-42", "HEL4-2"]],
    ["fix hel-7 and ops 9", ["HEL-7", "OPS-9"]],
    ["checkout hangs", []],
    ["v2.0", []],
  ])("reads %s", (q, expected) => expect(identifiersIn(q)).toEqual(expected));

  it.each(["HEL-1", "hel-1", "HEL 1", "hel1"])("finds the issue first for %s", async (q) => {
    expect((await titles(q))[0]).toBe("HEL-1 Checkout hangs on payment");
  });
});

describe("matching", () => {
  it("ranks a title match above a body match", async () => {
    const found = await titles("payment");
    expect(found).toHaveLength(3);
    expect(found.at(-1)).toBe("Runbook");
  });
  it("matches other forms of a word, across title and body", async () => {
    expect(await titles("paid spinners stopping")).toEqual([]);
    expect(await titles("checkout spinners")).toEqual(["HEL-1 Checkout hangs on payment"]);
    expect((await titles("restarting hangs"))[0]).toBe("Runbook");
  });
  it("matches the word still being typed", async () => {
    expect(await titles("prov")).toEqual(["Payment providers"]);
    expect(await titles("checkout pay")).toContain("HEL-1 Checkout hangs on payment");
  });
  it.each(["chekout", "recieved", "paymnet provders"])("forgives the typo in %s", async (q) => {
    expect((await titles(q)).length).toBeGreaterThan(0);
  });
  it("understands phrases, exclusions and alternatives", async () => {
    expect(await titles('"payment worker"')).toEqual(["Runbook"]);
    expect(await titles("payment -checkout")).toEqual(["Payment providers"]);
    expect(await titles("runbook or receipts")).toHaveLength(2);
  });
  it("marks the match in plain text and says where the hit lives", async () => {
    const [hit] = await search("restart worker");
    expect(hit?.ranges.map(([from, to]) => hit.snippet.slice(from, to))).toEqual(["Restart", "worker"]);
    expect((await search("takes ages"))[0]?.parent).toEqual({ type: "issue", id: "iss_parent" });
  });
  it("filters by type, limits, and refuses unknown types", async () => {
    expect(await titles("payment", { types: "document" })).toEqual(["Payment providers", "Runbook"]);
    expect(await titles("payment", { limit: 1 })).toHaveLength(1);
    expect((await owner.raw("search.query", { query: { q: "x1", types: "nonsense" } })).statusCode).toBe(400);
  });
});

it.each([
  "'",
  "\\",
  "' or 1=1 --",
  '"unclosed phrase',
  "-",
  "--",
  "-checkout",
  "& | ! :* <->",
  "a:* & b",
  "the and of",
  "%_%",
  "🙂",
  "\u0002\u0003",
  "(((",
  "x".repeat(300),
  "it's a \\'trap\\' ".repeat(17),
])("answers without failing for %j", async (q) => {
  expect((await owner.raw("search.query", { query: { q } })).statusCode).toBe(200);
});

describe("commits", () => {
  const [SHA, SQUASHED] = ["c4ca4238a0b923820dcc509a6f75849b0a1b2c3d", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b"];
  beforeAll(async () => {
    await add(owner, "commit", `exe_one/${SHA}`, "Round the total", "", { type: "execution", id: "exe_one" });
    await add(owner, "commit", `exe_two/${SHA}`, "Round the total", "", { type: "execution", id: "exe_two" });
    await add(owner, "pull_request", "pul_merged", "#12 Round the total", "");
    await server.ctx.db.insert(schema.repositories).values({
      id: "rep_search",
      workspaceId: owner.workspaceId,
      projectId: "prj_search",
      name: "shop",
      provider: "local",
      location: "/srv/shop",
      defaultBranch: "main",
      config: {} as never,
    });
    await server.ctx.db.insert(schema.pullRequests).values({
      id: "pul_merged",
      workspaceId: owner.workspaceId,
      projectId: "prj_search",
      repositoryId: "rep_search",
      provider: "local",
      number: 12,
      title: "Round the total",
      state: "merged",
      author: { type: "system", id: null, name: "HELIX" },
      headBranch: "helix/hel-1",
      baseBranch: "main",
      headSha: SHA,
      mergeSha: SQUASHED,
    });
  });

  it.each([
    ["c4ca423", ["c4ca423"]],
    ["see C4CA4238 and 9f86d08", ["c4ca4238", "9f86d08"]],
    [`https://github.com/acme/shop/commit/${SHA}`, [SHA]],
    ["c4ca42", []],
    ["checkout-c4ca423x", []],
  ])("reads the hashes in %s", (q, expected) => expect(hashesIn(q)).toEqual(expected));

  it.each([["c4ca423"], [SHA], [SHA.toUpperCase()], [`commit ${SHA.slice(0, 10)}`]])("finds one by %s", async (q) => {
    const [first, ...others] = await search(q);
    // Two runs list the same commit. It is one result, in the later run.
    expect(first).toMatchObject({ type: "commit", id: `exe_two/${SHA}`, title: "Round the total", snippet: SHA });
    expect(first?.parent).toEqual({ type: "execution", id: "exe_two" });
    expect(
      SHA.startsWith(
        q
          .replace("commit ", "")
          .toLowerCase()
          .slice(...(first?.ranges[0] ?? [0, 0])),
      ),
    ).toBe(true);
    expect(others).toEqual([]);
  });
  it("finds the pull request that was merged as one", async () => {
    expect(await search(SQUASHED.slice(0, 9))).toMatchObject([
      { type: "pull_request", id: "pul_merged", snippet: `Merged as ${SQUASHED}`, ranges: [[10, 19]] },
    ]);
  });
  it("respects the types asked for, and the workspace", async () => {
    expect(await search("c4ca423", { types: "issue" })).toEqual([]);
    expect(await search("c4ca423", {}, await server.workspace("Elsewhere"))).toEqual([]);
  });
  it("uses the index", async () => {
    const plan = await server.ctx.db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return tx.execute(sql`explain select id from search_documents where workspace_id = ${owner.workspaceId} and type = 'commit'
        and (split_part(id, '/', 2)) collate "C" >= 'c4ca423' and (split_part(id, '/', 2)) collate "C" < 'c4ca423g'`);
    });
    expect(JSON.stringify(plan)).toContain("search_documents_commit_ix");
  });
});

describe("the log of a run", () => {
  let runs = 0;
  beforeAll(async () => {
    const { workspaceId } = owner;
    await server.ctx.db.insert(schema.issues).values({
      id: "iss_logged",
      workspaceId,
      projectId: "prj_search",
      number: 900,
      identifier: "HEL-900",
      title: "Slow export",
      type: "bug",
      status: "todo",
      priority: "none",
      reporter: { type: "system", id: null, name: "HELIX" },
    });
    await server.ctx.db.insert(schema.agents).values({
      id: "agt_logged",
      workspaceId,
      name: "Robot",
      kind: "command",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
    });
  });
  const logged = async (id: string, events: { kind: string; title: string; detail?: string }[], at = new Date()) => {
    const { workspaceId } = owner;
    await server.ctx.db.insert(schema.executions).values({
      id,
      workspaceId,
      projectId: "prj_search",
      issueId: "iss_logged",
      number: ++runs,
      agentId: "agt_logged",
      repositoryId: "rep_search",
      environment: "local",
      baseBranch: "main",
      usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: 0, toolCalls: 0 },
      state: "running",
      permissions: DEFAULT_AGENT_PERMISSIONS,
      limits: DEFAULT_EXECUTION_LIMITS,
      createdBy: { type: "system", id: null, name: "HELIX" },
    });
    await server.ctx.db.insert(schema.executionEvents).values(
      events.map(({ kind, title, detail = null }, seq) => ({
        executionId: id,
        workspaceId,
        seq,
        kind,
        level: "info",
        title,
        detail,
        at,
      })),
    );
    await add(owner, "execution", id, `Run 1 HEL-900 Slow export ${id}`, "", { type: "issue", id: "iss_logged" });
    await write(server.ctx, systemCaller(owner.workspaceId), (w) => indexRunLog(w, id));
  };

  it("finds a run by what the agent said and what a command printed last, once", async () => {
    await logged("exe_log", [
      {
        kind: "message",
        title: "I looked at the exporter.",
        detail: "I looked at the exporter.\nIt reopens the zeppelin.",
      },
      { kind: "command", title: "pnpm test", detail: `${"noise ".repeat(3000)}\nExpected marmalade, received jam` },
      { kind: "state", title: "Ready for quizzical review" },
    ]);
    const [hit, ...others] = await search("zeppelin");
    expect(others).toEqual([]);
    expect(hit).toMatchObject({
      type: "execution",
      id: "exe_log",
      title: "Run 1 HEL-900 Slow export exe_log",
      parent: { type: "issue", id: "iss_logged" },
    });
    expect(hit?.snippet).toContain("reopens the zeppelin");
    expect((await search("marmalade")).map(({ id }) => id)).toEqual(["exe_log"]);
    expect((await search("exe_log exporter")).map(({ id }) => id)).toEqual(["exe_log"]);
    expect(await search("quizzical")).toEqual([]);
  });
  it("shows the text around a match far into a long log", async () => {
    await logged(
      "exe_long",
      Array.from({ length: 12 }, (_, i) => ({
        kind: "command",
        title: `step ${i}`,
        detail: `${"filler text ".repeat(300)}${i === 9 ? "the walrus sank" : ""}`,
      })),
    );
    const [hit] = await search("walrus");
    expect(hit?.ranges.map(([from, to]) => hit.snippet.slice(from, to))).toEqual(["walrus"]);
  });
  it("leaves out what was hidden, also when it only shows once the pieces are together", async () => {
    await logged("exe_secret", [
      { kind: "log", title: "Output", detail: "using [redacted] for umbrella" },
      { kind: "log", title: "Output", detail: `Authorization: Bearer ${"s3cr3tvalue".repeat(4)}` },
    ]);
    const [row] = await server.ctx.db
      .select()
      .from(schema.searchDocuments)
      .where(eq(schema.searchDocuments.id, "exe_secret/log"));
    expect(row?.body).toContain("umbrella");
    expect(row?.body).not.toMatch(/redacted|s3cr3tvalue/);
  });
  it("forgets a log together with its events", async () => {
    const old = new Date(Date.now() - (DEFAULT_WORKSPACE_SETTINGS.retention.executionLogsDays + 1) * 24 * 3600_000);
    await logged("exe_old", [{ kind: "message", title: "The pelican was here." }], old);
    expect(await search("pelican")).toHaveLength(1);
    await applyRetention(server.ctx);
    expect(await search("pelican")).toEqual([]);
    expect(await search("zeppelin")).toHaveLength(1);
  });
});

describe("what happened", () => {
  let maya: Actor;
  let priya: Actor;
  const claude: Actor = { type: "agent", id: "agt_claude", name: "Claude" };
  let checkout: string;
  /** Written like the services do, the newest last. */
  const happened = (
    actor: Actor,
    verb: string,
    subjects: { type: ObjectType; id: string }[],
    data: Record<string, unknown> = {},
    who = owner,
  ) =>
    write(server.ctx, systemCaller(who.workspaceId), async (w) => {
      for (const subject of subjects) await w.activity({ subject, verb, data, actor });
    });
  const history = async (q: string, who = owner) =>
    (await who.call("search.query", { query: { q } })).activity.map(
      ({ actor, verb, subjectType, subjectTitle }) => `${actor.name} ${verb} ${subjectType} ${subjectTitle}`,
    );
  beforeAll(async () => {
    const person = async (name: string): Promise<Actor> => {
      const { userId } = await server.member(owner, "member", name);
      return { type: "user", id: userId, name };
    };
    [maya, priya] = [await person("Maya Chen"), await person("Priya Raman")];
    const issues = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.identifier, "HEL-1"));
    checkout = issues.find((row) => row.workspaceId === owner.workspaceId)?.id ?? "";
    await add(owner, "execution", "exe_done", "Run 3 HEL-1 Checkout hangs on payment", "");
    const run = [
      { type: "execution", id: "exe_done" },
      { type: "issue", id: checkout },
    ] as { type: ObjectType; id: string }[];
    const issue = run.slice(1);
    await happened(priya, "issue.status_changed", issue, { from: "triage", to: "todo" });
    await happened(claude, "execution.failed", run, { executionId: "exe_done" });
    await happened(maya, "execution.reviewed", run, { executionId: "exe_done", decision: "approved" });
    await happened(priya, "issue.updated", issue, { changes: { priority: { from: "low", to: "high" } } });
    await happened(priya, "issue.status_changed", issue, { from: "todo", to: "resolved" });
    await happened({ type: "integration", id: null, name: "GitHub" }, "pull_request.merged", [
      { type: "pull_request", id: "pul_merged" },
    ]);
  });

  it("answers who did what, once for a run and its issue", async () => {
    expect(await history("maya approved")).toEqual([
      "Maya Chen execution.reviewed execution Run 3 HEL-1 Checkout hangs on payment",
    ]);
    expect(await history("maya rejected")).toEqual([]);
    expect(await history("priya approved")).toEqual([]);
    expect(await history("github merged")).toEqual(["GitHub pull_request.merged pull_request #12 Round the total"]);
  });
  it("lists the newest first", async () => {
    const resolved = "Priya Raman issue.status_changed issue HEL-1 Checkout hangs on payment";
    expect(await history("priya changed status")).toEqual([resolved, resolved]);
    expect(await history("resolved by priya")).toEqual([resolved]);
    expect((await history("priya")).map((line) => line.split(" ")[2])).toEqual([
      "issue.status_changed",
      "issue.updated",
      "issue.status_changed",
    ]);
  });
  it("looks at what was changed, and to what", async () => {
    expect(await history("priya changed the priority")).toHaveLength(1);
    expect(await history("priority changed to high")).toHaveLength(1);
    expect(await history("priority changed to low")).toEqual([]);
    expect(await history("priya changed the severity")).toEqual([]);
  });
  it("finds what was done to an object, by its number or its words", async () => {
    expect((await history("who approved HEL-1")).map((line) => line.split(" ")[2])).toEqual(["execution.reviewed"]);
    expect(await history("priya resolved checkout payment")).toHaveLength(1);
    expect(await history("priya resolved HEL-2")).toEqual([]);
    expect(await history("priya resolved atlantis")).toEqual([]);
  });
  it("stays out of other searches", async () => {
    expect(await history("checkout payment")).toEqual([]);
    const { activity } = await owner.call("search.query", { query: { q: "maya approved", types: "issue" } });
    expect(activity).toEqual([]);
  });
  it("never tells another workspace", async () => {
    const other = await server.workspace("Neighbours");
    expect(await history("approved", other)).toEqual([]);
    expect(await history("maya", other)).toEqual([]);
  });

  it("knows every verb the server records", () => {
    const folder = join(import.meta.dirname, "../src");
    const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts"));
    const recorded = new Set<string>();
    for (const path of files) {
      const text = readFileSync(join(folder, path), "utf8");
      // Between "activity" and the end of the statement: `verb: linked ? "a.linked" : "a.unlinked"` and the helpers.
      for (const [statement] of text.matchAll(/(?:\w*[aA]ctivity\(|\bverb\b)[^;]*?;/g))
        for (const [, verb = ""] of statement.matchAll(
          /"((?:issue|execution|pull_request|feedback|error_group|document|project|comment|link|repository|application)\.[a-z_]+)"/g,
        ))
          recorded.add(verb);
    }
    expect(recorded.size).toBeGreaterThan(40);
    expect([...recorded].filter((verb) => !ACTIVITY_VERBS.includes(verb))).toEqual([]);
  });

  it("stays fast in a long history", async () => {
    const big = await server.workspace("Long");
    await server.ctx.db.execute(sql`
      insert into activity (id, workspace_id, subject_type, subject_id, actor, verb, data)
      select 'act_' || lpad(n::text, 22, '0'), ${big.workspaceId}, 'issue', 'iss_' || n % 500,
        jsonb_build_object('type', 'user', 'id', case when n = 7 then ${big.userId} else 'usr_' || n % 40 end, 'name', 'Someone'),
        (array['issue.updated', 'issue.status_changed', 'comment.added'])[1 + n % 3],
        jsonb_build_object('to', 'todo')
      from generate_series(1, 60000) n`);
    await server.ctx.db.execute(sql`analyze activity`);
    const started = performance.now();
    expect(await history("me", big)).toHaveLength(1);
    expect(await history("changed status to resolved", big)).toEqual([]);
    expect(await history("commented", big)).toHaveLength(8);
    // As above: against a query that became seconds slow.
    expect(performance.now() - started).toBeLessThan(2000);
  }, 60_000);
});

it("never returns another workspace's text", async () => {
  const other = await server.workspace("Other");
  await add(other, "document", "doc_secret", "Payment secrets", "checkout");
  expect((await search("payment", {}, other)).map((hit) => hit.id)).toEqual(["doc_secret"]);
  expect((await search("payment")).map((hit) => hit.id)).not.toContain("doc_secret");
  expect(await search("hel1", {}, other)).toEqual([]);
  expect((await server.anonymous.raw("search.query", { query: { q: "payment" } })).statusCode).toBe(401);
});

it("uses the text index and stays fast on a larger workspace", async () => {
  const big = await server.workspace("Big");
  await server.ctx.db.execute(sql`
    insert into search_documents (workspace_id, type, id, title, body)
    select ${big.workspaceId}, 'issue', 'iss_' || n,
      'BIG-' || n || ' ' || (array['checkout','invoice','login','export','upload'])[1 + n % 5] || ' problem ' || md5(n::text),
      repeat('customer page button error ' || md5((n * 7)::text) || ' ', 12)
    from generate_series(1, 5000) n`);
  await server.ctx.db.execute(sql`analyze search_documents`);
  const plan = await server.ctx.handle.rows(
    sql`explain select id from search_documents where workspace_id = ${big.workspaceId} and tsv @@ to_tsquery('simple', 'providers')`,
  );
  expect(JSON.stringify(plan)).toContain("search_documents_tsv_ix");
  const started = performance.now();
  for (const q of ["checkout problem", "chekout", "customer", "login err"])
    expect((await search(q, { limit: 50 }, big)).length).toBe(50);
  // Generous on purpose: this is to catch a query that became seconds slow, not a busy machine.
  expect(performance.now() - started).toBeLessThan(4000);
}, 60_000);
