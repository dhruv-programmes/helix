import { describe, expect, it } from "vitest";
import { type SearchDoc, SearchIndex, type SearchOptions } from "../src/index.ts";
import { score, toNeedle } from "../src/rank.ts";
import { buildCorpus, randomizer, randomText } from "./corpus.ts";

const NOW = Date.UTC(2026, 5, 1);
const DAY = 86_400_000;

type Row = [key: string, title: string, extra?: Partial<SearchDoc>];
const doc = ([key, title, extra]: Row): SearchDoc => ({ key, id: key, type: "issue", title, ...extra });
const issue = (number: number, title: string, text = ""): Row => [
  `HEL-${number}`,
  title,
  { text, keywords: [`HEL-${number}`], updatedAt: NOW - number * DAY },
];
const indexOf = (...rows: Row[]) => {
  const index = new SearchIndex();
  for (const row of rows) index.upsert(doc(row));
  return index;
};
const keys = (index: SearchIndex, query: string, options: SearchOptions = {}) =>
  index.search(query, { now: NOW, ...options }).map((result) => result.doc.key);

const workspace = () =>
  indexOf(
    issue(1, "Sign in fails on Safari", "After the update the login page reloads and nothing happens."),
    issue(2, "Add sign-up page"),
    issue(3, "Users see a blank screen after signIn redirect"),
    issue(4, "Checkout button does nothing", "Customers cannot pay. Happens when signing in with Google too."),
    issue(12, "Checkout"),
    issue(42, "Payment timeout during checkout", "Stripe answers after 30 seconds."),
    issue(43, "Crash when exporting invoices to PDF"),
    issue(120, "Improve keyboard shortcuts"),
    issue(420, "Notification settings are lost", "42 customers reported this."),
    issue(421, "Editor: useSearchIndex rebuilds on every keystroke", "Seen in packages/search/src/index.ts"),
    issue(430, "Rate limit webhook deliveries"),
    ["project", "Helix", { type: "project", keywords: ["HEL"] }],
    ["maya", "Maya Lindström", { type: "user", keywords: ["maya.lindstrom@example.com"] }],
    ["acme", "Müller & Söhne", { type: "customer", keywords: ["einkauf@mueller.de"] }],
    ["pr", "Handle Stripe timeouts", { type: "pull_request", keywords: ["#77", "helix/hel-42-stripe-timeout"] }],
    ["jp", "検索画面でエラーが発生する", { text: "日本語の本文です" }],
    ["kr", "로그인이 안 됩니다"],
  );

