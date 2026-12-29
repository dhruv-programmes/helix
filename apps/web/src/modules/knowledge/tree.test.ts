import type { Document } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { buildShelves, dropPlace, filterShelves, type Place, planMove, rowsOf, type Shelf, stepPlace } from "./tree.ts";

const doc = (id: string, over: Partial<Document> = {}): Document => ({
  id,
  projectId: null,
  parentId: null,
  title: id,
  icon: null,
  excerpt: "",
  sortOrder: 0,
  updatedBy: { type: "user", id: "usr", name: "Someone" },
  archivedAt: null,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  ...over,
});
const projects = [
  { id: "shop", name: "Shop", archivedAt: null },
  { id: "app", name: "App", archivedAt: null },
];
/** a (a1 (a11), a2), b | shop: s (s1) */
const documents = [
  doc("a", { sortOrder: 1 }),
  doc("a1", { parentId: "a", sortOrder: 1 }),
  doc("a11", { parentId: "a1", sortOrder: 1 }),
  doc("a2", { parentId: "a", sortOrder: 2 }),
  doc("b", { sortOrder: 2 }),
  doc("s", { projectId: "shop", sortOrder: 1 }),
  doc("s1", { projectId: "shop", parentId: "s", sortOrder: 1 }),
];
const outline = (shelves: readonly Shelf[]) =>
  rowsOf(shelves, () => true).map((row) =>
    row.kind === "shelf" ? row.key : `${"  ".repeat(row.depth + 1)}${row.key}`,
  );
const shelves = buildShelves(documents, projects);
const rows = rowsOf(shelves, () => true);
const at = (key: string) => rows.findIndex((row) => row.key === key);
/** Writes the edits and shows the outline that results, which is what someone would see. */
const after = (id: string, place: Place | null) => {
  const edits = place ? planMove(shelves, id, place) : [];
  const next = documents.map((each) => ({ ...each, ...edits.find((edit) => edit.id === each.id)?.patch }));
  return outline(buildShelves(next, projects));
};

describe("the outline", () => {
  it("nests documents and groups them by project, the workspace first", () => {
    expect(outline(shelves)).toEqual([
      "workspace",
      "  a",
      "    a1",
      "      a11",
      "    a2",
      "  b",
      "shop",
      "  s",
      "    s1",
    ]);
  });
  it("loses nothing: orphans, unknown projects and loops still show up", () => {
    const strange = [
      doc("orphan", { parentId: "gone" }),
      doc("lost", { projectId: "deleted" }),
      doc("x", { parentId: "y" }),
      doc("y", { parentId: "x" }),
      doc("under-archived", { parentId: "old" }),
      doc("old", { archivedAt: "2026-02-02" }),
    ];
    const keys = rowsOf(buildShelves(strange, projects), () => true).map((row) => row.key);
    expect(keys.sort()).toEqual(["lost", "orphan", "under-archived", "workspace", "x", "y"]);
  });
  it("hides what is folded", () => {
    expect(rowsOf(shelves, (key) => key === "workspace").map((row) => row.key)).toEqual([
      "workspace",
      "a",
      "b",
      "shop",
    ]);
  });
  it("filters by title and keeps the way there", () => {
    expect(outline(filterShelves(shelves, "A11"))).toEqual(["workspace", "  a", "    a1", "      a11"]);
    expect(filterShelves(shelves, "nothing")).toEqual([]);
    expect(filterShelves(shelves, " ")).toHaveLength(2);
  });
});

describe("dropping", () => {
  const drop = (id: string, on: string, zone: "before" | "inside" | "after", depth = 9, held = [id]) =>
    after(id, dropPlace(rows, at(on), zone, depth, new Set(held)));
  it("before, inside and after a document", () => {
    expect(drop("b", "a2", "before")).toContain("    b");
    expect(drop("b", "a", "inside").slice(1, 6)).toEqual(["  a", "    a1", "      a11", "    a2", "    b"]);
    expect(drop("a2", "b", "after").slice(-5)).toEqual(["  b", "  a2", "shop", "  s", "    s1"]);
  });
  it("after an open document means its first child", () => {
    expect(drop("b", "a", "after").slice(1, 3)).toEqual(["  a", "    b"]);
  });
  it("goes further out when the pointer is further left", () => {
    // a11 is the last in a1, but a1 is not the last in a: one level out is as far as it goes.
    expect(drop("b", "a11", "after", 2).slice(1, 5)).toEqual(["  a", "    a1", "      a11", "      b"]);
    expect(drop("b", "a11", "after", 0).slice(1, 5)).toEqual(["  a", "    a1", "      a11", "    b"]);
    expect(drop("s", "a2", "after", 0, ["s", "s1"]).slice(4, 7)).toEqual(["    a2", "  s", "    s1"]);
  });
  it("into another project, with everything in it", () => {
    const place = dropPlace(rows, at("shop"), "inside", 0, new Set(["a", "a1", "a11", "a2"]));
    expect(place).toEqual({ projectId: "shop", parentId: null, index: 0 });
    expect(planMove(shelves, "a", place as Place).map((edit) => edit.id)).toEqual(["a", "a1", "a11", "a2"]);
    expect(after("a", place)).toEqual([
      "workspace",
      "  b",
      "shop",
      "  a",
      "    a1",
      "      a11",
      "    a2",
      "  s",
      "    s1",
    ]);
  });
  it("above a heading ends the list before it", () => {
    expect(dropPlace(rows, at("shop"), "before", 0, new Set(["s"]))).toEqual({
      projectId: null,
      parentId: null,
      index: 2,
    });
  });
  it("never into itself", () => {
    const own = new Set(["a", "a1", "a11", "a2"]);
    expect(dropPlace(rows, at("a1"), "inside", 1, own)).toBeNull();
    expect(planMove(shelves, "a", { projectId: null, parentId: "a11", index: 0 })).toEqual([]);
  });
  it("where it already is writes nothing", () => {
    expect(planMove(shelves, "b", { projectId: null, parentId: null, index: 1 })).toEqual([]);
  });
  it("makes room when two neighbours have the same position", () => {
    const flat = [doc("p"), doc("q"), doc("r")];
    const same = buildShelves(flat, []);
    const edits = planMove(same, "r", { projectId: null, parentId: null, index: 1 });
    const next = flat.map((each) => ({ ...each, ...edits.find((edit) => edit.id === each.id)?.patch }));
    expect(outline(buildShelves(next, []))).toEqual(["workspace", "  p", "  r", "  q"]);
  });
});

describe("moving from the keyboard", () => {
  it.each([
    ["b", "up", ["  b", "  a", "    a1", "      a11", "    a2"]],
    ["a1", "down", ["  a", "    a2", "    a1", "      a11", "  b"]],
    ["b", "in", ["  a", "    a1", "      a11", "    a2", "    b"]],
    ["a1", "out", ["  a", "    a2", "  a1", "    a11", "  b"]],
  ] as const)("%s %s", (id, direction, expected) => {
    expect(after(id, stepPlace(shelves, id, direction)).slice(1, 6)).toEqual(expected);
  });
  it("stops at the edges", () => {
    expect(stepPlace(shelves, "a", "up")).toBeNull();
    expect(stepPlace(shelves, "b", "down")).toBeNull();
    expect(stepPlace(shelves, "a", "in")).toBeNull();
    expect(stepPlace(shelves, "a", "out")).toBeNull();
  });
});
