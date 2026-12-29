import type { ObjectType } from "@helix/contracts";
import {
  type Fields,
  isNumbered,
  MAX_WORD_LENGTH,
  type Needle,
  recency,
  type SearchMatch,
  score,
  standing,
  toNeedle,
  typoQuality,
} from "./rank.ts";
import { PLACE, PLACE_BITS, TermTable } from "./terms.ts";
import { type Analyzed, analyze, fold, hasDigit, isDigits, startsSolo, wordEnd } from "./text.ts";
import { TopList } from "./top-list.ts";

export interface SearchDoc {
  key: string;
  type: ObjectType;
  id: string;
  title: string;
  /** Secondary text, e.g. an excerpt. */
  text?: string;
  /** Exact-ish handles: "HEL-42", emails, branch names. */
  keywords?: string[];
  projectId?: string | null;
  /** Unix milliseconds, for recency. */
  updatedAt?: number;
  /** Static importance, 0 to 1. */
  weight?: number;
}
export interface SearchResult {
  doc: SearchDoc;
  score: number;
  matches: SearchMatch[];
}
export interface SearchOptions {
  /** 50 unless given. */
  limit?: number;
  types?: readonly ObjectType[];
  now?: number;
  /** Multiplies the score, e.g. for something opened recently or in the current project. 0 hides a document. */
  boost?: (doc: SearchDoc) => number;
  filter?: (doc: SearchDoc) => boolean;
}

/** What was indexed. Kept apart from `doc`, so changing a document in place cannot corrupt the index. */
interface Entry extends Fields {
  doc: SearchDoc;
}

/** With fewer strict results than this, typos are considered as well. */
const ENOUGH = 3;
/**
 * Two common words such as "in" and "the" occur together in thousands of texts. Reading them all to see whether
 * "inthe" is one of them would take longer than a key press, so beyond this many only titles count.
 */
const MOST_TEXT_CHECKS = 2000;
const NO_KEYWORDS: readonly string[] = [];
const PLACE_MASK = (1 << PLACE_BITS) - 1;
const isTitle = (place: number) => place >= PLACE.title && place <= PLACE.lastTitle;
const NOWHERE = 255;

/*
 * Points for the first pass. They only have to put the right documents among the candidates; the second pass
 * (`score` in rank.ts) reads the actual strings and decides the order. Whole numbers, so that the order in which
 * terms are visited cannot change a sum.
 */
const IDENTIFIER_POINTS = 3200;
const NUMBER_POINTS = 3000;
const TITLE_POINTS = 1000;
const OUTSIDE_POINTS = 400;
const FIRST_WORD_POINTS = 100;
const NEXT_WORD_POINTS = 60;
const LATER_WORD_POINTS = 30;
const SAME_LENGTH_POINTS = 300;

export class SearchIndex {
  private readonly slots = new Map<string, number>();
  private readonly free: number[] = [];
  private entries: (Entry | undefined)[] = [];
  private terms = new TermTable();
  private readonly typeCodes = new Map<ObjectType, number>();
  private capacity = 0;

  // Per document, by slot.
  private typeOf = new Uint8Array(0);
  private titleLength = new Uint16Array(0);
  private standingOf = new Float32Array(0);
  private updatedAt = new Float64Array(0);

  // Per document, valid during one pass of one search: only where `seen` holds the number of that pass.
  private pass = 0;
  private seen = new Uint32Array(0);
  private matched = new Uint8Array(0);
  private latest = new Uint8Array(0);
  private points = new Int32Array(0);
  private latestPoints = new Int32Array(0);
  private latestPosition = new Uint8Array(0);
  private earlierPosition = new Uint8Array(0);
  private touched = new Int32Array(0);
  private touchedCount = 0;
  /** Similar words found during this search, by position in the query, since both passes may need them. */
  private similar: ({ id: number; quality: number }[] | undefined)[] = [];
  // For finding documents that contain two words, valid where it holds the number of the current pair.
  private pair = 0;
  private pairOf = new Uint32Array(0);
  private leftPlace = new Uint8Array(0);

  get size(): number {
    return this.slots.size;
  }

