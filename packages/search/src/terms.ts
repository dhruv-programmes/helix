import { allowedEdits, fewestEdits, letterMasks, matchTypo, type Typo } from "./typo.ts";

/**
 * A posting is one number: the document's slot, then 6 bits saying where the term occurs. Smaller is better, so when
 * a term occurs in several places of a document only the lowest value is kept.
 */
export const PLACE_BITS = 6;
export const PLACE = {
  /** The term is a whole keyword, such as "hel42" for HEL-42. */
  keyword: 0,
  /** The number of an identifier: "42" for HEL-42. */
  number: 1,
  /** 2 to 61: the position of the word in the title. */
  title: 2,
  lastTitle: 61,
  keywordPart: 62,
  text: 63,
} as const;

/** First index whose value is not below `value`. */
function lowerBound(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Up to three characters in 30 bits, which engines store without allocating. Characters that collide are told apart later. */
const gram = (a: number, b: number, c: number) => ((a & 1023) << 20) | ((b & 1023) << 10) | (c & 1023);

function append(lists: Map<number, number[]>, key: number, id: number): void {
  const list = lists.get(key);
  if (!list) lists.set(key, [id]);
  // A term can contain the same three characters twice.
  else if (list[list.length - 1] !== id) list.push(id);
}
function withdraw(lists: Map<number, number[]>, key: number, id: number): void {
  const list = lists.get(key);
  const at = list?.indexOf(id) ?? -1;
  if (!list || at < 0) return;
  const last = list.pop()!;
  if (at < list.length) list[at] = last;
  if (list.length === 0) lists.delete(key);
}

/**
 * Every distinct word in the index and the documents it occurs in. Words are found by their beginning or by any three
 * characters. A word that no document uses any more is dropped at once and its id reused, so nothing has to be cleaned up later.
 */
export class TermTable {
  readonly words: string[] = [];
  readonly postings: number[][] = [];
  private readonly ids = new Map<string, number>();
  private readonly free: number[] = [];
  private readonly beginnings = new Map<number, number[]>();
  private readonly trigrams = new Map<number, number[]>();
  /** Two masks per word, see letterMasks. */
  private masks = new Int32Array(2048);

  get size(): number {
    return this.ids.size;
  }

  id(word: string): number | undefined {
    return this.ids.get(word);
  }

  add(word: string, slot: number, place: number): void {
    const posting = (slot << PLACE_BITS) | place;
    const id = this.ids.get(word);
    if (id === undefined) {
      this.create(word, posting);
      return;
    }
    const list = this.postings[id]!;
    if (list[list.length - 1]! < posting) list.push(posting);
    else list.splice(lowerBound(list, posting), 0, posting);
  }

  remove(word: string, slot: number): void {
    const id = this.ids.get(word);
    if (id === undefined) return;
    const list = this.postings[id]!;
    const at = lowerBound(list, slot << PLACE_BITS);
    if (at === list.length || list[at]! >>> PLACE_BITS !== slot) return;
    if (at === list.length - 1) list.pop();
    else list.splice(at, 1);
    if (list.length === 0) this.drop(id);
  }

  /** Ids of the words that start with `prefix`, which includes the word itself. */
  startingWith(prefix: string, visit: (id: number) => void): void {
    const list = this.beginnings.get(
      gram(prefix.charCodeAt(0), prefix.charCodeAt(1), prefix.charCodeAt(2)), // NaN & 1023 is 0
    );
    if (list) for (const id of list) if (this.words[id]!.startsWith(prefix)) visit(id);
  }

  /** Ids of the words that contain `part` somewhere after their first character. */
  containing(part: string, visit: (id: number) => void): void {
    let shortest: number[] | null = null;
    for (let at = 0; at + 2 < part.length; at++) {
      const list = this.trigrams.get(gram(part.charCodeAt(at), part.charCodeAt(at + 1), part.charCodeAt(at + 2)));
      if (!list) return;
      if (!shortest || list.length < shortest.length) shortest = list;
    }
    if (shortest) for (const id of shortest) if (this.words[id]!.indexOf(part) > 0) visit(id);
  }

  similarTo(word: string, visit: (id: number, typo: Typo) => void): void {
    const max = allowedEdits(word);
    if (max === 0) return;
    const [once, twice] = letterMasks(word);
    const shortest = word.length - max;
    const { masks } = this;
    for (let id = 0; id < this.words.length; id++) {
      if (fewestEdits(once, twice, masks[2 * id]!, masks[2 * id + 1]!) > max) continue;
      const other = this.words[id]!;
      if (other.length < shortest || other === word) continue;
      const typo = matchTypo(word, other, max);
      if (typo) visit(id, typo);
    }
  }

  private create(word: string, posting: number): void {
    const id = this.free.pop() ?? this.words.length;
    this.ids.set(word, id);
    this.words[id] = word;
    this.postings[id] = [posting];
    if (2 * id >= this.masks.length) {
      const larger = new Int32Array(this.masks.length * 2);
      larger.set(this.masks);
      this.masks = larger;
    }
    this.masks.set(letterMasks(word), 2 * id);
    this.link(word, id, append);
  }

  private drop(id: number): void {
    const word = this.words[id]!;
    this.link(word, id, withdraw);
    this.ids.delete(word);
    this.words[id] = "";
    this.postings[id] = [];
    this.masks.fill(0, 2 * id, 2 * id + 2);
    this.free.push(id);
  }

  private link(word: string, id: number, change: typeof append): void {
    const [a, b, c] = [word.charCodeAt(0), word.charCodeAt(1), word.charCodeAt(2)];
    change(this.beginnings, gram(a, 0, 0), id);
    if (word.length > 1) change(this.beginnings, gram(a, b, 0), id);
    if (word.length > 2) change(this.beginnings, gram(a, b, c), id);
    for (let at = 0; at + 2 < word.length; at++) {
      change(this.trigrams, gram(word.charCodeAt(at), word.charCodeAt(at + 1), word.charCodeAt(at + 2)), id);
    }
  }
}
