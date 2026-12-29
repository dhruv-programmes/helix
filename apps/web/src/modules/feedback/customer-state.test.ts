import { describe, expect, it } from "vitest";
import { numberIn, problemWith } from "./customer-fields.tsx";
import { type CustomerSort, compareCustomers, type Ranked, standingOf } from "./customer-state.ts";
import type { Outcome } from "./feedback-state.ts";

describe("standingOf", () => {
  it("counts what the team still owes, and when they last wrote", () => {
    const outcomes: Outcome[] = ["new", "waiting", "fixed", "told", "declined", "dismissed"];
    const items = outcomes.map((_, i) => ({ createdAt: `2026-05-0${((i * 2) % 6) + 1}T00:00:00.000Z` }));
    expect(standingOf(items, (i) => outcomes[i] as Outcome)).toEqual({
      open: 3,
      untold: 1,
      heardAt: "2026-05-05T00:00:00.000Z",
    });
  });
  it("knows nothing about someone who never wrote", () =>
    expect(standingOf([], () => "new")).toEqual({ open: 0, untold: 0, heardAt: null }));
});

describe("compareCustomers", () => {
  const row = (name: string, more: Partial<Ranked>) =>
    ({ name, plan: null, value: null, open: 0, untold: 0, heardAt: null, ...more }) as Ranked;
  const rows = [row("Cy", { value: 5 }), row("Al", {}), row("Bo", { value: 90 }), row("Di", { value: 0 })];
  const order = (sort: CustomerSort, reversed = false) =>
    [...rows].sort(compareCustomers(sort, reversed)).map((each) => each.name);
  it("puts the most valuable first", () => expect(order("value")).toEqual(["Bo", "Cy", "Di", "Al"]));
  it("keeps unknown values last when reversed", () => expect(order("value", true)).toEqual(["Di", "Cy", "Bo", "Al"]));
  it("sorts names forwards", () => expect(order("name")).toEqual(["Al", "Bo", "Cy", "Di"]));
});

describe("what people type", () => {
  it("reads amounts however they are written", () => {
    expect(["12000", "12,000", "$12 000", "0"].map(numberIn)).toEqual([12000, 12000, 12000, 0]);
    expect(["", "a lot", "-5", "1e5", "12.000.000"].map(numberIn)).toEqual([null, null, null, null, null]);
  });
  it("notices what cannot be an address", () => {
    expect(problemWith.email("ann@example.com")).toBeNull();
    expect(problemWith.email("ann@example")).not.toBeNull();
  });
});