  upsert(doc: SearchDoc): void {
    let slot = this.slots.get(doc.key);
    const text = doc.text ?? "";
    const keywords = doc.keywords ?? NO_KEYWORDS;
    const before = slot === undefined ? undefined : this.entries[slot];
    if (slot === undefined) {
      slot = this.free.pop() ?? this.entries.length;
      if (slot >= this.capacity) this.grow();
      this.slots.set(doc.key, slot);
    }
    if (before && before.title === doc.title && before.text === text && isSame(before.keywords, keywords)) {
      // Most updates change a status or an assignee, not words.
      before.doc = doc;
    } else {
      const entry: Entry = { doc, title: doc.title, text, keywords: keywords.length > 0 ? [...keywords] : NO_KEYWORDS };
      const words = wordsOf(entry);
      if (before) {
        for (const [word, place] of wordsOf(before)) {
          if (words.get(word) === place) words.delete(word);
          else this.terms.remove(word, slot);
        }
      }
      for (const [word, place] of words) this.terms.add(word, slot, place);
      this.entries[slot] = entry;
      this.titleLength[slot] = Math.min(65535, analyze(doc.title).squash.length);
    }
    this.typeOf[slot] = this.typeCode(doc.type);
    this.updatedAt[slot] = doc.updatedAt ?? 0;
    this.standingOf[slot] = standing(this.titleLength[slot]!, doc.weight ?? 0);
  }

  remove(key: string): void {
    const slot = this.slots.get(key);
    if (slot === undefined) return;
    for (const word of wordsOf(this.entries[slot]!).keys()) this.terms.remove(word, slot);
    this.entries[slot] = undefined;
    this.slots.delete(key);
    this.free.push(slot);
  }

  clear(): void {
    this.slots.clear();
    this.free.length = 0;
    this.entries = [];
    this.terms = new TermTable();
  }

  search(query: string, options: SearchOptions = {}): SearchResult[] {
    const limit = Math.floor(options.limit ?? 50);
    const strict = toNeedle(query);
    if (!strict || !(limit > 0)) return [];
    const now = options.now ?? Date.now();
    this.similar.length = 0;

    // A few more than asked for, because the second pass can still reorder neighbours.
    const candidates = new TopList(limit * 2 + 32);
    const loose = { ...strict, loose: true };
    let needle = this.collect(strict, options, now, candidates) ? loose : strict;
    if (candidates.length < ENOUGH) {
      needle = loose;
      candidates.clear();
      this.collect(loose, options, now, candidates);
    }

    const ranked: { slot: number; key: string; score: number }[] = [];
    for (const slot of candidates.slots()) {
      const entry = this.entries[slot]!;
      const base = score(entry, needle);
      if (base === 0) continue;
      const total = base + this.standingOf[slot]! + recency(this.updatedAt[slot]!, now);
      ranked.push({ slot, key: entry.doc.key, score: total * boostOf(entry.doc, options) });
    }
    ranked.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
    return ranked.slice(0, limit).map((each) => {
      const entry = this.entries[each.slot]!;
      const matches: SearchMatch[] = [];
      score(entry, needle, matches);
      return { doc: entry.doc, score: each.score, matches };
    });
  }

  /**
   * First pass: finds every document that has the words and keeps the most promising.
   * Returns whether a word was only found by allowing typos.
   */
  private collect(needle: Needle, options: SearchOptions, now: number, into: TopList): boolean {
    this.pass++;
    this.touchedCount = 0;
    let typos = false;
    for (let index = 0; index < needle.words.length; index++) typos = this.matchWord(needle, index) || typos;

    const required = needle.words.length - needle.slack;
    const types = options.types && new Set(options.types.map((type) => this.typeCode(type)));
    const { boost, filter } = options;
    for (let index = 0; index < this.touchedCount; index++) {
      const slot = this.touched[index]!;
      if (this.matched[slot]! < required || (types && !types.has(this.typeOf[slot]!))) continue;
      const { doc } = this.entries[slot]!;
      let value = this.points[slot]! + 2 * (this.standingOf[slot]! + recency(this.updatedAt[slot]!, now));
      if (this.titleLength[slot] === needle.compact.length) value += SAME_LENGTH_POINTS;
      if (boost) value *= boostOf(doc, options);
      if (value > 0 && into.accepts(value, doc.key) && (!filter || filter(doc))) into.add(slot, value, doc.key);
    }
    return typos;
  }

