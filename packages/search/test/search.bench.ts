import type { Issue } from "@helix/contracts";
import { type TestContext, test } from "vitest";
import * as search from "../src/index.ts";
import { buildCorpus, QUERIES } from "./corpus.ts";

const NOW = Date.UTC(2026, 5, 1);
const TIMEOUT = 120_000;
const docs = buildCorpus(20_000, NOW);
const index = new search.SearchIndex();
for (const doc of docs) index.upsert(doc);

/** Runs a group of benchmarks one after the other and prints them as one table. */
async function compare({ bench }: TestContext, runs: Record<string, () => void>): Promise<void> {
  await bench.compare(...Object.entries(runs).map(([name, run]) => bench(name, run)), { time: 250, warmupTime: 100 });
}

test("search 20,000 documents", { timeout: TIMEOUT }, async (context) => {
  const run = (query: string) => () => {
    index.search(query, { now: NOW, limit: 20 });
  };
  await compare(context, Object.fromEntries(QUERIES.map((query) => [`"${query}"`, run(query)])));
});

test("update one of 20,000 documents", { timeout: TIMEOUT }, async (context) => {
  let round = 0;
  const next = () => docs[(round++ * 7919) % docs.length]!;
  await compare(context, {
    "same words": () => {
      index.upsert({ ...next(), updatedAt: NOW + round });
    },
    "new title": () => {
      const doc = next();
      index.upsert({ ...doc, title: `${doc.title} edited${round}` });
    },
    "remove and add again": () => {
      const doc = next();
      index.remove(doc.key);
      index.upsert(doc);
    },
  });
});

test("filter 20,000 issues", { timeout: TIMEOUT }, async (context) => {
  const none = () => [];
  const issues = docs.map(({ updatedAt = 0 }, number) => ({
    status: number % 3 ? "todo" : "closed",
    priority: number % 5 ? "low" : "high",
    assigneeId: number % 2 ? "usr_1" : null,
    createdAt: new Date(updatedAt).toISOString(),
  })) as Issue[];
  const run = (query: string) => {
    const matches = search.compileIssueFilter(search.parseQuery(query), {
      me: "usr_1",
      now: NOW,
      resolve: { user: none, project: none, label: none, customer: none, agent: none },
    });
    return () => {
      issues.filter(matches);
    };
  };
  const queries = ["is:open priority:>=high is:mine", "created:>30d"];
  await compare(context, Object.fromEntries(queries.map((query) => [query, run(query)])));
});

test("match 200 short options", { timeout: TIMEOUT }, async (context) => {
  const options = docs.slice(0, 200).map(({ title }) => title);
  const { fuzzyScore } = search;
  const run = (query: string) => () => {
    for (const option of options) fuzzyScore(query, option);
  };
  await compare(context, { initials: run("ficr"), typo: run("chekout") });
});
