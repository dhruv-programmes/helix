import { createId, type IdKind } from "@helix/contracts";

const TAIL = "0123456789abcdefghjkmnpqrstvwxyz";

export interface Random {
  /** 0 to 1, exclusive of 1. */
  next(): number;
  /** Inclusive on both ends. */
  int(min: number, max: number): number;
  between(min: number, max: number): number;
  pick<T>(values: readonly T[]): T;
  /** `count` different values, in random order. */
  sample<T>(values: readonly T[], count: number): T[];
  /** A valid HELIX id that sorts by `at`, like the ones the app makes, but repeatable. */
  id(kind: IdKind, at: Date): string;
  hex(length: number): string;
}

/** mulberry32: small, fast and the same on every machine. */
export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const chars = (alphabet: string, length: number) =>
    Array.from({ length }, () => alphabet[int(0, alphabet.length - 1)]).join("");
  return {
    next,
    int,
    between: (min, max) => min + next() * (max - min),
    pick: <T>(values: readonly T[]) => values[int(0, values.length - 1)] as T,
    sample<T>(values: readonly T[], count: number) {
      const rest = [...values];
      return Array.from(
        { length: Math.min(count, rest.length) },
        () => rest.splice(int(0, rest.length - 1), 1)[0] as T,
      );
    },
    id: (kind, at) => createId(kind, at.getTime()).slice(0, 13) + chars(TAIL, 13),
    hex: (length) => chars("0123456789abcdef", length),
  };
}
