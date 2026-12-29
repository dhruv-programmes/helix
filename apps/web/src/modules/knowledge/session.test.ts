import type { Actor } from "@helix/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DocumentSession,
  type Draft,
  type Port,
  SAVE_AFTER,
  type Saved,
  type SendResult,
  type Text,
} from "./session.ts";

const me: Actor = { type: "user", id: "usr_me", name: "Me" };
const priya: Actor = { type: "user", id: "usr_priya", name: "Priya" };
const start: Saved = { title: "Refunds", body: "One.\n\nTwo.\n\nThree.", version: 3, by: me, at: "2026-01-01" };

/** A server that behaves like the real one: it refuses a version that is not its own. */
function fake(server: Saved = start) {
  const world = {
    server,
    draft: null as Draft | null,
    sent: 0,
    mode: "ok" as "ok" | "offline" | "refused" | "answer lost",
    /** Runs while a request is on its way. */
    meanwhile: null as (() => void) | null,
    somebodySaves: (text: Partial<Text>, by = priya) => {
      world.server = { ...world.server, ...text, version: world.server.version + 1, by };
    },
  };
  const port: Port = {
    send: async (patch): Promise<SendResult> => {
      world.sent++;
      await Promise.resolve();
      const { meanwhile, mode } = world;
      world.meanwhile = null;
      meanwhile?.();
      if (mode === "offline") return { ok: false, reason: "offline" };
      if (mode === "refused") return { ok: false, reason: "refused", problem: "You cannot edit this" };
      if (patch.version !== world.server.version) return { ok: false, reason: "stale" };
      const { version, ...text } = patch;
      world.somebodySaves(text, me);
      if (mode === "answer lost") return { ok: false, reason: "offline" };
      return { ok: true, saved: world.server };
    },
    latest: async () => world.server,
    keep: (draft) => {
      world.draft = draft;
      return true;
    },
  };
  return { world, session: new DocumentSession(server, port), port };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const settle = () => vi.advanceTimersByTimeAsync(SAVE_AFTER + 50);

describe("a document while it is open", () => {
  it("saves after a pause, once", async () => {
    const { world, session } = fake();
    session.edit({ body: "One" });
    session.edit({ body: "One, two" });
    expect(session.getState().phase).toBe("waiting");
    await settle();
    expect(world.sent).toBe(1);
    expect(world.server.body).toBe("One, two");
    expect(session.getState()).toMatchObject({ phase: "saved", saved: { version: 4 } });
    expect(world.draft).toBeNull();
  });
  it("saves someone who never pauses", async () => {
    const { world, session } = fake();
    for (let i = 0; i < 30; i++) {
      session.edit({ body: `Text ${i}` });
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(world.sent).toBeGreaterThan(0);
  });
  it("sends what was typed while it was saving", async () => {
    const { world, session } = fake();
    session.edit({ body: "First" });
    world.meanwhile = () => session.edit({ body: "First and second" });
    await settle();
    expect(session.getState().body).toBe("First and second");
    await settle();
    expect(world.server.body).toBe("First and second");
    expect(session.isSaved).toBe(true);
  });
  it("sends nothing when a change was taken back", async () => {
    const { world, session } = fake();
    session.edit({ body: "Other" });
    session.edit({ body: start.body });
    expect(session.isSaved).toBe(true);
    await settle();
    expect(world.sent).toBe(0);
    expect(world.draft).toBeNull();
  });
  it("keeps the text here while the server is away, and sends it later", async () => {
    const { world, session } = fake();
    world.mode = "offline";
    session.edit({ body: "Written on a train" });
    await settle();
    expect(session.getState().phase).toBe("offline");
    expect(world.draft?.body).toBe("Written on a train");
    session.edit({ body: "Written on a slow train" });
    expect(session.getState().phase).toBe("offline");
    world.mode = "ok";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(world.server.body).toBe("Written on a slow train");
    expect(session.isSaved).toBe(true);
  });
  it("says why the server refused, keeps the text, and tries again after a change", async () => {
    const { world, session } = fake();
    world.mode = "refused";
    session.edit({ body: "Not allowed" });
    await settle();
    expect(session.getState()).toMatchObject({
      phase: "refused",
      problem: "You cannot edit this",
      body: "Not allowed",
    });
    expect(world.draft?.body).toBe("Not allowed");
    world.mode = "ok";
    session.retry();
    await settle();
    expect(session.isSaved).toBe(true);
  });
});

describe("two people in one document", () => {
  it("shows what someone else saved when nothing was changed here", () => {
    const { world, session } = fake();
    world.somebodySaves({ body: "New" });
    session.receive(world.server);
    expect(session.getState()).toMatchObject({ body: "New", phase: "saved" });
  });
  it("ignores versions it already has", () => {
    const { session } = fake();
    session.receive({ ...start, body: "Older", version: 2 });
    expect(session.getState().body).toBe(start.body);
  });
  it("combines changes in different places and says so", async () => {
    const { world, session } = fake();
    session.edit({ body: start.body.replace("One.", "One, changed here.") });
    world.somebodySaves({ body: start.body.replace("Three.", "Three, changed there."), title: "Refund rules" });
    await settle();
    await settle();
    expect(world.server.body).toBe("One, changed here.\n\nTwo.\n\nThree, changed there.");
    expect(world.server.title).toBe("Refund rules");
    expect(session.getState()).toMatchObject({ phase: "saved", notice: { kind: "merged", by: priya } });
  });
  it("stops and asks when both changed the same words, without losing either", async () => {
    const { world, session } = fake();
    session.edit({ body: start.body.replace("Two.", "Mine.") });
    world.somebodySaves({ body: start.body.replace("Two.", "Theirs.") });
    await settle();
    expect(session.getState()).toMatchObject({ phase: "conflict", body: "One.\n\nMine.\n\nThree." });
    expect(session.conflict()?.overlaps).toEqual([{ mine: "Mine.", theirs: "Theirs." }]);
    expect(world.draft?.body).toContain("Mine.");
    // Typing goes on, but nothing overwrites the other version.
    session.edit({ body: "One.\n\nMine, still.\n\nThree." });
    await settle();
    expect(world.server.body).toContain("Theirs.");
    session.resolve(["both"]);
    await settle();
    expect(world.server.body).toBe("One.\n\nMine, still.\n\nTheirs.\n\nThree.");
    expect(session.isSaved).toBe(true);
  });
  it("combines a version that arrives while it is saving", async () => {
    const { world, session } = fake();
    session.edit({ body: start.body.replace("One.", "Here.") });
    world.meanwhile = () => {
      world.somebodySaves({ body: start.body.replace("Three.", "There.") });
      session.receive(world.server);
    };
    await settle();
    await settle();
    expect(world.server.body).toBe("Here.\n\nTwo.\n\nThere.");
    expect(session.isSaved).toBe(true);
  });
  it("does not take its own text for someone else's when the answer got lost", async () => {
    const { world, session } = fake();
    world.mode = "answer lost";
    session.edit({ body: "Mine" });
    world.meanwhile = () => session.edit({ body: "Mine, longer" });
    await settle();
    world.mode = "ok";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.getState()).toMatchObject({ phase: "saved", body: "Mine, longer", notice: null });
    expect(world.server.body).toBe("Mine, longer");
  });
});

describe("text that an earlier visit could not save", () => {
  const draft: Draft = { title: "Refunds", body: "One.\n\nTwo.\n\nThree, and more.", base: start, sent: [] };
  it("comes back and is saved", async () => {
    const { world, session } = fake();
    session.restore(draft);
    expect(session.getState()).toMatchObject({ body: draft.body, notice: { kind: "restored" } });
    await settle();
    expect(world.server.body).toBe(draft.body);
  });
  it("is combined with what happened since", async () => {
    const { world, session } = fake({ ...start, body: "One, new.\n\nTwo.\n\nThree.", version: 5, by: priya });
    session.restore(draft);
    await settle();
    expect(world.server.body).toBe("One, new.\n\nTwo.\n\nThree, and more.");
    expect(session.isSaved).toBe(true);
  });
  it("is not brought back when the server had it already", async () => {
    const { world, session } = fake({ ...start, body: draft.body, version: 4 });
    session.restore(draft);
    expect(session.isSaved).toBe(true);
    await settle();
    expect(world.sent).toBe(0);
  });
  it("continues from what was on its way when the page closed", async () => {
    const sent = { title: "Refunds", body: "One.\n\nTwo.\n\nThree, and" };
    const { world, session } = fake({ ...start, ...sent, version: 4 });
    session.restore({ ...draft, sent: [sent] });
    await settle();
    expect(world.server.body).toBe(draft.body);
    expect(session.getState().theirs).toBeNull();
  });
  it("keeps the text of two closed windows", async () => {
    const { world, session } = fake();
    session.restore(draft);
    session.restore({ ...draft, body: "One, also.\n\nTwo.\n\nThree." });
    await settle();
    expect(world.server.body).toBe("One, also.\n\nTwo.\n\nThree, and more.");
  });
});