describe("matching", () => {
  const index = workspace();

  it.each(["sign in", "sign-in", "signIn", "signin", "Sign_In", "SIGN IN", "sign/in"])("treats %s alike", (query) => {
    const found = keys(index, query);
    expect(found.slice(0, 2)).toEqual(["HEL-1", "HEL-3"]);
  });

  it.each([
    ["HEL-42", "HEL-42"],
    ["hel-42", "HEL-42"],
    ["hel42", "HEL-42"],
    ["hel 42", "HEL-42"],
    ["42", "HEL-42"],
    ["#77", "pr"],
    ["77", "pr"],
    ["hel", "project"],
    ["maya.lindstrom@example.com", "maya"],
    ["helix/hel-42-stripe-timeout", "pr"],
  ])("puts the exact identifier %s first", (query, expected) => {
    expect(keys(index, query)[0]).toBe(expected);
  });

  it("prefers the identifier to an unrelated number", () => {
    const both = indexOf(
      ["pr", "Unrelated", { keywords: ["#42"], updatedAt: NOW, weight: 1 }],
      issue(42, "Payment timeout"),
    );
    expect(keys(both, "42")).toEqual(["HEL-42", "pr"]);
  });

  it("completes identifiers while they are typed", () => {
    const found = keys(index, "hel-4");
    expect(found[0]).toBe("HEL-4");
    expect(found).toEqual(expect.arrayContaining(["HEL-42", "HEL-43", "HEL-420", "HEL-421", "HEL-430"]));
    expect(found).not.toContain("HEL-12");
  });

  it.each([
    ["short", "HEL-120"], // beginning
    ["board", "HEL-120"], // middle
    ["export inv", "HEL-43"],
    ["inv export", "HEL-43"], // any order
    ["rebuild key", "HEL-421"],
    ["usesearchindex", "HEL-421"],
    ["search index", "HEL-421"],
    ["index.ts", "HEL-421"], // a file name in the text
    ["lindstrom", "maya"], // without the accent
    ["muller sohne", "acme"],
    ["mueller", "acme"], // only in the email address
  ])("finds partial words: %s", (query, expected) => {
    expect(keys(index, query)[0]).toBe(expected);
  });

  it.each([
    ["chekout", "HEL-12"], // missing letter
    ["checkuot", "HEL-12"], // swapped letters
    ["chceckout", "HEL-12"], // extra letter
    ["nottificaton", "HEL-420"], // two edits
    ["hceckout", "HEL-12"], // first letters swapped
    ["keybaord shortcts", "HEL-120"],
    ["webhok", "HEL-430"],
    ["invioce export", "HEL-43"],
    ["notificatoi", "HEL-420"], // still typing
  ])("forgives the typo in %s", (query, expected) => {
    expect(keys(index, query)[0]).toBe(expected);
  });

  it("does not forgive typos in short words and numbers", () => {
    expect(keys(index, "pfd")).toEqual([]);
    expect(keys(index, "hel-999")).toEqual([]);
  });

  it.each([
    ["検索", "jp"],
    ["画面", "jp"],
    ["検索画面でエラー", "jp"],
    ["本文", "jp"],
    ["る", "jp"],
    ["로그인", "kr"],
  ])("finds %s inside text without spaces", (query, expected) => {
    expect(keys(index, query)).toEqual([expected]);
  });
  it("needs CJK characters to be next to each other", () => {
    expect(keys(index, "画検")).toEqual([]);
    expect(keys(index, "検索エラー")).toEqual([]);
    expect(keys(index, "検索 エラー")).toEqual(["jp"]);
  });

  it("needs every word, but forgives one of four or more", () => {
    expect(keys(index, "payment timeout zebra")).toEqual([]);
    expect(keys(index, "payment timeout during zebra")).toEqual(["HEL-42"]);
    expect(keys(index, "payment timeout zebra giraffe")).toEqual([]);
    const complete = index.search("payment timeout during checkout", { now: NOW })[0]!;
    const incomplete = index.search("payment timeout during zebra", { now: NOW })[0]!;
    expect(complete.score).toBeGreaterThan(2 * incomplete.score);
  });

  it("does not take the first letter of the next word for part of this one", () => {
    const found = keys(
      indexOf(["a", "Errors in staging"], ["b", "Install fails"], ["c", "Insights"], ["d", "Inside"]),
      "ins",
    );
    expect(found.sort()).toEqual(["b", "c", "d"]);
  });

  it("finds nothing for nothing", () => {
    for (const query of ["", "   ", "-", "…", "\u0301", "()"]) expect(keys(index, query)).toEqual([]);
  });
});

