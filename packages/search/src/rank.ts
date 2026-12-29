import { type Analyzed, analyze, hasDigit, isDigits, originalRange, startsSolo, wordEnd } from "./text.ts";
import { allowedEdits, fewestEdits, letterMasks, matchTypo } from "./typo.ts";

/**
 * Scores come in bands, so the kind of match always decides first. Quality moves a result inside its band, and
 * `tieBreak` adds at most TIE_BREAK points, which is less than the distance between any two bands.
 */
export const BAND = {
  identifier: 1000,
  identifierNumber: 950,
  /** "#42", which is less of a name than HEL-42 when someone types 42. */
  plainNumber: 900,
  exactTitle: 800,
  /** Up to 700. */
  titlePrefix: 600,
  identifierPrefix: 570,
  /** All words at word starts, in order. Up to 540. */
  inOrder: 420,
  /** Beginnings of successive words: "gti" for "Go to issues". Only for short lists. Up to 380. */
  initials: 330,
  /** All words somewhere in the title. Up to 340. */
  scattered: 260,
  /** Some words only in keywords or text. Up to 240. */
  mixed: 100,
  /** At least one word only matches with a typo. Up to 90. */
  typo: 20,
} as const;
const TIE_BREAK = { recency: 10, weight: 10, shortness: 8 };
const MISSING_WORD = 0.7;
const DAY = 86_400_000;
const MAX_WORDS = 16;
export const MAX_WORD_LENGTH = 64;

/** The search text, ready to compare. */
export interface Needle {
  words: string[];
  compact: string;
  /** How many words may be missing: one, once there are four or more. */
  slack: 0 | 1;
  /** Second attempt, when strict matching found too little: typos and unfinished word pairs count too. */
  loose: boolean;
}

export function toNeedle(query: string, loose = false): Needle | null {
  const text = analyze(query);
  const words: string[] = [];
  let typed = 0;
  let solo = false;
  for (let index = 0; index < text.starts.length && words.length < MAX_WORDS; index++) {
    const word = text.squash.slice(text.starts[index], wordEnd(text, index)).slice(0, MAX_WORD_LENGTH);
    if (!text.glued[index]) typed++;
    const isSolo = startsSolo(word);
    // Without spaces to split on, a run of CJK characters is looked up as one substring.
    if (isSolo && solo && text.glued[index]) words[words.length - 1] = (words.at(-1) + word).slice(0, MAX_WORD_LENGTH);
    else words.push(word);
    solo = isSolo;
  }
  if (words.length === 0) return null;
  return { words, compact: text.squash, slack: typed >= 4 ? 1 : 0, loose };
}

/** A matched range in squashed text. Quality: 1 is a whole word, less is a part of one. */
export interface Hit {
  start: number;
  end: number;
  quality: number;
  typo: boolean;
}

/** Whether `word` starts at the given word, possibly running on into the next ones: "signin" matches "Sign in". */
function hitAt(text: Analyzed, index: number, word: string, loose: boolean): Hit | null {
  const start = text.starts[index]!;
  if (!text.squash.startsWith(word, start)) return null;
  const end = start + word.length;
  let next = index + 1;
  let spaced = false;
  while (next < text.starts.length && text.starts[next]! < end) spaced = !text.glued[next++] || spaced;
  const boundary = text.starts[next] ?? text.squash.length;
  // Neither is "a in" a way to write "ain".
  if (spaced && wordEnd(text, index) - start < 2) return null;
  if (end === boundary) return { start, end, quality: spaced ? 0.9 : 1, typo: false };
  // Reaching across a space into just one or two letters of the next word is a coincidence: "ins" in "in staging".
  if (spaced && !loose && end - text.starts[next - 1]! < 3) return null;
  const quality = spaced ? 0.7 : 0.8 + (0.15 * word.length) / (boundary - start);
  return { start, end, quality, typo: false };
}

/** A match inside a word. It may cross "sign|In" but not a space. */
function hitInside(text: Analyzed, word: string): Hit | null {
  if (word.length < 3 || isDigits(word)) return null;
  for (let start = text.squash.indexOf(word); start >= 0; start = text.squash.indexOf(word, start + 1)) {
    const end = start + word.length;
    let clean = true;
    for (let index = 0; index < text.starts.length && text.starts[index]! < end; index++) {
      if (text.starts[index]! > start && !text.glued[index]) clean = false;
    }
    if (clean) return { start, end, quality: 0.5, typo: false };
  }
  return null;
}

export function typoQuality(edits: number, wholeWord: boolean, sameFirstLetter: boolean): number {
  return 0.8 - 0.2 * edits - (wholeWord ? 0 : 0.1) - (sameFirstLetter ? 0 : 0.1);
}

