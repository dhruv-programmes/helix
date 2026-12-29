import { type Bootstrap, createId, type Issue } from "@helix/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { change, mutate } from "../src/data/mutate.ts";
import { store } from "../src/data/store.ts";
import { useSession } from "../src/data/sync.ts";

const issue = { id: "a", title: "A", status: "todo", projectId: "prj_1" } as Issue;
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Accepts the change. What was missed is asked for as well, some seconds later. */
const accept = async (url: string) => answer(url.includes("/sync/") ? { reset: false, seq: 10, deltas: [] } : issue);
const setStatus = (status: Issue["status"]) =>
  change(
    "issues.update",
    { params: { id: "a" }, body: { status } },
    { optimistic: [{ collection: "issues", id: "a", change: { status } }], failure: "change the status" },
  );
const status = () => store.get("issues", "a")?.status;
const isHeldBack = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const sent = () =>
  request.mock.calls
    .filter(([, init]) => init.method === "PATCH")
    .map(([, init]) => JSON.parse(init.body as string).status);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", request.mockReset());
  store.load({ issues: [issue] }, 10);
  useSession.setState({ connection: "live", workspace: null, elsewhere: null });
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("waits as long as the connection is gone, then sends the changes in the order they were made", async () => {
  request.mockRejectedValue(new TypeError("Failed to fetch"));
  useSession.setState({ connection: "offline" });
  setStatus("in_progress");
  setStatus("in_review");
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(status()).toBe("in_review");
  expect(isHeldBack()).toBe(true);

  request.mockReset().mockImplementation(accept);
  useSession.setState({ connection: "live" });
  await vi.advanceTimersByTimeAsync(100);
  expect(sent()).toEqual(["in_progress", "in_review"]);
  expect(isHeldBack()).toBe(false);
});

it("survives a server that restarts, and repeats the same change instead of making a second one", async () => {
  request
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockImplementation(accept);
  setStatus("in_progress");
  await vi.advanceTimersByTimeAsync(2500);
  expect(sent()).toHaveLength(3);
  const ids = request.mock.calls.slice(0, 3).map(([, init]) => new Headers(init.headers).get("x-mutation-id"));
  expect(new Set(ids).size).toBe(1);
  expect(ids[0]).toBeTruthy();
});

it("takes a refused change back at once", async () => {
  request.mockImplementation(async () => answer({ error: { code: "forbidden", message: "You may only read." } }, 403));
  setStatus("in_progress");
  expect(status()).toBe("in_progress");
  await vi.advanceTimersByTimeAsync(10);
  expect(status()).toBe("todo");
  expect(sent()).toHaveLength(1);
  expect(isHeldBack()).toBe(false);
});

const lost = new TypeError("Failed to fetch");
const refused = (code: string, message: string, fields?: Record<string, string>) => async (url: string) =>
  url.includes("/sync")
    ? answer({ reset: false, seq: 10, deltas: [] })
    : answer({ error: { code, message, fields } }, 409);
/** What became of a change, once everything it waits for has passed. */
async function outcome(started: Promise<unknown>): Promise<string> {
  const settled = started.then(
    () => "stored",
    (error: Error) => error.message,
  );
  await vi.advanceTimersByTimeAsync(10_000);
  return settled;
}

it("never takes a refused merge for a merge whose answer got lost", async () => {
  const onSuccess = vi.fn();
  request
    .mockRejectedValueOnce(lost)
    .mockImplementation(refused("conflict", "GitHub does not allow this merge: a check is still running."));
  const merge = mutate(
    "pullRequests.merge",
    { params: { id: "pul_1" }, body: { method: "squash", deleteBranch: false } as never },
    { failure: null, onSuccess },
  );
  expect(await outcome(merge)).toMatch(/a check is still running/);
  expect(onSuccess).not.toHaveBeenCalled();
});

it("knows a create whose answer got lost by the id it made for it, and by nothing else", async () => {
  const id = createId("label");
  const create = () =>
    mutate("labels.create", { body: { id, name: "Regression", hue: 10 } }, { failure: "create the label" });
  request
    .mockRejectedValueOnce(lost)
    .mockImplementation(refused("conflict", "Already created", { id: "Already exists" }));
  expect(await outcome(create())).toBe("stored");

  request
    .mockReset()
    .mockRejectedValueOnce(lost)
    .mockImplementation(refused("conflict", "There is already a label called Regression", { name: "Already in use" }));
  expect(await outcome(create())).toMatch(/already a label called/);

  // Nothing got lost here, so an id that exists is somebody else's.
  request.mockReset().mockImplementation(refused("conflict", "Already created", { id: "Already exists" }));
  expect(await outcome(create())).toBe("Already created");
});

describe("when another tab switched workspace", () => {
  const alpha = { id: "wsp_a", name: "Alpha" } as Bootstrap["workspace"];
  const workspaces = () => request.mock.calls.map(([, init]) => new Headers(init.headers).get("x-workspace-id"));

  it("names the workspace a change was made in, and waits until this tab is back in it", async () => {
    useSession.setState({ workspace: alpha });
    request.mockImplementation(refused("workspace_changed", "You switched to another workspace in another tab."));
    useSession.setState({ elsewhere: { name: "Beta" } });
    setStatus("in_progress");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(workspaces()).toEqual(["wsp_a"]);
    expect(status()).toBe("in_progress");
    expect(isHeldBack()).toBe(true);

    request.mockReset().mockImplementation(accept);
    useSession.setState({ elsewhere: null });
    await vi.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual(["in_progress"]);
    expect(isHeldBack()).toBe(false);
  });

  it("gives the change up when this tab leaves, and never sends it to the other workspace", async () => {
    useSession.setState({ workspace: alpha, elsewhere: { name: "Beta" } });
    request.mockImplementation(refused("workspace_changed", "You switched to another workspace in another tab."));
    const change = mutate("documents.create", { body: { title: "Secret plan" } }, { failure: null });
    await vi.advanceTimersByTimeAsync(100);
    useSession.setState({ workspace: { ...alpha, id: "wsp_b", name: "Beta" }, elsewhere: null });
    expect(await outcome(change)).toMatch(/another workspace/);
    expect(new Set(workspaces())).toEqual(new Set(["wsp_a"]));
  });
});

it("works on a page opened over plain HTTP, where the browser has no randomUUID", async () => {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  request.mockImplementation(accept);
  setStatus("in_progress");
  await vi.advanceTimersByTimeAsync(10);
  expect(new Headers(request.mock.calls[0]?.[1].headers).get("x-mutation-id")).toMatch(/^[\w-]{16,64}$/);
});