  private matchWord(needle: Needle, index: number): boolean {
    const word = needle.words[index]!;
    if (startsSolo(word)) {
      this.matchSolo(word, index, needle.slack);
      return false;
    }
    let found = this.matchBeginning(word, index, needle.slack);
    if (index > 0) {
      // "sign in" also means "signin", and "hel 42" means "hel42".
      this.matchBeginning(needle.words[index - 1]! + word, index, needle.slack);
      if (index > 1) this.matchBeginning(needle.words.slice(0, index + 1).join(""), index, needle.slack);
    }
    if (isDigits(word)) return false;
    if (word.length >= 3) {
      this.terms.containing(word, (id) => {
        found = true;
        this.award(id, 50, false, hasDigit(word), index, needle.slack);
      });
    }
    if (this.matchPair(word, index, needle)) found = true;
    if (found && !needle.loose) return false;
    const similar = this.similarTo(word, index);
    for (const { id, quality } of similar) this.award(id, quality, false, false, index, needle.slack);
    return similar.length > 0;
  }

  private similarTo(word: string, index: number): { id: number; quality: number }[] {
    const known = this.similar[index];
    if (known) return known;
    const similar: { id: number; quality: number }[] = [];
    this.terms.similarTo(word, (id, typo) => {
      const target = this.terms.words[id]!;
      const quality = typoQuality(typo.edits, typo.length === target.length, word[0] === target[0]);
      similar.push({ id, quality: Math.round(quality * 60) });
    });
    this.similar[index] = similar;
    return similar;
  }

  private matchBeginning(word: string, index: number, slack: number): boolean {
    const digits = hasDigit(word);
    let found = false;
    this.terms.startingWith(word, (id) => {
      found = true;
      const length = this.terms.words[id]!.length;
      if (length === word.length) this.award(id, 100, true, digits, index, slack);
      else this.award(id, 80 + Math.floor((15 * word.length) / length), false, digits, index, slack);
    });
    return found;
  }

  /** "signin" finds "sign in": tries every way to cut the word in two and keeps documents where both halves touch. */
  private matchPair(word: string, index: number, needle: Needle): boolean {
    let found = false;
    for (let cut = 2; cut <= word.length - (needle.loose ? 1 : 2); cut++) {
      const left = this.terms.id(word.slice(0, cut));
      if (left === undefined) continue;
      const rest = word.slice(cut);
      const right: number[] = [];
      if (rest.length >= 3 || needle.loose) this.terms.startingWith(rest, (id) => right.push(id));
      else {
        const id = this.terms.id(rest);
        if (id !== undefined) right.push(id);
      }
      if (right.length === 0) continue;

      const pair = ++this.pair;
      for (const posting of this.terms.postings[left]!) {
        this.pairOf[posting >>> PLACE_BITS] = pair;
        this.leftPlace[posting >>> PLACE_BITS] = posting & PLACE_MASK;
      }
      const unsure: { slot: number; whole: boolean }[] = [];
      const credit = (slot: number, whole: boolean, points: number, position: number) => {
        this.give(slot, (whole ? 90 : 70) * (points / 100), position, index, needle.slack);
        found = true;
      };
      for (const id of right) {
        const whole = this.terms.words[id]!.length === rest.length;
        for (const posting of this.terms.postings[id]!) {
          const slot = posting >>> PLACE_BITS;
          if (this.pairOf[slot] !== pair) continue;
          const place = this.leftPlace[slot]!;
          const other = posting & PLACE_MASK;
          if (isTitle(place) && isTitle(other)) {
            if (other === place + 1) credit(slot, whole, TITLE_POINTS, place - PLACE.title);
            else if (touches(this.entries[slot]!.title, word, cut)) credit(slot, whole, TITLE_POINTS, NOWHERE);
            else unsure.push({ slot, whole });
          } else unsure.push({ slot, whole });
        }
      }
      if (unsure.length > MOST_TEXT_CHECKS) continue;
      for (const { slot, whole } of unsure) {
        const { title, text, keywords } = this.entries[slot]!;
        const inText = touches(text, word, cut) || keywords.some((each) => touches(each, word, cut));
        // The place of a word says nothing about the title when the word is also a keyword.
        const inTitle = this.leftPlace[slot]! < PLACE.title && touches(title, word, cut);
        if (inTitle || inText) credit(slot, whole, inTitle ? TITLE_POINTS : OUTSIDE_POINTS, NOWHERE);
      }
    }
    return found;
  }