function hitWithTypo(text: Analyzed, word: string): Hit | null {
  const max = allowedEdits(word);
  if (max === 0) return null;
  const [once, twice] = letterMasks(word);
  let best: Hit | null = null;
  for (let index = 0; index < text.starts.length; index++) {
    const start = text.starts[index]!;
    let last = index;
    while (text.glued[last + 1]) last++;
    // The word alone, then everything attached to it, so "githb" still finds "GitHub".
    for (const until of last > index ? [wordEnd(text, index), wordEnd(text, last)] : [wordEnd(text, index)]) {
      const target = text.squash.slice(start, until);
      if (fewestEdits(once, twice, ...letterMasks(target)) > max) continue;
      const typo = matchTypo(word, target, max);
      if (!typo) continue;
      const quality = typoQuality(typo.edits, typo.length === target.length, word[0] === target[0]);
      if (!best || quality > best.quality) best = { start, end: start + typo.length, quality, typo: true };
    }
  }
  return best;
}

/** The best match for one word anywhere in a field. */
function bestHit(text: Analyzed, word: string, loose: boolean): Hit | null {
  let best: Hit | null = null;
  for (let index = 0; index < text.starts.length; index++) {
    const hit = hitAt(text, index, word, loose);
    if (hit && (!best || hit.quality > best.quality)) best = hit;
    if (best?.quality === 1) return best;
  }
  return best ?? hitInside(text, word) ?? (loose ? hitWithTypo(text, word) : null);
}

interface Chain {
  hits: Hit[];
  /** Index of the first matched word. */
  first: number;
  /** Words of the text left out between matches. */
  skipped: number;
  quality: number;
}

/** All words at word starts, in the order they were typed, with as little as possible in between. */
function chain(text: Analyzed, needle: Needle): Chain | null {
  let best: Chain | null = null;
  for (let first = 0; first < text.starts.length; first++) {
    const start = hitAt(text, first, needle.words[0]!, needle.loose);
    if (!start) continue;
    const hits = [start];
    let skipped = 0;
    let total = start.quality;
    let at = first;
    for (let index = 1; index < needle.words.length; index++) {
      const word = needle.words[index]!;
      const { end } = hits[index - 1]!;
      while (at < text.starts.length && text.starts[at]! < end) at++;
      const expected = at;
      const boundary = text.starts[at] ?? text.squash.length;
      // "sign in" typed for "Signin": the second word continues the one the first word started.
      const joined: Hit | null =
        end < boundary && end + word.length <= boundary && text.squash.startsWith(word, end)
          ? { start: end, end: end + word.length, quality: 0.9, typo: false }
          : null;
      let hit = joined?.end === boundary ? joined : null;
      if (!hit) {
        while (at < text.starts.length && !hit) hit = hitAt(text, at++, word, needle.loose);
        if (hit) skipped += at - 1 - expected;
        else {
          hit = joined;
          at = expected;
        }
      }
      if (!hit) break;
      hits.push(hit);
      total += hit.quality;
    }
    if (hits.length < needle.words.length) continue;
    const quality = total / hits.length;
    if (!best || skipped < best.skipped || (skipped === best.skipped && quality > best.quality)) {
      best = { hits, first, skipped, quality };
    }
    if (skipped === 0 && (quality === 1 || first === 0)) break;
  }
  return best;
}

function scoreChain(text: Analyzed, needle: Needle, found: Chain): number {
  if (text.squash === needle.compact) return BAND.exactTitle;
  if (found.first === 0 && found.skipped === 0) {
    return BAND.titlePrefix + 60 * found.quality + (40 * needle.compact.length) / text.squash.length;
  }
  return BAND.inOrder + 60 * found.quality + 60 / (1 + found.skipped);
}

/** "HEL-42": letters, then a number that people also use alone. */
export const isNumbered = (keyword: Analyzed) =>
  keyword.starts.length === 2 &&
  isDigits(keyword.squash.slice(keyword.starts[1])) &&
  /^[a-z][a-z0-9]*$/.test(keyword.squash.slice(0, keyword.starts[1]));

