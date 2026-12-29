import type { SearchDoc } from "../src/index.ts";

/** Fixed pseudo-random numbers, so every run sees the same corpus. */
export function randomizer(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const list = (words: string) => words.split(" ");
const VERBS = list(
  "Fix Add Improve Remove Investigate Update Refactor Support Prevent Restore Rework Document Speed Handle Allow",
);
const THINGS = list(
  "checkout login sign-in signup password invoice billing dashboard search editor webhook export import calendar avatar " +
    "notification sidebar onboarding session upload payment refund cart shipping coupon profile timeline migration OAuth2 " +
    "SearchIndex websocket cache permission workspace runner recording screenshot attachment pagination dropdown tooltip " +
    "keyboard clipboard markdown template report chart filter label comment mention reminder subscription receipt",
);
const PROBLEMS = list(
  "crash timeout flicker regression error failure leak race deadlock delay overlap truncation duplicate mismatch corruption " +
    "warning freeze loop conflict redirect",
);
const PLACES = list(
  "Safari Firefox Chrome iOS Android Windows macOS Linux staging production mobile tablet desktop Edge",
);
const SYLLABLES = list(
  "ba ce di fo gu ha je ki lo mu na pe qui ro su ta ve wi xo yu za bri cla dre fli gro sta pre tro",
);

/** 20,000 documents with the shape of a large workspace: identifiers, titles, excerpts, rare words and dates. */
export function buildCorpus(count: number, now: number): SearchDoc[] {
  const random = randomizer(42);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  // A long tail of rare words: names, file names and jargon are most of the vocabulary of a real workspace.
  const rare = Array.from({ length: Math.round(count * 0.6) }, () =>
    Array.from({ length: 2 + Math.floor(random() * 3) }, () => pick(SYLLABLES)).join(""),
  );
  const common = [...VERBS.map((verb) => verb.toLowerCase()), ...THINGS, ...PROBLEMS, ...PLACES];
  const filler = list(
    "the a when user after is on in it to and with we page button not does open then again while from",
  );
  const word = () => {
    const roll = random();
    return roll < 0.45 ? pick(filler) : roll < 0.85 ? pick(common) : pick(rare);
  };
  const sentence = (length: number) => Array.from({ length }, word).join(" ");

  return Array.from({ length: count }, (_, index) => {
    const kind = index % 10;
    const updatedAt = now - Math.floor(random() * 400) * 86_400_000;
    const title = `${pick(VERBS)} ${pick(THINGS)} ${pick(PROBLEMS)} on ${pick(PLACES)}${random() < 0.5 ? ` ${sentence(3)}` : ""}`;
    if (kind < 6) {
      const identifier = `${pick(["HEL", "SHOP", "API"])}-${index + 1}`;
      return {
        key: `issue:${index}`,
        type: "issue",
        id: `${index}`,
        title,
        text: sentence(36),
        keywords: [identifier],
        updatedAt,
      };
    }
    if (kind < 8)
      return {
        key: `feedback:${index}`,
        type: "feedback",
        id: `${index}`,
        title: sentence(7),
        text: sentence(36),
        updatedAt,
      };
    if (kind < 9) {
      const keywords = [`#${index}`, `helix/hel-${index}-${pick(THINGS)}`];
      return { key: `pull_request:${index}`, type: "pull_request", id: `${index}`, title, keywords, updatedAt };
    }
    const name = `${pick(rare)} ${pick(rare)}`;
    const keywords = [`${name.replace(" ", ".")}@${pick(rare)}.com`];
    return { key: `customer:${index}`, type: "customer", id: `${index}`, title: name, keywords, updatedAt };
  });
}

/** What people type into a command bar, including unfinished and mistyped words. */
export const QUERIES = list(
  "s se e t in che checkout HEL-4 hel42 42 signin chekout notifcation paymnet zzzzzz ing",
).concat([
  "sign in",
  "checkout crash",
  "crash safari checkout",
  "fix login timeout on firefox",
  "invoice export err",
  "hel 42",
  "maya@acme.com",
  "the page does not open",
  "workspce permision",
  "SearchIndex leak",
  "s i",
  "onboarding",
  "inform",
]);

const PIECES = [
  ..."abcXYZ019 \t\n\"\\-_:,.<>=/#@'()",
  ..."éßæÆİıſǅ…™½²ｶﾞＡ　かが漢字한글ไทयि",
  ..."\u0301\u0327\u200d\ufe0f\ud83d\udd25\u00a0",
  "🔥",
  "👩‍💻",
  "𠮷",
  "is:",
  "-label:",
  "status:",
  "priority:>",
  "in progress",
  "created:",
  "HEL-42",
];
/** Anything a keyboard, a clipboard or an attacker could produce, including broken surrogate pairs. */
export function randomText(random: () => number, most: number): string {
  let text = "";
  for (let left = Math.floor(random() * most); left > 0; left--) text += PIECES[Math.floor(random() * PIECES.length)];
  return text;
}