describe("ranking", () => {
  it("orders kinds of match as people expect", () => {
    const index = indexOf(
      ["typo", "Chekout is broken"],
      ["text", "Broken page", { text: "It happens at checkout for everyone" }],
      ["scattered", "Precheckout survey"],
      ["word", "Broken checkout"],
      ["prefix", "Checkout is broken"],
      ["exact", "Checkout"],
      ["identifier", "Anything", { keywords: ["checkout"] }],
    );
    expect(keys(index, "checkout")).toEqual(["identifier", "exact", "prefix", "word", "scattered", "text"]);
    // With few results typos are considered too, and still come last.
    expect(keys(indexOf(["typo", "Chekout is broken"], ["text", "Broken", { text: "checkout" }]), "checkout")).toEqual([
      "text",
      "typo",
    ]);
  });

  it("prefers words in order and close together", () => {
    const index = indexOf(
      ["far", "Export of the weekly team report as invoice"],
      ["reversed", "Invoice export"],
      ["near", "Broken export of invoice"],
      ["together", "Broken export invoice"],
      ["prefix", "Export invoice as PDF"],
    );
    expect(keys(index, "export invoice")).toEqual(["prefix", "together", "near", "far", "reversed"]);
  });

  it("breaks ties by length, age and weight, and then by key", () => {
    expect(keys(indexOf(["long", "Login page looks different"], ["short", "Login page"]), "login")).toEqual([
      "short",
      "long",
    ]);
    const old = { updatedAt: NOW - 300 * DAY };
    expect(keys(indexOf(["a", "Login", old], ["b", "Login", { updatedAt: NOW }]), "login")).toEqual(["b", "a"]);
    expect(keys(indexOf(["a", "Login"], ["b", "Login", { weight: 1 }]), "login")).toEqual(["b", "a"]);
    expect(keys(indexOf(["b", "Login"], ["a", "Login"], ["c", "Login"]), "login")).toEqual(["a", "b", "c"]);
  });
  it("never lets a tie-breaker beat a better match", () => {
    const index = indexOf(
      ["text", "Old", { text: "login", updatedAt: NOW, weight: 1 }],
      ["title", "A very long title that mentions, among many other things, the login", { updatedAt: 1 }],
    );
    expect(keys(index, "login")).toEqual(["title", "text"]);
  });

  it("gives the same order however the documents arrived", () => {
    const docs = buildCorpus(1500, NOW);
    const forward = new SearchIndex();
    const backward = new SearchIndex();
    for (const each of docs) forward.upsert(each);
    for (const each of [...docs].reverse()) backward.upsert({ ...each, title: "placeholder" });
    for (const each of [...docs].reverse()) backward.upsert(each);
    for (const query of ["s", "check", "sign in", "fix crash", "chekout", "42", "hel 4", "the page when it", "ing"]) {
      expect(backward.search(query, { now: NOW, limit: 30 }), query).toEqual(
        forward.search(query, { now: NOW, limit: 30 }),
      );
    }
  });

  it("finds the best of many near-identical documents", () => {
    const index = new SearchIndex();
    for (let number = 0; number < 5000; number++) {
      index.upsert(doc([`filler-${number}`, `Sign in problem ${number}`, { updatedAt: NOW }]));
    }
    index.upsert(doc(["wanted", "Sign in"]));
    expect(keys(index, "sign in", { limit: 5 })[0]).toBe("wanted");
    expect(keys(index, "signin", { limit: 5 })[0]).toBe("wanted");
  });
});

describe("options", () => {
  const index = workspace();
  it("limits, and filters before it limits", () => {
    expect(keys(index, "checkout", { limit: 1 })).toEqual(["HEL-12"]);
    expect(keys(index, "checkout", { limit: 1, filter: (each) => each.key !== "HEL-12" })).toEqual(["HEL-4"]);
    expect(keys(index, "stripe", { limit: 1, types: ["pull_request"] })).toEqual(["pr"]);
    expect(keys(index, "stripe", { types: [] })).toEqual([]);
    expect(keys(index, "checkout", { limit: 0 })).toEqual([]);
  });
  it("multiplies by the boost, even for something that would not have made the first cut", () => {
    const big = new SearchIndex();
    for (let number = 0; number < 3000; number++)
      big.upsert(doc([`a${number}`, `Report ${number}`, { updatedAt: NOW }]));
    big.upsert(doc(["mine", "Quarterly report about something else entirely"]));
    const boost = (each: SearchDoc) => (each.key === "mine" ? 2 : 1);
    expect(keys(big, "rep", { limit: 3, boost })[0]).toBe("mine");
    expect(keys(big, "quarterly", { boost: () => 0 })).toEqual([]);
    expect(keys(big, "quarterly", { boost: () => Number.NaN })).toEqual(["mine"]);
  });
});

