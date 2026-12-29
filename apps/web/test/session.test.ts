import { DEFAULT_PREFERENCES, type Issue, type Preferences, patchPreferences } from "@helix/contracts";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createWorkspace, signOut, switchWorkspace } from "../src/actions/session.ts";
import { CORE_COMMANDS } from "../src/commands/core.tsx";
import { useCommandBar } from "../src/commands/registry.ts";
import { change } from "../src/data/mutate.ts";
import { getPreferences, setPreferences, toggleFavorite } from "../src/data/preferences.ts";
import { store } from "../src/data/store.ts";
import { returnToWorkspace, startSession, useSession } from "../src/data/sync.ts";

/** One HELIX with two workspaces, a session that is in one of them, and this tab as one of its tabs. */
const NAMES: Record<string, string> = { alpha: "Alpha", beta: "Beta" };
const server = {
  isUp: true,
  signedIn: true,
  workspace: "alpha",
  role: "owner",
  preferences: DEFAULT_PREFERENCES as Preferences,
  refuse: null as string | null,
  /** Requests that named another workspace than the session's, and what was done in which workspace. */
  mixed: 0,
  done: [] as string[],
};
const workspace = (id: string) => ({ id, name: NAMES[id], slug: id });
const issue = (id: string) => ({ id: `issue-${id}`, title: `In ${id}`, status: "todo", projectId: "p" }) as Issue;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const problem = (status: number, code: string, message = "No") => json({ error: { code, message } }, status);

async function answer(url: string, init: RequestInit): Promise<Response> {
  if (!server.isUp) throw new TypeError("Failed to fetch");
  const path = new URL(url, "http://localhost").pathname.replace("/api/v1", "");
  const body = init.body ? JSON.parse(init.body as string) : {};
  if (path === "/auth/status") return json({ needsSetup: false, signedIn: server.signedIn });
  if (!server.signedIn) return problem(401, "unauthorized");
  if (path === "/auth/logout") {
    server.signedIn = false;
    return json({});
  }
  if (path === "/auth/switch") server.workspace = body.workspaceId;
  if (path === "/workspaces") {
    if (server.refuse) return problem(400, "invalid", server.refuse);
    NAMES.gamma = body.name;
    server.workspace = "gamma";
  }
  if (path.startsWith("/auth/") || path === "/workspaces")
    return json({
      user: { id: "user-1" },
      workspace: workspace(server.workspace),
      preferences: server.preferences,
      workspaces: Object.keys(NAMES).map((id) => ({ ...workspace(id), role: server.role })),
    });
  const shown = new Headers(init.headers).get("x-workspace-id");
  if (shown && shown !== server.workspace) {
    server.mixed++;
    return problem(409, "workspace_changed");
  }
  if (path === "/sync/bootstrap")
    return json({
      seq: 1,
      workspace: workspace(server.workspace),
      me: { userId: "user-1", preferences: server.preferences },
      tables: { issues: [issue(server.workspace)] },
      truncated: [],
    });
  if (path.startsWith("/sync/")) return json({ reset: false, seq: 1, deltas: [] });
  if (server.refuse) return problem(400, "invalid", server.refuse);
  if (init.method !== "GET") server.done.push(`${init.method} in ${server.workspace}`);
  if (path === "/preferences") {
    server.preferences = patchPreferences(server.preferences, body);
    return json(server.preferences);
  }
  return json({});
}

class Stream {
  static CLOSED = 2;
  static OPEN = 1;
  readyState = 1;
  onerror = null;
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: () => void) {
    if (type === "hello") queueMicrotask(listener);
  }
  close() {}
}

const otherTab = new BroadcastChannel("helix:session");
const session = () => useSession.getState();
const shownIssues = () => store.all("issues").map((row) => row.id);
const available = (id: string) =>
  CORE_COMMANDS.find((command) => command.id === id)?.when?.({ targets: [], path: "/" }) ?? true;
const rename = () =>
  change("issues.update", { params: { id: "issue-alpha" }, body: { title: "New" } }, { failure: "rename it" });

beforeAll(() => {
  vi.stubGlobal("fetch", answer);
  vi.stubGlobal("EventSource", Stream);
});
beforeEach(async () => {
  Object.assign(server, {
    isUp: true,
    signedIn: true,
    workspace: "alpha",
    role: "owner",
    preferences: DEFAULT_PREFERENCES,
    refuse: null,
    mixed: 0,
    done: [],
  });
  delete NAMES.gamma;
  sessionStorage.clear();
  await startSession();
  await vi.waitFor(() => expect(session().workspaces.length).toBe(2));
});
afterEach(() => {
  vi.useRealTimers();
});

