import type { Notification } from "@helix/contracts";
import { expect, it, describe as suite } from "vitest";
import { byDay, describe, groupByObject, isMine, isSnoozed, isWaiting, nextAfter, snoozeChoices } from "./groups.ts";

const NOW = new Date(2026, 5, 17, 12, 0).getTime(); // A Wednesday.
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
let next = 0;
const notification = (over: Partial<Notification> = {}): Notification =>
  ({
    id: `ntf_${next++}`,
    kind: "comment",
    title: "SHOP-1 Checkout times out",
    body: "Same here",
    subjectType: "issue",
    subjectId: "iss_1",
    actor: { type: "user", id: "usr_2", name: "Tomas" },
    readAt: null,
    archivedAt: null,
    snoozedUntil: null,
    createdAt: ago(1),
    ...over,
  }) as Notification;

suite("groupByObject", () => {
  it("puts everything about one object into one entry, newest first", () => {
    const groups = groupByObject(
      [
        notification({ createdAt: ago(5) }),
        notification({ subjectId: "iss_2", createdAt: ago(3), readAt: ago(1) }),
        notification({ createdAt: ago(1), readAt: ago(0.5) }),
      ],
      NOW,
    );
    expect(groups.map((group) => [group.id, group.items.length, group.unread])).toEqual([
      ["issue:iss_1", 2, 1],
      ["issue:iss_2", 1, 0],
    ]);
    expect(groups[0]?.items[0]?.createdAt).toBe(ago(1));
  });
  it("moves an entry up when the time it was put off to has come", () => {
    const groups = groupByObject(
      [
        notification({ subjectId: "iss_2", createdAt: ago(2) }),
        notification({ createdAt: ago(48), snoozedUntil: ago(1) }),
      ],
      NOW,
    );
    expect(groups[0]).toMatchObject({ id: "issue:iss_1", at: ago(1), reminded: true });
    expect(groups[1]?.reminded).toBe(false);
  });
});

suite("waiting and put off", () => {
  it("hides an entry until its time, and never shows an archived one", () => {
    const later = notification({ snoozedUntil: ago(-2) });
    expect([isSnoozed(later, NOW), isWaiting(later, NOW)]).toEqual([true, false]);
    expect(isWaiting(later, NOW + 3 * HOUR)).toBe(true);
    const archived = notification({ archivedAt: ago(1), snoozedUntil: ago(-2) });
    expect([isSnoozed(archived, NOW), isWaiting(archived, NOW)]).toEqual([false, false]);
  });
});

it("byDay follows the calendar, not 24 hour steps", () => {
  const groups = groupByObject(
    [1, 13, 40, 24 * 20].map((hours, i) => notification({ subjectId: `iss_${i}`, createdAt: ago(hours) })),
    NOW,
  );
  expect(byDay(groups, NOW).map((day) => [day.label, day.groups.length])).toEqual([
    ["Today", 1],
    ["Yesterday", 1],
    ["This week", 1],
    ["Earlier", 1],
  ]);
});

suite("nextAfter", () => {
  const order = ["a", "b", "c", "d"];
  it("goes to the one below, then to the one above", () => {
    expect(nextAfter(order, new Set(["b"]), "b")).toBe("c");
    expect(nextAfter(order, new Set(["b", "c"]), "b")).toBe("d");
    expect(nextAfter(order, new Set(["d"]), "d")).toBe("c");
    expect(nextAfter(order, new Set(order), "b")).toBeNull();
  });
  it("stays when something else was handled", () => {
    expect(nextAfter(order, new Set(["a"]), "c")).toBe("c");
    expect(nextAfter(order, new Set(["a"]), null)).toBeNull();
  });
});

it("isMine is about work a person owns, started or was asked for", () => {
  const lookup = {
    issue: (id: string | null) =>
      id === "iss_1"
        ? { assigneeId: "usr_1", reporter: { id: "usr_9" } }
        : { assigneeId: null, reporter: { id: null } },
    execution: (id: string) => ({ issueId: "iss_2", createdBy: { id: id === "exe_1" ? "usr_1" : "usr_2" } }),
    pullRequest: () => undefined,
  };
  const mine = (over: Partial<Notification>) => isMine(notification(over), "usr_1", lookup);
  expect(mine({})).toBe(true);
  expect(mine({ subjectId: "iss_2" })).toBe(false);
  expect(mine({ subjectId: "iss_2", kind: "mention" })).toBe(true);
  expect(mine({ subjectType: "execution", subjectId: "exe_1" })).toBe(true);
  expect(mine({ subjectType: "execution", subjectId: "exe_2" })).toBe(false);
  expect(mine({ subjectType: "integration", kind: "system" })).toBe(false);
});

it("describe says what happened without repeating the identifier", () => {
  const say = (over: Partial<Notification>) => describe(notification(over));
  expect(say({})).toEqual({ text: "Tomas commented", quote: "Same here" });
  expect(say({ kind: "execution_ready", title: "SHOP-1 is ready for review" }).text).toBe("Ready for review");
  expect(say({ kind: "status", title: "SHOP-1 moved to In review", body: "Checkout times out" })).toEqual({
    text: "Tomas moved to In review",
    quote: "",
  });
  expect(say({ kind: "system", title: "A run did not finish", body: "Look at the log" })).toEqual({
    text: "A run did not finish",
    quote: "Look at the log",
  });
});

it("snoozeChoices offers only times that are ahead and differ", () => {
  const ids = (date: Date) => snoozeChoices(date).map((choice) => choice.id);
  expect(ids(new Date(2026, 5, 17, 9))).toEqual(["hours", "evening", "tomorrow", "week"]);
  expect(ids(new Date(2026, 5, 17, 20))).toEqual(["hours", "tomorrow", "week"]);
  // On a Sunday "tomorrow" is already Monday.
  expect(ids(new Date(2026, 5, 21, 20))).toEqual(["hours", "tomorrow"]);
  for (const { until } of snoozeChoices(new Date(2026, 5, 22, 8))) expect(until.getTime()).toBeGreaterThan(0);
  expect(
    snoozeChoices(new Date(2026, 5, 22, 8))
      .at(-1)
      ?.until.getDate(),
  ).toBe(29);
});