  /** CJK text is indexed as pairs of characters, since it has no spaces to find words by. */
  private matchSolo(word: string, index: number, slack: number): void {
    const characters = Array.from(word);
    if (characters.length <= 2) {
      this.matchBeginning(word, index, slack);
      return;
    }
    let rarest: number[] | null = null;
    for (let at = 0; at + 1 < characters.length; at++) {
      const id = this.terms.id(characters[at]! + characters[at + 1]!);
      if (id === undefined) return;
      const postings = this.terms.postings[id]!;
      if (!rarest || postings.length < rarest.length) rarest = postings;
    }
    for (const posting of rarest!) {
      const slot = posting >>> PLACE_BITS;
      const entry = this.entries[slot]!;
      if (analyze(entry.title).squash.includes(word)) this.give(slot, TITLE_POINTS, NOWHERE, index, slack);
      else if ([entry.text, ...entry.keywords].some((each) => analyze(each).squash.includes(word))) {
        this.give(slot, OUTSIDE_POINTS, NOWHERE, index, slack);
      }
    }
  }

  /** Credits every document that has a term with matching the word at `index`. */
  private award(id: number, quality: number, whole: boolean, digits: boolean, index: number, slack: number): void {
    const inTitle = quality * (TITLE_POINTS / 100);
    const outside = quality * (OUTSIDE_POINTS / 100);
    const asKeyword = whole ? IDENTIFIER_POINTS : digits ? inTitle : outside;
    const asNumber = whole ? NUMBER_POINTS : outside;
    const { keyword, title, keywordPart } = PLACE;
    const bits = PLACE_BITS;
    const mask = PLACE_MASK;
    for (const posting of this.terms.postings[id]!) {
      const place = posting & mask;
      const slot = posting >>> bits;
      if (place >= keywordPart) this.give(slot, outside, NOWHERE, index, slack);
      else if (place >= title) this.give(slot, inTitle, place - title, index, slack);
      else this.give(slot, place === keyword ? asKeyword : asNumber, NOWHERE, index, slack);
    }
  }

  /** Records a match, keeping the best one per word and document. */
  private give(slot: number, points: number, position: number, index: number, slack: number): void {
    let total = points;
    if (this.seen[slot] !== this.pass) {
      if (index > slack) return;
      this.seen[slot] = this.pass;
      this.touched[this.touchedCount++] = slot;
      this.matched[slot] = 1;
      this.latest[slot] = index;
      this.earlierPosition[slot] = NOWHERE;
      if (index === 0 && position === 0) total += FIRST_WORD_POINTS;
      this.points[slot] = total;
    } else if (this.latest[slot] === index) {
      total += orderPoints(this.earlierPosition[slot]!, position, index);
      const best = this.latestPoints[slot]!;
      if (total < best || (total === best && position >= this.latestPosition[slot]!)) return;
      this.points[slot] = this.points[slot]! + total - best;
    } else {
      // Too many words missing already.
      if (this.matched[slot]! + slack < index) return;
      const earlier = this.latest[slot] === index - 1 ? this.latestPosition[slot]! : NOWHERE;
      this.earlierPosition[slot] = earlier;
      total += orderPoints(earlier, position, index);
      this.matched[slot] = this.matched[slot]! + 1;
      this.latest[slot] = index;
      this.points[slot] = this.points[slot]! + total;
    }
    this.latestPoints[slot] = total;
    this.latestPosition[slot] = position;
  }

  private typeCode(type: ObjectType): number {
    let code = this.typeCodes.get(type);
    if (code === undefined) {
      code = this.typeCodes.size;
      this.typeCodes.set(type, code);
    }
    return code;
  }