it("asks, instead of mixing two workspaces, when another tab switched", async () => {
  server.workspace = "beta";
  otherTab.postMessage({ userId: "user-1", workspace: { id: "beta", name: "Beta" } });
  await vi.waitFor(() => expect(session().elsewhere).toEqual({ name: "Beta" }));
  // What was on screen stays, and nothing of it reaches the other workspace.
  expect(shownIssues()).toEqual(["issue-alpha"]);
  const waiting = rename();
  await vi.waitFor(() => expect(server.mixed).toBeGreaterThan(0));
  expect(server.done).toEqual([]);
  await returnToWorkspace();
  expect(await waiting).toBe(true);
  expect(server.done).toEqual(["PATCH in alpha"]);
  expect(session().elsewhere).toBeNull();
});

it("notices the switch by itself when the message from the other tab was missed", async () => {
  server.workspace = "beta";
  const waiting = rename();
  await vi.waitFor(() => expect(session().elsewhere).toEqual({ name: "Beta" }));
  await switchWorkspace("beta");
  expect(shownIssues()).toEqual(["issue-beta"]);
  expect(session().workspace?.id).toBe("beta");
  // It was meant for the workspace that was left.
  expect(await waiting).toBe(false);
  expect(server.done).toEqual([]);
});

it("offers to switch only when there is somewhere to go, and to create only to an owner", async () => {
  expect([available("workspace.switch"), available("workspace.create")]).toEqual([true, true]);
  const [only] = session().workspaces;
  useSession.setState({ workspaces: [{ ...(only as NonNullable<typeof only>), role: "member" }] });
  expect([available("workspace.switch"), available("workspace.create")]).toEqual([false, false]);
});

it("opens a new workspace, and gives the name back when that is refused", async () => {
  server.refuse = "Too long";
  await createWorkspace("Gamma");
  expect(session().workspace?.id).toBe("alpha");
  server.refuse = null;
  await createWorkspace("Gamma");
  expect(session().workspace).toMatchObject({ id: "gamma", name: "Gamma" });
  expect(shownIssues()).toEqual(["issue-gamma"]);
  expect(useCommandBar.getState().open).toBe(false);
});

it("does not look signed out while the session is still valid", async () => {
  server.isUp = false;
  await signOut();
  expect(session().phase).toBe("ready");
  expect(shownIssues()).toEqual(["issue-alpha"]);
  server.isUp = true;
  sessionStorage.setItem("helix.draft.issue.1", "Half a comment");
  await signOut();
  expect(session().phase).toBe("signed_out");
  expect(sessionStorage.getItem("helix.draft.issue.1")).toBeNull();
});

it("signs out a tab that still shows another workspace, but leaves the sign-in page alone", async () => {
  server.workspace = "beta";
  otherTab.postMessage({ userId: "user-1", workspace: { id: "beta", name: "Beta" } });
  await vi.waitFor(() => expect(session().elsewhere).toEqual({ name: "Beta" }));
  otherTab.postMessage({ signedOut: true, chosen: true });
  await vi.waitFor(() => expect(session().phase).toBe("signed_out"));
  expect(shownIssues()).toEqual([]);
});

it("keeps unfinished text when a session runs out, for the same person only", async () => {
  sessionStorage.setItem("helix.draft.issue.1", "Half a comment");
  server.signedIn = false;
  await rename();
  await vi.waitFor(() => expect(session().phase).toBe("signed_out"));
  expect(sessionStorage.getItem("helix.draft.issue.1")).toBe("Half a comment");
  sessionStorage.setItem("helix.drafts-of", "somebody-else");
  server.signedIn = true;
  await startSession();
  await vi.waitFor(() => expect(session().phase).toBe("ready"));
  expect(sessionStorage.getItem("helix.draft.issue.1")).toBeNull();
});

it("keeps the favorite another tab added, and tells the other tabs", async () => {
  const beside = new BroadcastChannel("helix:alpha:user-1");
  const told: Preferences[] = [];
  beside.onmessage = ({ data }) => data.type === "preferences" && told.push(data.preferences);
  server.preferences = { ...DEFAULT_PREFERENCES, favorites: [{ type: "issue", id: "theirs" }] };
  toggleFavorite({ type: "issue", id: "mine" });
  const both = [
    { type: "issue", id: "theirs" },
    { type: "issue", id: "mine" },
  ];
  await vi.waitFor(() => expect(server.preferences.favorites).toEqual(both));
  await vi.waitFor(() => expect(getPreferences().favorites).toEqual(both));
  await vi.waitFor(() => expect(told.at(-1)?.favorites).toEqual(both));

  beside.postMessage({ type: "preferences", preferences: { ...DEFAULT_PREFERENCES, theme: "dark" } });
  await vi.waitFor(() => expect(getPreferences().theme).toBe("dark"));
  beside.close();
});

it("takes back only the preference that was refused", async () => {
  server.refuse = "No";
  setPreferences({ density: "compact" });
  expect(getPreferences().density).toBe("compact");
  await vi.waitFor(() => expect(getPreferences().density).toBe(DEFAULT_PREFERENCES.density));
});
