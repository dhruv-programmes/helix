import { DEFAULT_PREFERENCES, type Issue } from "@helix/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The browser's database, as far as the copy uses it. It outlives a reload, which is what this is about. */
const { disk } = vi.hoisted(() => ({ disk: new Map<string, unknown>() }));
vi.mock("idb", () => {
  const table = (name: string) => ({
    get: async (key: string) => disk.get(`${name}/${key}`),
    put: async (value: unknown, key: string) => void disk.set(`${name}/${key}`, structuredClone(value)),
  });
  const db = {
    transaction: () => ({ objectStore: table, done: Promise.resolve() }),
    clear: async () => disk.clear(),
  };
  return { openDB: async () => db };
});
class Stream {
  addEventListener() {}
  close() {}
}

let isUp = true;
const session = {
  workspace: { id: "wsp_1", name: "Shop" },
  me: { userId: "usr_1", preferences: DEFAULT_PREFERENCES },
};
const answers: Record<string, unknown> = {
  "/auth/status": { needsSetup: false, signedIn: true },
  "/auth/session": { user: { id: "usr_1" }, workspace: session.workspace, preferences: null, workspaces: [] },
  "/sync/bootstrap": { ...session, seq: 5, tables: { issues: [{ id: "a" } as Issue] }, truncated: ["issues"] },
  "/sync/changes": { reset: false, seq: 5, deltas: [] },
};
/** As after a reload: new modules, the same disk. */
async function load() {
  vi.resetModules();
  const { startSession, useSession } = await import("../src/data/sync.ts");
  const { store } = await import("../src/data/store.ts");
  await startSession();
  return { ...useSession.getState(), issues: store.all("issues").map((issue) => issue.id) };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("fetch", async (url: string) => {
    if (!isUp) throw new TypeError("Failed to fetch");
    const path = new URL(url, "http://localhost").pathname.replace("/api/v1", "");
    const body = answers[path] ?? answers["/sync/changes"];
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

it("says after a reload as well that the lists are not complete", async () => {
  expect(await load()).toMatchObject({ issues: ["a"], truncated: ["issues"] });
  await vi.waitFor(() => expect([...disk.keys()].some((key) => key.startsWith("headers/"))).toBe(true), 8000);

  expect(await load()).toMatchObject({ phase: "ready", issues: ["a"], truncated: ["issues"] });
  // Without a connection there is nothing but the copy.
  isUp = false;
  expect(await load()).toMatchObject({ phase: "ready", issues: ["a"], truncated: ["issues"] });
}, 15_000);