  private grow(): void {
    const size = Math.max(256, this.capacity * 2);
    const enlarge = <T extends { set(from: T): void }>(create: new (length: number) => T, from: T): T => {
      const larger = new create(size);
      larger.set(from);
      return larger;
    };
    this.typeOf = enlarge(Uint8Array, this.typeOf);
    this.titleLength = enlarge(Uint16Array, this.titleLength);
    this.standingOf = enlarge(Float32Array, this.standingOf);
    this.updatedAt = enlarge(Float64Array, this.updatedAt);
    this.seen = enlarge(Uint32Array, this.seen);
    this.pairOf = enlarge(Uint32Array, this.pairOf);
    this.leftPlace = new Uint8Array(size);
    this.matched = new Uint8Array(size);
    this.latest = new Uint8Array(size);
    this.points = new Int32Array(size);
    this.latestPoints = new Int32Array(size);
    this.latestPosition = new Uint8Array(size);
    this.earlierPosition = new Uint8Array(size);
    this.touched = new Int32Array(size);
    this.capacity = size;
  }
}

function orderPoints(earlier: number, position: number, index: number): number {
  if (index === 0) return position === 0 ? FIRST_WORD_POINTS : 0;
  if (position === NOWHERE || earlier === NOWHERE || position < earlier) return 0;
  return position === earlier + 1 ? NEXT_WORD_POINTS : LATER_WORD_POINTS;
}

function boostOf(doc: SearchDoc, options: SearchOptions): number {
  const boost = options.boost?.(doc) ?? 1;
  return Number.isNaN(boost) ? 1 : Math.max(0, boost);
}

function isSame(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Every word a document is found by, with the best place it occurs in. */
function wordsOf(entry: Fields): Map<string, number> {
  const words = new Map<string, number>();
  const put = (word: string, place: number) => {
    const known = words.get(word);
    if (known === undefined || place < known) words.set(word, place);
  };
  addWords(analyze(entry.title), put, (index) => Math.min(PLACE.lastTitle, PLACE.title + index));
  for (const keyword of entry.keywords) {
    const text = analyze(keyword);
    if (text.squash === "") continue;
    addWords(text, put, () => PLACE.keywordPart);
    if (text.squash.length <= MAX_WORD_LENGTH) put(text.squash, isDigits(text.squash) ? PLACE.number : PLACE.keyword);
    if (isNumbered(text)) put(text.squash.slice(text.starts[1]), PLACE.number);
  }
  if (entry.text !== "") addWords(analyze(entry.text), put, () => PLACE.text);
  return words;
}

function addWords(text: Analyzed, put: (word: string, place: number) => void, place: (index: number) => number): void {
  const { squash, starts, glued } = text;
  const count = starts.length;
  for (let index = 0; index < count; index++) {
    const start = starts[index]!;
    const end = wordEnd(text, index);
    if (startsSolo(squash.slice(start, start + 1))) {
      const paired = glued[index + 1] && startsSolo(squash.slice(end, end + 1));
      put(squash.slice(start, paired ? wordEnd(text, index + 1) : end), place(index));
      continue;
    }
    put(squash.slice(start, Math.min(end, start + MAX_WORD_LENGTH)), place(index));
    // The parts of "sign-in" and "signIn" are also indexed together, as "signin".
    if (!glued[index + 1] || (glued[index] && !startsSolo(squash.slice(starts[index - 1], starts[index])))) continue;
    let last = index;
    while (glued[last + 1] && !startsSolo(squash.slice(starts[last + 1], starts[last + 1]! + 1))) last++;
    const until = wordEnd(text, last);
    if (last > index && until - start <= MAX_WORD_LENGTH) put(squash.slice(start, until), place(index));
  }
}

const SEPARATORS = /[^\p{L}\p{N}\p{M}]*/uy;

/** Whether `word`, cut in two, occurs with only separators at the cut. */
function touches(field: string, word: string, cut: number): boolean {
  if (field.length < word.length) return false;
  const { text } = fold(field);
  const left = word.slice(0, cut);
  const right = word.slice(cut);
  for (let at = text.indexOf(left); at >= 0; at = text.indexOf(left, at + 1)) {
    SEPARATORS.lastIndex = at + cut;
    SEPARATORS.test(text);
    if (text.startsWith(right, SEPARATORS.lastIndex)) return true;
  }
  return false;
}