describe("highlighting", () => {
  /** Shows matches as "[sign] [in] fails". */
  const highlight = (index: SearchIndex, query: string) =>
    index.search(query, { now: NOW }).map(({ doc: { title, text = "" }, matches }) =>
      matches.map(({ field, ranges, keyword }) => {
        const source = field === "title" ? title : field === "text" ? text : keyword!;
        let result = "";
        let at = 0;
        for (const [start, end] of ranges) {
          result += `${source.slice(at, start)}[${source.slice(start, end)}]`;
          at = end;
        }
        return `${field}: ${result}${source.slice(at)}`;
      }),
    );

  it.each<[query: string, title: string, expected: string]>([
    ["sign in", "Sign in fails", "[Sign] [in] fails"],
    ["signin", "Sign in fails", "[Sign in] fails"],
    ["signin", "Broken sign-in page", "Broken [sign-in] page"],
    ["sign in", "signIn fails", "[signIn] fails"],
    ["short", "Keyboard shortcuts", "Keyboard [short]cuts"],
    ["cuts", "Keyboard shortcuts", "Keyboard short[cuts]"],
    ["creme", "🔥🔥 Crème brûlée", "🔥🔥 [Crème] brûlée"],
    ["creme", "👩‍💻 Cre\u0300me", "👩‍💻 [Cre\u0300me]"],
    ["strasse", "Hauptstraße 5", "Haupt[straße] 5"],
    ["画面", "検索画面", "検索[画面]"],
    ["🔥", "On 🔥 again", "On [🔥] again"],
    ["checkuot", "Broken checkout page", "Broken [checkout] page"],
    ["page broken", "Broken checkout page", "[Broken] checkout [page]"],
  ])("marks %s in %s", (query, title, expected) => {
    expect(highlight(indexOf(["a", title]), query)[0]).toEqual([`title: ${expected}`]);
  });

  it("says which field matched", () => {
    const index = indexOf([
      "a",
      "Blank page",
      { text: "Résumé upload fails", keywords: ["HEL-42", "maya@example.com"] },
    ]);
    expect(highlight(index, "resume upload")).toEqual([["text: [Résumé] [upload] fails"]]);
    expect(highlight(index, "page upload")).toEqual([["title: Blank [page]", "text: Résumé [upload] fails"]]);
    expect(highlight(index, "42")).toEqual([["keyword: HEL-[42]"]]);
    expect(highlight(index, "hel4")).toEqual([["keyword: [HEL-4]2"]]);
    expect(highlight(index, "example")).toEqual([["keyword: maya@[example].com"]]);
  });

  it("returns sorted ranges inside the original for any text", () => {
    const random = randomizer(11);
    for (let round = 0; round < 1500; round++) {
      const title = randomText(random, 20);
      const index = indexOf(["a", title, { text: randomText(random, 30) }], ["b", randomText(random, 20)]);
      const at = Math.floor(random() * title.length);
      for (const query of [title, title.slice(at, at + 5), randomText(random, 5)]) {
        for (const result of index.search(query)) {
          expect(result.score).toBeGreaterThan(0);
          for (const { field, ranges } of result.matches) {
            const source = (field === "title" ? result.doc.title : result.doc.text) ?? "";
            let last = 0;
            for (const [start, end] of ranges) {
              expect(start).toBeGreaterThanOrEqual(last);
              expect(end).toBeGreaterThan(start);
              expect(end).toBeLessThanOrEqual(source.length);
              last = end;
            }
          }
        }
      }
    }
  });
});

