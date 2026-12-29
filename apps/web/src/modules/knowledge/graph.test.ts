import type { SyncCollection } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { connectionsOf, exploreAll, exploreFrom, GRAPH_TYPES, type GraphSource } from "./graph-model.ts";
import { arrange, NODE_HEIGHT, NODE_WIDTH, nearestTowards, openingView, type Positions, viewOfAll } from "./layout.ts";

const rows: Partial<Record<SyncCollection, Record<string, unknown>[]>> = {
  projects: [{ id: "p" }],
  issues: [
    { id: "i1", projectId: "p" },
    { id: "i2", projectId: "p", parentId: "i1" },
    { id: "i3", projectId: "p" },
  ],
  documents: [
    { id: "d1", projectId: "p" },
    { id: "old", archivedAt: "2026-01-01" },
  ],
  executions: [
    { id: "x1", issueId: "i1", pullRequestId: "r1", agentId: "a1" },
    { id: "x2", issueId: "gone", agentId: "a1" },
  ],
  agents: [{ id: "a1" }, { id: "idle" }],
  pullRequests: [{ id: "r1", issueId: "i1" }],
  feedback: [{ id: "f1", issueId: "i2", customerId: "c1" }],
  customers: [{ id: "c1" }],
  links: [
    { id: "l1", sourceType: "document", sourceId: "d1", targetType: "issue", targetId: "i1", kind: "mentions" },
    { id: "l2", sourceType: "issue", sourceId: "i1", targetType: "issue", targetId: "i3", kind: "blocks" },
    { id: "l3", sourceType: "issue", sourceId: "i1", targetType: "issue", targetId: "i3", kind: "relates" },
    { id: "l4", sourceType: "document", sourceId: "old", targetType: "issue", targetId: "i1", kind: "relates" },
    { id: "l5", sourceType: "issue", sourceId: "i3", targetType: "issue", targetId: "deleted", kind: "relates" },
  ],
};
const source = {
  get: (collection: SyncCollection, id: string) => rows[collection]?.find((row) => row.id === id),
  all: (collection: SyncCollection) => rows[collection] ?? [],
  by: (collection: SyncCollection, field: string, value: unknown) =>
    (rows[collection] ?? []).filter((row) => row[field] === value),
} as unknown as GraphSource;
const all = new Set(GRAPH_TYPES);
const ids = (graph: { nodes: { id: string }[] }) => graph.nodes.map((node) => node.id).sort();