function scoreIdentifier(keyword: Analyzed, needle: Needle): { score: number; hit: Hit } | null {
  const { compact } = needle;
  const whole = { start: 0, end: compact.length, quality: 1, typo: false };
  if (keyword.squash === compact) {
    return { score: isDigits(compact) ? BAND.plainNumber : BAND.identifier, hit: whole };
  }
  if (isNumbered(keyword) && keyword.squash.slice(keyword.starts[1]) === compact) {
    const start = keyword.starts[1]!;
    return { score: BAND.identifierNumber, hit: { start, end: keyword.squash.length, quality: 1, typo: false } };
  }
  // Letters alone are more likely the beginning of a word than of an identifier: "hel" is not only HEL-1 to HEL-999.
  const specific = needle.words.length > 1 || (hasDigit(compact) && !isDigits(compact));
  if (specific && keyword.squash.startsWith(compact)) {
    return { score: BAND.identifierPrefix + (20 * compact.length) / keyword.squash.length, hit: whole };
  }
  return null;
}

export interface Fields {
  title: string;
  text: string;
  keywords: readonly string[];
}
export interface SearchMatch {
  field: "title" | "text" | "keyword";
  /** [start, end) offsets into the original string, sorted and not overlapping. */
  ranges: [start: number, end: number][];
  keyword?: string;
}

