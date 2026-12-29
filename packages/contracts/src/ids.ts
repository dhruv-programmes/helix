import { z } from "zod";

/**
 * Prefixed, time-sortable ids. Clients may mint them, so an optimistic create keeps its id
 * after the server accepts it and nothing on screen has to be re-keyed.
 */
export const ID_PREFIX = {
  user: "usr",
  workspace: "wsp",
  session: "ses",
  invite: "inv",
  token: "tok",
  project: "prj",
  repository: "rep",
  application: "app",
  label: "lbl",
  issue: "iss",
  comment: "cmt",
  link: "lnk",
  activity: "act",
  customer: "cus",
  feedback: "fbk",
  attachment: "att",
  recording: "rec",
  chunk: "chk",
  diagnostic: "dgn",
  errorGroup: "err",
  agent: "agt",
  runner: "run",
  execution: "exe",
  verification: "ver",
  pullRequest: "pul",
  document: "doc",
  view: "viw",
  notification: "ntf",
  integration: "int",
  webhook: "whk",
  delivery: "dlv",
  automation: "aut",
  automationRun: "atr",
  job: "job",
  audit: "aud",
} as const;

export type IdKind = keyof typeof ID_PREFIX;

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

function encodeTime(ms: number): string {
  let out = "";
  let rest = ms;
  for (let i = 0; i < 9; i++) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

const digits = new Uint8Array(13);
let drawnAt = -1;

/** False when there is no next number. */
function countUp(): boolean {
  for (let i = digits.length - 1; i >= 0; i--) {
    const digit = digits[i] as number;
    if (digit < 31) {
      digits[i] = digit + 1;
      return true;
    }
    digits[i] = 0;
  }
  return false;
}

export function createId(kind: IdKind, now: number = Date.now()): string {
  // Within a millisecond it counts on from the last random number, so ids made one after another sort that way.
  if (now !== drawnAt || !countUp()) {
    globalThis.crypto.getRandomValues(digits);
    for (let i = 0; i < digits.length; i++) digits[i] = (digits[i] as number) & 31;
    drawnAt = now;
  }
  let tail = "";
  for (const digit of digits) tail += ALPHABET[digit];
  return `${ID_PREFIX[kind]}_${encodeTime(now)}${tail}`;
}

export const ID_PATTERN = /^[a-z]{3}_[0-9a-hjkmnp-tv-z]{22}$/;

export const idSchema = (kind: IdKind) =>
  z.string().regex(new RegExp(`^${ID_PREFIX[kind]}_[0-9a-hjkmnp-tv-z]{22}$`), `Expected a ${kind} id`);

export const anyIdSchema = z.string().regex(ID_PATTERN, "Expected a HELIX id");
