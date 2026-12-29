import type { Customer, Feedback } from "@helix/contracts";
import type { Outcome } from "./feedback-state.ts";

export interface Standing {
  /** Reports that still need something from the team: a decision, a fix, or an answer. */
  open: number;
  /** Fixed, and they do not know yet. */
  untold: number;
  /** When they last wrote. */
  heardAt: string | null;
}
export const NOTHING: Standing = { open: 0, untold: 0, heardAt: null };

export function standingOf(
  items: readonly Pick<Feedback, "createdAt">[],
  outcomeOf: (index: number) => Outcome,
): Standing {
  const standing = { ...NOTHING };
  items.forEach((item, index) => {
    const outcome = outcomeOf(index);
    if (outcome === "new" || outcome === "waiting" || outcome === "fixed") standing.open++;
    if (outcome === "fixed") standing.untold++;
    if (standing.heardAt === null || item.createdAt > standing.heardAt) standing.heardAt = item.createdAt;
  });
  return standing;
}

export type CustomerSort = "name" | "plan" | "value" | "open" | "heard";
export const isCustomerSort = (value: string | null): value is CustomerSort =>
  ["name", "plan", "value", "open", "heard"].includes(value ?? "");

export type Ranked = Customer & Standing;
/** Names run forwards, everything else from most to least. What is not known comes last either way. */
export function compareCustomers(sort: CustomerSort, reversed: boolean): (a: Ranked, b: Ranked) => number {
  const byName = (a: Ranked, b: Ranked) => a.name.localeCompare(b.name);
  const sign = reversed ? -1 : 1;
  const known =
    <T>(read: (row: Ranked) => T | null, compare: (a: T, b: T) => number) =>
    (a: Ranked, b: Ranked) => {
      const [x, y] = [read(a), read(b)];
      if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
      return sign * compare(x, y) || byName(a, b);
    };
  switch (sort) {
    case "name":
      return (a, b) => sign * byName(a, b);
    case "plan":
      return known(
        (row) => row.plan,
        (a, b) => a.localeCompare(b),
      );
    case "value":
      return known(
        (row) => row.value,
        (a, b) => b - a,
      );
    case "open":
      return known(
        (row) => row.open,
        (a, b) => b - a,
      );
    case "heard":
      return known(
        (row) => row.heardAt,
        (a, b) => b.localeCompare(a),
      );
  }
}