export function toRanges(text: Analyzed, hits: readonly Hit[]): [number, number][] {
  const ranges = hits.map((hit) => originalRange(text, hit.start, hit.end)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

/** Scores one document, 0 when it does not match. Pass `matches` to also collect what to highlight, which costs more. */
export function score(fields: Fields, needle: Needle, matches?: SearchMatch[]): number {
  const title = analyze(fields.title);
  const keywords = fields.keywords.map(analyze);

  let identifier: { score: number; hit: Hit } | null = null;
  let identifierAt = 0;
  for (let index = 0; index < keywords.length; index++) {
    const found = scoreIdentifier(keywords[index]!, needle);
    if (found && (!identifier || found.score > identifier.score)) {
      identifier = found;
      identifierAt = index;
    }
  }
  const inTitle = chain(title, needle);
  const chainScore = inTitle ? scoreChain(title, needle, inTitle) : 0;
  if (matches) {
    if (inTitle) matches.push({ field: "title", ranges: toRanges(title, inTitle.hits) });
    if (identifier) {
      const ranges = toRanges(keywords[identifierAt]!, [identifier.hit]);
      matches.push({ field: "keyword", ranges, keyword: fields.keywords[identifierAt]! });
    }
  }
  if (identifier || inTitle) return Math.max(identifier?.score ?? 0, chainScore);
  return scoreWords(fields, title, keywords, needle, matches);
}

/** Every word on its own, wherever it matches best. */
function scoreWords(
  fields: Fields,
  title: Analyzed,
  keywords: Analyzed[],
  needle: Needle,
  matches?: SearchMatch[],
): number {
  const { words, loose } = needle;
  const titleHits: Hit[] = [];
  const keywordHits: Hit[][] = keywords.map(() => []);
  let text: Analyzed | null = null;
  let total = 0;
  let missing = 0;
  let outside = false;
  let typo = false;

  for (const word of words) {
    const hit = bestHit(title, word, loose);
    if (hit && !hit.typo) {
      titleHits.push(hit);
      total += hit.quality;
      continue;
    }
    // A clean match elsewhere beats a typo in the title.
    let best = hit;
    let value = hit?.quality ?? 0;
    let place = titleHits;
    for (let index = 0; index < keywords.length; index++) {
      const found = bestHit(keywords[index]!, word, loose);
      if (found && isBetter(found, 0.5, best, value)) {
        best = found;
        value = found.quality * 0.5;
        place = keywordHits[index]!;
      }
    }
    if (!best || best.typo) {
      text ??= analyze(fields.text);
      const found = bestHit(text, word, loose);
      if (found && isBetter(found, 0.45, best, value)) {
        best = found;
        value = found.quality * 0.45;
        place = [];
      }
    }
    if (!best) missing++;
    else {
      place.push(best);
      typo ||= best.typo;
    }
    outside ||= place !== titleHits;
    total += value;
  }

  if (missing > needle.slack) return 0;

  if (matches) {
    if (titleHits.length > 0) matches.push({ field: "title", ranges: toRanges(title, titleHits) });
    keywordHits.forEach((hits, index) => {
      if (hits.length === 0) return;
      matches.push({ field: "keyword", ranges: toRanges(keywords[index]!, hits), keyword: fields.keywords[index]! });
    });
    if (text) {
      const hits = words.map((word) => bestHit(text, word, loose)).filter((hit) => hit !== null);
      if (hits.length > 0) matches.push({ field: "text", ranges: toRanges(text, hits) });
    }
  }
  const quality = total / words.length;
  const base = typo
    ? BAND.typo + 70 * quality
    : outside || missing > 0
      ? BAND.mixed + 140 * quality
      : BAND.scattered + 80 * quality;
  return missing > 0 ? base * MISSING_WORD : base;
}

function isBetter(found: Hit, factor: number, best: Hit | null, value: number): boolean {
  if (!best) return true;
  if (found.typo !== best.typo) return best.typo;
  return found.quality * factor > value;
}

/** What separates otherwise equal results: shorter titles, importance and how recently something changed. */
export function standing(titleLength: number, weight: number): number {
  return TIE_BREAK.shortness / (1 + titleLength / 20) + TIE_BREAK.weight * Math.min(1, Math.max(0, weight));
}
export function recency(updatedAt: number, now: number): number {
  return updatedAt > 0 ? TIE_BREAK.recency / (1 + Math.max(0, now - updatedAt) / (30 * DAY)) : 0;
}

/**
 * Matches one short string, for commands and menu options. Accepts everything the index does, plus initials
 * ("gti" for "Go to issues") and letters in order ("crtiss" for "Create issue"). The scores use the same bands as
 * `SearchIndex`, so both kinds of result can be sorted into one list. An empty query matches everything with score 0.
 */
export function fuzzyScore(query: string, target: string): { score: number; ranges: [number, number][] } | null {
  const trimmed = query.trim();
  if (trimmed === "") return { score: 0, ranges: [] };
  const needle = toNeedle(trimmed, true);
  if (!needle) {
    const at = target.indexOf(trimmed);
    return at < 0 ? null : { score: BAND.mixed, ranges: [[at, at + trimmed.length]] };
  }
  const text = analyze(target);
  if (text.starts.length === 0) return null;
  const bonus = standing(text.squash.length, 0);
  const result = (value: number, hits: Hit[]) => ({ score: value + bonus, ranges: toRanges(text, hits) });

  const inOrder = chain(text, needle);
  if (inOrder) return result(scoreChain(text, needle, inOrder), inOrder.hits);

  const each = needle.words.map((word) => bestHit(text, word, true));
  const complete = each.every((hit) => hit !== null) ? (each as Hit[]) : null;
  const quality = complete ? complete.reduce((sum, hit) => sum + hit.quality, 0) / complete.length : 0;
  const hasTypo = complete?.some((hit) => hit.typo) ?? false;
  const initials = matchInitials(text, needle.compact);
  if (initials) return result(BAND.initials + 50 / (1 + initials.skipped), initials.hits);
  if (complete && !hasTypo) return result(BAND.scattered + 80 * quality, complete);

  const letters = matchLetters(text, needle.compact);
  if (letters) return result(BAND.mixed + 100 * letters.density, letters.hits);
  return complete ? result(BAND.typo + 70 * quality, complete) : null;
}

/** Splits the query into beginnings of successive words. Words may be skipped, letters may not. */
function matchInitials(text: Analyzed, query: string): { hits: Hit[]; skipped: number } | null {
  const count = text.starts.length;
  if (query.length < 2 || query.length > MAX_WORD_LENGTH || count < 2) return null;
  const failed = new Set<number>();
  const hits: Hit[] = [];
  const follow = (at: number, index: number): boolean => {
    if (at === query.length) return true;
    if (index === count || failed.has(at * count + index)) return false;
    const start = text.starts[index]!;
    const longest = Math.min(wordEnd(text, index) - start, query.length - at);
    let length = 0;
    while (length < longest && text.squash[start + length] === query[at + length]) length++;
    for (; length > 0; length--) {
      hits.push({ start, end: start + length, quality: 1, typo: false });
      if (follow(at + length, index + 1)) return true;
      hits.pop();
    }
    if (follow(at, index + 1)) return true;
    failed.add(at * count + index);
    return false;
  };
  if (!follow(0, 0)) return null;
  const skipped = text.starts.indexOf(hits.at(-1)!.start) + 1 - hits.length;
  // In a long sentence some word starts with almost any letter.
  return skipped <= hits.length ? { hits, skipped } : null;
}

/** Letters in order, starting at the beginning of a word and reasonably close together. */
function matchLetters(text: Analyzed, query: string): { hits: Hit[]; density: number } | null {
  if (query.length < 2) return null;
  let best: { hits: Hit[]; density: number } | null = null;
  for (const start of text.starts) {
    if (text.squash[start] !== query[0]) continue;
    const hits: Hit[] = [];
    let from = start;
    for (const letter of query) {
      const at = text.squash.indexOf(letter, from);
      if (at < 0) return best;
      const last = hits.at(-1);
      if (last?.end === at) last.end = at + letter.length;
      else hits.push({ start: at, end: at + letter.length, quality: 0.5, typo: false });
      from = at + letter.length;
    }
    const density = query.length / (from - start);
    if (density >= 0.35 && (!best || density > best.density)) best = { hits, density };
  }
  return best;
}