describe("changes", () => {
  it("replaces, removes and clears", () => {
    const index = indexOf(["a", "Login page"], ["b", "Login form"]);
    expect(index.size).toBe(2);
    index.upsert(doc(["a", "Billing page", { text: "form" }]));
    expect(index.size).toBe(2);
    expect(keys(index, "login")).toEqual(["b"]);
    expect(keys(index, "form")).toEqual(["b", "a"]);
    index.remove("b");
    index.remove("unknown");
    expect(keys(index, "login")).toEqual([]);
    index.clear();
    expect(index.size).toBe(0);
    expect(keys(index, "billing")).toEqual([]);
    index.upsert(doc(["c", "Billing"]));
    expect(keys(index, "billing")).toEqual(["c"]);
  });

  it("returns the latest document when only other properties changed", () => {
    const index = indexOf(["a", "Login page", { projectId: "one" }], ["b", "Login page two"]);
    index.upsert(doc(["a", "Login page", { projectId: "two", type: "feedback", updatedAt: NOW }]));
    expect(index.search("login page", { now: NOW, types: ["feedback"] })[0]!.doc.projectId).toBe("two");
  });

  it("survives documents that are changed in place", () => {
    const index = new SearchIndex();
    const shared = doc(["a", "Login page", { keywords: ["one"] }]);
    index.upsert(shared);
    shared.title = "Billing page";
    shared.keywords!.push("two");
    index.upsert(shared);
    expect(keys(index, "login")).toEqual([]);
    expect(keys(index, "billing two")).toEqual(["a"]);
    index.remove("a");
    expect(measure(index)).toEqual({ words: 0, postings: 0, lists: 0, slots: 1 });
  });

  it("agrees with a fresh index after thousands of random changes", () => {
    const random = randomizer(3);
    const corpus = buildCorpus(400, NOW);
    const index = new SearchIndex();
    const expected = new Map<string, SearchDoc>();
    for (let step = 0; step < 6000; step++) {
      const { key } = corpus[Math.floor(random() * 200)]!;
      if (random() < 0.3) {
        index.remove(key);
        expected.delete(key);
      } else {
        const next = { ...corpus[Math.floor(random() * corpus.length)]!, key };
        index.upsert(next);
        expected.set(key, next);
      }
    }
    const fresh = new SearchIndex();
    for (const each of expected.values()) fresh.upsert(each);
    expect(index.size).toBe(expected.size);
    expect({ ...measure(index), slots: 0 }).toEqual({ ...measure(fresh), slots: 0 });
    for (const query of ["s", "check", "sign in", "crash safari", "paymnet", "hel 4"]) {
      expect(index.search(query, { now: NOW }), query).toEqual(fresh.search(query, { now: NOW }));
    }
  });

  it("finds everything that reading every document would find", () => {
    const random = randomizer(21);
    const docs = buildCorpus(500, NOW);
    const index = new SearchIndex();
    for (const each of docs) index.upsert(each);
    for (let round = 0; round < 150; round++) {
      // A piece of a real document, usually cut in the middle of a word.
      const { title, text = "", keywords = [""] } = docs[Math.floor(random() * docs.length)]!;
      const source = [title, text, keywords[0]!][round % 3]!;
      const at = Math.floor(random() * source.length);
      const query = source.slice(at, at + 2 + Math.floor(random() * 14));
      const needle = toNeedle(query);
      if (!needle) continue;
      const expected = docs
        .filter(
          (each) => score({ title: each.title, text: each.text ?? "", keywords: each.keywords ?? [] }, needle) > 0,
        )
        .map(({ key }) => key);
      const found = new Set(keys(index, query, { limit: docs.length }));
      expect(
        expected.filter((key) => !found.has(key)),
        query,
      ).toEqual([]);
    }
  });

  it("does not grow when the same documents change over a long session", () => {
    const update = (index: SearchIndex, round: number) => {
      for (let key = 0; key < 5; key++) {
        const text = `attempt${round * 7} finished after ${round}ms`;
        index.upsert(
          doc([`run-${key}`, `Build ${round}-${key} token${round}x${key}`, { text, keywords: [`B-${round}`] }]),
        );
      }
    };
    const index = new SearchIndex();
    for (let round = 10_000; round < 16_000; round++) update(index, round);
    const fresh = new SearchIndex();
    update(fresh, 15_999);
    expect(measure(index)).toEqual(measure(fresh));
    for (let key = 0; key < 5; key++) index.remove(`run-${key}`);
    expect(measure(index)).toEqual({ words: 0, postings: 0, lists: 0, slots: 5 });
  });
});

/** Counts what the index holds on to. Reads private state, because a leak cannot be seen from outside. */
function measure(index: SearchIndex) {
  const { terms, entries } = index as unknown as {
    terms: { size: number; postings: number[][]; beginnings: Map<number, number[]>; trigrams: Map<number, number[]> };
    entries: unknown[];
  };
  const total = (lists: Iterable<number[]>) => [...lists].reduce((sum, list) => sum + list.length, 0);
  return {
    words: terms.size,
    postings: total(terms.postings),
    lists: total(terms.beginnings.values()) + total(terms.trigrams.values()),
    slots: entries.length,
  };
}
