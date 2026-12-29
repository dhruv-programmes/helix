import { expect, it } from "vitest";
import { SearchIndex } from "../src/index.ts";
import { buildCorpus, QUERIES } from "./corpus.ts";

/*
 * Budgets are about ten times what a normal laptop needs, so that a busy machine does not fail them but a change
 * that scans every document does. `pnpm --filter @helix/search bench` gives the real numbers.
 */
const NOW = Date.UTC(2026, 5, 1);
const timed = (run: () => void) => {
  const started = performance.now();
  run();
  return performance.now() - started;
};
const percentile = (times: number[], share: number) => times.sort((a, b) => a - b)[Math.floor(times.length * share)]!;

it("answers every keystroke over 20,000 documents, and updates them, within budget", () => {
  const docs = buildCorpus(20_000, NOW);
  const index = new SearchIndex();
  const build = timed(() => {
    for (const doc of docs) index.upsert(doc);
  });
  expect(index.size).toBe(20_000);

  const searches: number[] = [];
  for (const query of QUERIES) {
    for (let length = 1; length <= query.length; length++) {
      searches.push(timed(() => index.search(query.slice(0, length), { now: NOW, limit: 20 })));
    }
  }
  const updates = docs
    .slice(0, 2000)
    .map((doc, round) => timed(() => index.upsert({ ...doc, title: `${doc.title} edited${round}` })));
  expect(percentile(searches, 0.95)).toBeLessThan(25);
  expect(percentile(updates, 0.95)).toBeLessThan(1);
  expect(build).toBeLessThan(5000);
});