describe("exploring", () => {
  const from = { type: "issue", id: "i1" } as const;
  it("goes as many steps as asked", () => {
    expect(ids(exploreFrom(source, from, { depth: 1, types: all }))).toEqual(["d1", "i1", "i2", "i3", "r1", "x1"]);
    expect(ids(exploreFrom(source, from, { depth: 2, types: all }))).toContain("a1");
    expect(ids(exploreFrom(source, from, { depth: 2, types: all }))).toContain("f1");
    expect(ids(exploreFrom(source, from, { depth: 2, types: all }))).not.toContain("c1");
    expect(ids(exploreFrom(source, from, { depth: 3, types: all }))).toContain("c1");
  });
  it("counts linked objects that are not in memory", () => {
    expect(exploreFrom(source, { type: "issue", id: "i3" }, { depth: 1, types: all }).absent).toBe(1);
  });
  it("connects the outermost objects with each other", () => {
    const { edges } = exploreFrom(source, from, { depth: 1, types: all });
    expect(edges.map((edge) => edge.key)).toContain("execution:x1>pull_request:r1:Opened");
  });
  it("draws one line for two relations, named after the stronger one", () => {
    const between = exploreFrom(source, from, { depth: 1, types: all }).edges.filter(
      (edge) => edge.target === "issue:i3",
    );
    expect(between.map((edge) => edge.verb)).toEqual(["Blocks"]);
  });
  it("leaves out types, what is behind them, archived documents and deleted objects", () => {
    const types = new Set(GRAPH_TYPES.filter((type) => type !== "feedback"));
    const graph = exploreFrom(source, from, { depth: 3, types });
    expect(ids(graph)).toEqual(["a1", "d1", "i1", "i2", "i3", "r1", "x1"]);
  });
  it("lists what an agent ran only when starting there", () => {
    expect(ids(exploreFrom(source, { type: "agent", id: "a1" }, { depth: 1, types: all }))).toEqual(["a1", "x1", "x2"]);
    expect(ids(exploreFrom(source, from, { depth: 3, types: all }))).not.toContain("x2");
  });
  it("lists what is in a project only when starting there", () => {
    expect(ids(exploreFrom(source, { type: "project", id: "p" }, { depth: 1, types: all }))).toEqual([
      "d1",
      "i1",
      "i2",
      "i3",
      "p",
    ]);
  });
  it("keeps the nearest when there are too many, and says how many there are", () => {
    const graph = exploreFrom(source, from, { depth: 3, types: all, limit: 3 });
    expect(graph.nodes[0]?.id).toBe("i1");
    expect(graph.nodes).toHaveLength(3);
    expect(graph.total).toBe(9);
    const shown = new Set(graph.nodes.map((node) => node.key));
    expect(graph.edges.every((edge) => shown.has(edge.source) && shown.has(edge.target))).toBe(true);
  });
  it("shows everything that is linked when there is no start", () => {
    const graph = exploreAll(source, { types: all });
    expect(ids(graph)).toEqual(["a1", "c1", "d1", "f1", "i1", "i2", "i3", "r1", "x1", "x2"]);
    // One line between two objects, as when there is a start.
    expect(graph.edges.map((edge) => edge.key)).toContain("issue:i1>issue:i3:Blocks");
    expect(graph.edges.map((edge) => edge.key)).not.toContain("issue:i1>issue:i3:Related to");
    // The deleted issue of l5 and the one x2 ran for. An archived document is not missing.
    expect(graph.absent).toBe(2);
  });
  it.each([
    [
      ["customer", "feedback"],
      ["c1", "f1"],
    ],
    [
      ["pull_request", "issue"],
      ["i1", "i2", "i3", "r1"],
    ],
    [
      ["agent", "execution"],
      ["a1", "x1", "x2"],
    ],
    [
      ["project", "document"],
      ["d1", "p"],
    ],
    [["customer", "pull_request"], []],
  ] as const)("shows what links %j", (types, expected) => {
    expect(ids(exploreAll(source, { types: new Set(types) }))).toEqual(expected);
  });
  it("shows nothing without a line, and gives every type a turn when not all fit", () => {
    const { source: large, objects } = workspace(10_000);
    const graph = exploreAll(large, { types: all });
    expect(graph.total).toBeGreaterThan(objects / 2);
    expect(graph.nodes).toHaveLength(500);
    expect(graph.nodes.every((node) => node.degree > 0)).toBe(true);
    const shown = new Set(graph.nodes.map((node) => node.type));
    expect([...shown].sort()).toEqual(["agent", "customer", "execution", "feedback", "issue"]);
    // Two agents did everything. They do not fill the picture.
    expect(graph.nodes.filter((node) => node.type === "feedback").length).toBeGreaterThan(50);
  });
  it("explores a workspace with 10,000 issues and 10,000 reports without holding up the page", () => {
    const { source: large } = workspace(10_000);
    const times = Array.from({ length: 9 }, () => {
      const started = performance.now();
      exploreAll(large, { types: all });
      return performance.now() - started;
    });
    // About 10 ms on a laptop that has nothing else to do.
    expect(times.sort((a, b) => a - b)[4]).toBeLessThan(100);
  });
  it("words a relation from either side", () => {
    const words = connectionsOf(exploreFrom(source, from, { depth: 1, types: all }));
    expect(words.get("issue:i1")).toContainEqual({ other: "issue:i3", word: "Blocks" });
    expect(words.get("issue:i3")).toContainEqual({ other: "issue:i1", word: "Blocked by" });
  });
});

/** Issues and as many reports, a tenth as many customers, and half as many runs by two agents. */
function workspace(count: number) {
  const list = (length: number, make: (i: number) => Record<string, unknown>) =>
    Array.from({ length }, (_, i) => make(i));
  const tables: typeof rows = {
    issues: list(count, (i) => ({ id: `iss_${i}`, parentId: i % 5 ? null : `iss_${(i * 7) % count}` })),
    feedback: list(count, (i) => ({
      id: `fbk_${i}`,
      issueId: i % 3 ? `iss_${(i * i) % count}` : null,
      customerId: `cus_${(i * i) % (count / 10)}`,
    })),
    customers: list(count / 10, (i) => ({ id: `cus_${i}` })),
    executions: list(count / 2, (i) => ({
      id: `exe_${i}`,
      issueId: `iss_${(i * 3) % count}`,
      agentId: `agt_${i % 2}`,
    })),
    agents: list(2, (i) => ({ id: `agt_${i}` })),
  };
  const maps = new Map(
    Object.entries(tables).map(([name, table]) => [name, new Map(table.map((row) => [row.id as string, row]))]),
  );
  const source = {
    get: (collection: SyncCollection, id: string) => maps.get(collection)?.get(id),
    all: (collection: SyncCollection) => tables[collection] ?? [],
  } as unknown as GraphSource;
  return { source, objects: Object.values(tables).reduce((sum, table) => sum + table.length, 0) };
}

