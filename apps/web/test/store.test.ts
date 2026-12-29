import type { Issue } from "@helix/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/data/store.ts";

const issue = (id: string, change: Partial<Issue> = {}) =>
  ({ id, title: id, status: "todo", projectId: "prj_1", ...change }) as Issue;
let store: Store;
beforeEach(() => {
  store = new Store();
  store.load({ issues: [issue("a"), issue("b"), issue("c")] }, 10);
});

describe("optimistic edits", () => {
  it("show at once and stay when the server confirms them", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    expect(store.get("issues", "a")?.status).toBe("closed");
    expect(store.isPending("issues", "a")).toBe(true);
    store.apply(
      [{ collection: "issues", op: "upsert", id: "a", data: issue("a", { status: "closed" }) } as never],
      "m1",
    );
    expect(store.get("issues", "a")?.status).toBe("closed");
    expect(store.pendingCount).toBe(0);
  });

  it("roll back to what the server has, not to what was on screen", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    // Somebody else renames the issue while the edit is in flight.
    store.apply(
      [{ collection: "issues", op: "upsert", id: "a", data: issue("a", { title: "Renamed" }) } as never],
      "other",
    );
    expect(store.get("issues", "a")).toMatchObject({ title: "Renamed", status: "closed" });
    store.settle("m1");
    expect(store.get("issues", "a")).toMatchObject({ title: "Renamed", status: "todo" });
  });

  it("stack in order, and one failing leaves the others", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "in_progress" } }]);
    store.addOptimistic("m2", [{ collection: "issues", id: "a", change: { title: "Second" } }]);
    store.settle("m1");
    expect(store.get("issues", "a")).toMatchObject({ title: "Second", status: "todo" });
  });

  it("create and remove rows", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "new", change: issue("new") }]);
    store.addOptimistic("m2", [{ collection: "issues", id: "b", change: null }]);
    expect(store.all("issues").map((row) => row.id)).toEqual(["a", "c", "new"]);
    store.settle("m1");
    store.settle("m2");
    expect(new Set(store.all("issues").map((row) => row.id))).toEqual(new Set(["a", "b", "c"]));
  });

  it("do not bring back a row that someone else has deleted", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    store.apply([{ collection: "issues", op: "delete", id: "a", data: null } as never], "other");
    expect(store.get("issues", "a")).toBeUndefined();
    store.addOptimistic("m2", [{ collection: "issues", id: "a", change: { title: "Too late" } }]);
    expect(store.all("issues").map((row) => row.id)).toEqual(["b", "c"]);
  });

  it("reach the screen even when the search index fails", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const shown = vi.fn();
    store.onChange(() => {
      throw new Error("No title");
    });
    store.subscribe("issues", shown);
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
    report.mockRestore();
  });

  it("survive a new snapshot while they are in flight", () => {
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    store.load({ issues: [issue("a"), issue("d")] }, 20);
    expect(store.get("issues", "a")?.status).toBe("closed");
    expect(store.get("issues", "b")).toBeUndefined();
    expect(store.seq).toBe(20);
  });
});

describe("what gets redrawn", () => {
  it("only wakes the row that changed", () => {
    const [a, b] = [vi.fn(), vi.fn()];
    store.subscribeRow("issues", "a", a);
    store.subscribeRow("issues", "b", b);
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { status: "closed" } }]);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });
  it("keeps list identity until the collection changes", () => {
    const before = store.all("issues");
    store.apply([{ collection: "projects", op: "delete", id: "prj_9" } as never]);
    expect(store.all("issues")).toBe(before);
    store.settle("unknown");
    expect(store.all("issues")).toBe(before);
  });
  it("indexes by field and follows changes", () => {
    expect(store.by("issues", "projectId", "prj_1")).toHaveLength(3);
    store.addOptimistic("m1", [{ collection: "issues", id: "a", change: { projectId: "prj_2" } }]);
    expect(store.by("issues", "projectId", "prj_1")).toHaveLength(2);
    expect(store.by("issues", "projectId", "prj_2").map((row) => row.id)).toEqual(["a"]);
    expect(store.by("issues", "projectId", null)).toHaveLength(0);
  });
});
