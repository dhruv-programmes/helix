/** Folding and word splitting. Everything else in this package compares text only after it went through here. */

export interface Folded {
  text: string;
  /**
   * offsets[i] is where the character behind text[i] starts in the original, plus one entry for the end.
   * Null when both strings line up, which is the case for almost all text.
   */
  offsets: number[] | null;
}

// Marks that only decorate a letter. Marks that make a different letter (kana voicing, Thai and Indic vowels) stay.
const DECORATIONS =
  "\\u0300-\\u036f\\u0591-\\u05bd\\u05bf\\u05c1\\u05c2\\u05c4\\u05c5\\u05c7\\u0610-\\u061a\\u064b-\\u065f\\u0670" +
  "\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe00-\\ufe0f\\ufe20-\\ufe2f";
const DECORATION = new RegExp(`[${DECORATIONS}]`, "g");
// Units that belong to the character before them: decorations, kana voicing marks, and Hangul vowels and finals.
const CONTINUATION = new RegExp(`[${DECORATIONS}\\u1160-\\u11ff\\u3099\\u309a\\uff9e\\uff9f]`);
const NON_ASCII = /[\u0080-\uffff]/;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;
const UPPER = /\p{Lu}/u;

const SPECIAL: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
  ς: "σ",
};

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** Scripts written without spaces between words, plus Hangul, where particles are attached to words. */
const isUnspaced = (code: number) =>
  (code >= 0x3040 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x9fff) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  code === 0x3005;

const foldCache = new Map<string, string>();

function foldCharacter(character: string): string {
  const cached = foldCache.get(character);
  if (cached !== undefined) return cached;
  const bare = character.replace(DECORATION, "");
  let folded = character
    .normalize("NFKD")
    .replace(DECORATION, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(DECORATION, "");
  folded = folded.replace(/[ßæœøłđðþıς]/g, (letter) => SPECIAL[letter] ?? letter);
  // Symbols keep their own shape when folding would spell them out: "…" is not three characters, "™" is not "tm".
  const result = LETTER_OR_NUMBER.test(character) || folded.length === bare.length ? folded : bare;
  // Only single characters are cached, so text full of stacked marks cannot grow the cache without limit.
  if (character.length === 1) foldCache.set(character, result);
  return result;
}

export function fold(input: string): Folded {
  if (!NON_ASCII.test(input)) return { text: input.toLowerCase(), offsets: null };
  let text = "";
  let offsets: number[] | null = null;
  let at = 0;
  while (at < input.length) {
    const start = at;
    const code = input.charCodeAt(at++);
    let folded: string;
    if (isHigh(code) && isLow(input.charCodeAt(at))) at++;
    while (at < input.length && input.charCodeAt(at) >= 0x300 && CONTINUATION.test(input.charAt(at))) at++;
    if (at - start === 1 && code < 0x80) {
      folded = code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : input.charAt(start);
    } else if (at - start === 1 && isUnspaced(code)) {
      folded = input.charAt(start);
    } else {
      folded = foldCharacter(input.slice(start, at));
    }
    if (offsets === null && (folded.length !== 1 || at - start !== 1)) {
      offsets = Array.from({ length: start }, (_, index) => index);
    }
    if (offsets !== null) for (let unit = 0; unit < folded.length; unit++) offsets.push(start);
    text += folded;
  }
  offsets?.push(input.length);
  return { text, offsets };
}

/** Case, diacritics and width folded away. Use `fold` when positions in the original are needed. */
export function normalize(text: string): string {
  return fold(text).text;
}

const SPACE = 1;
const SEPARATOR = 2;
const LETTER = 3;
const CAPITAL = 4;
const DIGIT = 5;
/** A character that is a word by itself: CJK, Hangul, emoji. */
const SOLO = 6;
const classes = new Uint8Array(65536);

function classOf(code: number): number {
  const known = classes[code]!;
  if (known !== 0) return known;
  let result = SEPARATOR;
  if (isUnspaced(code) || isHigh(code) || isLow(code)) result = SOLO;
  else {
    const character = String.fromCharCode(code);
    if (character >= "0" && character <= "9") result = DIGIT;
    else if (WORD.test(character)) result = UPPER.test(character) ? CAPITAL : LETTER;
    else if (/\s/.test(character)) result = SPACE;
  }
  classes[code] = result;
  return result;
}

export const startsSolo = (word: string) => classOf(word.charCodeAt(0)) === SOLO;
export const isDigits = (word: string) => /^\d+$/.test(word);
export const hasDigit = (word: string) => /\d/.test(word);

/** Text split into words, in a form where "sign in", "sign-in", "signIn" and "signin" all compare equal. */
export interface Analyzed {
  /** Folded letters and digits only, with every separator removed. */
  squash: string;
  /** Where each word starts in `squash`. */
  starts: number[];
  /** Where each word starts in the folded text. */
  from: number[];
  /** Whether a word is attached to the one before it without white space: "sign-in", "signIn". */
  glued: boolean[];
  offsets: number[] | null;
}

export function analyze(input: string): Analyzed {
  const { text, offsets } = fold(input);
  const starts: number[] = [];
  const from: number[] = [];
  const glued: boolean[] = [];
  let squash = "";
  let wordStart = -1;
  let spaced = true;
  let previous = SPACE;
  // Capitals are gone from the folded text, so case boundaries are read from the original.
  const original = (index: number) =>
    index < text.length ? classOf(input.charCodeAt(offsets ? offsets[index]! : index)) : SEPARATOR;

  const close = (end: number) => {
    if (wordStart < 0) return;
    squash += text.slice(wordStart, end);
    wordStart = -1;
  };
  const open = (at: number) => {
    starts.push(squash.length);
    from.push(at);
    glued.push(!spaced);
    spaced = false;
    wordStart = at;
  };

  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    const kind = classOf(code);
    if (kind <= SEPARATOR) {
      close(at);
      if (kind === SPACE) spaced = true;
      continue;
    }
    if (kind === SOLO) {
      close(at);
      open(at);
      if (isHigh(code) && isLow(text.charCodeAt(at + 1))) at++;
      close(at + 1);
      continue;
    }
    const current = kind === LETTER ? original(at) : kind;
    if (wordStart < 0) open(at);
    else if (current === CAPITAL) {
      // Splits signIn, OAuth2Client and HTMLParser. Leaves H2O, URLs and OAuth whole.
      const beforeLetter = original(at + 1) === LETTER;
      const endsAcronym = at - wordStart > 1 && original(at + 2) === LETTER;
      if (previous === LETTER || (beforeLetter && (previous === DIGIT || endsAcronym))) {
        close(at);
        open(at);
      }
    }
    previous = current;
  }
  close(text.length);
  return { squash, starts, from, glued, offsets };
}

export const wordEnd = (text: Analyzed, index: number) => text.starts[index + 1] ?? text.squash.length;

/** Converts a [start, end) range in `squash` to one in the original string, always covering whole characters. */
export function originalRange(text: Analyzed, start: number, end: number): [number, number] {
  let word = 0;
  while (word + 1 < text.starts.length && text.starts[word + 1]! <= start) word++;
  const first = text.from[word]! + start - text.starts[word]!;
  while (word + 1 < text.starts.length && text.starts[word + 1]! < end) word++;
  const last = text.from[word]! + (end - 1) - text.starts[word]!;
  const { offsets } = text;
  if (!offsets) return [first, last + 1];
  let after = last + 1;
  while (after < offsets.length - 1 && offsets[after] === offsets[last]) after++;
  return [offsets[first]!, offsets[after]!];
}