/* ── Layout ── */

const finish = (work: Generator<void, Positions>): Positions => {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
};
/** A tree with some cross connections, and a few that are connected to nothing. */
function example(count: number) {
  const nodes = Array.from({ length: count }, (_, i) => ({ key: `n${i}` }));
  const edges = nodes.slice(1, count - 6).map((node, i) => ({ source: node.key, target: `n${Math.floor(i / 4)}` }));
  for (let i = 9; i < count - 6; i += 9) edges.push({ source: `n${i}`, target: `n${(i * 7) % (count - 6)}` });
  return { nodes, edges };
}
const overlaps = (positions: Positions) => {
  const points = [...positions.values()];
  let found = 0;
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1))
      if (Math.abs(a.x - b.x) < NODE_WIDTH && Math.abs(a.y - b.y) < NODE_HEIGHT) found++;
  });
  return found;
};

describe("the layout", () => {
  it.each([1, 2, 12, 80, 500])("places %i objects without covering any", (count) => {
    const { nodes, edges } = example(Math.max(count, 8));
    const positions = finish(arrange(nodes.slice(0, count), edges));
    expect(positions.size).toBe(count);
    expect(overlaps(positions)).toBe(0);
    expect([...positions.values()].every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
    expect(positions.get("n0")).toEqual({ x: 0, y: 0 });
  });
  it("gives the same picture for the same graph", () => {
    const { nodes, edges } = example(90);
    expect(finish(arrange(nodes, edges))).toEqual(finish(arrange(nodes, edges)));
  });
  it("keeps connected objects closer than others", () => {
    const { nodes, edges } = example(120);
    const positions = finish(arrange(nodes, edges));
    const distance = (a: string, b: string) => {
      const [p, q] = [positions.get(a), positions.get(b)];
      return p && q ? Math.hypot(p.x - q.x, p.y - q.y) : 0;
    };
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const linked = mean(edges.map((edge) => distance(edge.source, edge.target)));
    const any = mean(nodes.slice(1).map((node, i) => distance(node.key, `n${(i * 37) % 120}`)));
    expect(linked).toBeLessThan(any * 0.6);
  });
  it("survives a graph where everyone knows everyone", () => {
    const nodes = Array.from({ length: 30 }, (_, i) => ({ key: `n${i}` }));
    const edges = nodes.flatMap((a, i) => nodes.slice(i + 1).map((b) => ({ source: a.key, target: b.key })));
    expect(overlaps(finish(arrange(nodes, edges)))).toBe(0);
  });
  it("opens with names that can be read", () => {
    const { nodes, edges } = example(150);
    const positions = finish(arrange(nodes, edges));
    const size = { width: 1200, height: 800 };
    expect(viewOfAll(positions, size).zoom, "all of it is too much").toBeLessThan(0.5);
    const view = openingView(positions, "n0", size);
    // Names are 17 pixels high in a picture this large.
    expect(17 * view.zoom).toBeGreaterThanOrEqual(11);
    const middle = positions.get("n0") ?? { x: 0, y: 0 };
    const [x, y] = [middle.x * view.zoom + view.x, middle.y * view.zoom + view.y];
    expect(x > 0 && x < size.width && y > 0 && y < size.height, "the best connected object is in view").toBe(true);
  });
  it("opens a small graph as a whole, and never beside it", () => {
    const small: Positions = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 300, y: 60 }],
    ]);
    const size = { width: 1200, height: 800 };
    expect(openingView(small, "a", size)).toEqual(viewOfAll(small, size));
    // The first object stands at the left end of a long row: the window starts there, not half a window before it.
    const row: Positions = new Map(Array.from({ length: 20 }, (_, i) => [`n${i}`, { x: i * 300, y: 0 }]));
    const view = openingView(row, "n0", size);
    expect((-NODE_WIDTH / 2) * view.zoom + view.x).toBeCloseTo(32);
  });
  it("follows the arrow keys", () => {
    const positions: Positions = new Map([
      ["middle", { x: 0, y: 0 }],
      ["right", { x: 300, y: 10 }],
      ["far right", { x: 900, y: 0 }],
      ["below", { x: 20, y: 80 }],
    ]);
    expect(nearestTowards(positions, "middle", "right")).toBe("right");
    expect(nearestTowards(positions, "right", "right")).toBe("far right");
    expect(nearestTowards(positions, "middle", "down")).toBe("below");
    expect(nearestTowards(positions, "below", "up")).toBe("middle");
    expect(nearestTowards(positions, "middle", "up")).toBeNull();
  });
});
