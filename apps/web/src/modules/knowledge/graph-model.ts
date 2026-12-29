import type { LinkKind, ObjectRef, SyncCollection, SyncEntity } from "@helix/contracts";

/** Which objects are connected to which, read from the objects in memory. */
export const GRAPH_TYPES = [
  "issue",
  "document",
  "project",
  "feedback",
  "customer",
  "execution",
  "agent",
  "pull_request",
  "error_group",
] as const satisfies readonly ObjectRef["type"][];
export type GraphType = (typeof GRAPH_TYPES)[number];
export const isGraphType = (type: string): type is GraphType => (GRAPH_TYPES as readonly string[]).includes(type);

export interface GraphNode {
  /** "issue:iss_…" */
  key: string;
  type: GraphType;
  id: string;
  /** Steps from the start. 0 when there is no start. */
  distance: number;
  /** Connections among what is shown. */
  degree: number;
}
export interface GraphEdge {
  key: string;
  source: string;
  target: string;
  /** Read from the source: "PAY-23 blocks PAY-8". */
  verb: string;
  /** Read from the target. */
  inverse: string;
  kind: LinkKind | "part";
}
export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** How many there are. More than `nodes` when some were left out. */
  total: number;
  /** Linked objects that are not in memory: issues closed long ago, mostly. */
  absent: number;
}
/** The part of the store this needs. */
export interface GraphSource {
  get<C extends SyncCollection>(collection: C, id: string | null | undefined): SyncEntity<C> | undefined;
  all<C extends SyncCollection>(collection: C): readonly SyncEntity<C>[];
  by<C extends SyncCollection, F extends keyof SyncEntity<C> & string>(
    collection: C,
    field: F,
    value: SyncEntity<C>[F] | null | undefined,
  ): readonly SyncEntity<C>[];
}

const COLLECTION = {
  issue: "issues",
  document: "documents",
  project: "projects",
  feedback: "feedback",
  customer: "customers",
  execution: "executions",
  agent: "agents",
  pull_request: "pullRequests",
  error_group: "errorGroups",
} as const satisfies Record<GraphType, SyncCollection>;
const WORDS: Record<LinkKind, [string, string]> = {
  blocks: ["Blocks", "Blocked by"],
  duplicates: ["Duplicate of", "Duplicated by"],
  implements: ["Implements", "Implemented by"],
  relates: ["Related to", "Related to"],
  mentions: ["Mentions", "Mentioned in"],
};

/** A field in which one object names another. */
interface Relation {
  from: GraphType;
  field: string;
  to: GraphType;
  verb: string;
  inverse: string;
  /**
   * What the other object has to do with nearly everything, so following it back would connect all to all. "asked":
   * it lists these objects only when it is the start. "belongs": they do not lead to it either.
   */
  hub?: "asked" | "belongs";
}
const relation = (from: GraphType, field: string, to: GraphType, words: [string, string], hub?: Relation["hub"]) => ({
  from,
  field,
  to,
  verb: words[0],
  inverse: words[1],
  ...(hub && { hub }),
});
const REPORT: [string, string] = ["Reports", "Reported by"];
const RELATIONS: readonly Relation[] = [
  relation("issue", "parentId", "issue", ["Part of", "Contains"]),
  relation("issue", "duplicateOfId", "issue", WORDS.duplicates),
  relation("execution", "issueId", "issue", ["Run for", "Worked on by"]),
  relation("execution", "pullRequestId", "pull_request", ["Opened", "Opened by"]),
  relation("execution", "agentId", "agent", ["Run by", "Ran"], "asked"),
  relation("pull_request", "issueId", "issue", ["Change for", "Changed by"]),
  relation("feedback", "issueId", "issue", REPORT),
  relation("feedback", "customerId", "customer", ["Sent by", "Sent"]),
  relation("error_group", "issueId", "issue", REPORT),
  relation("document", "parentId", "document", ["Inside", "Contains"]),
  relation("document", "projectId", "project", ["In project", "Contains"], "belongs"),
  relation("issue", "projectId", "project", ["In project", "Contains"], "belongs"),
];

const keyOfNode = (type: string, id: string) => `${type}:${id}`;
/** Archived documents and projects are left out, as everywhere. */
function exists(source: GraphSource, type: GraphType, id: string): boolean {
  const row = source.get(COLLECTION[type], id) as { archivedAt?: string | null } | undefined;
  return row !== undefined && !((type === "document" || type === "project") && row.archivedAt);
}

/** Everything directly connected to one object. A hub lists what it has to do with only when `isAsked`. */
function edgesOf(source: GraphSource, type: GraphType, id: string, isAsked: boolean): GraphEdge[] {
  const edges: GraphEdge[] = [];
  const self = keyOfNode(type, id);
  const add = (from: string, to: string, kind: GraphEdge["kind"], verb: string, inverse: string) =>
    edges.push({ key: `${from}>${to}:${verb}`, source: from, target: to, kind, verb, inverse });

  for (const link of source.by("links", "sourceId", id))
    if (isGraphType(link.targetType))
      add(self, keyOfNode(link.targetType, link.targetId), link.kind, ...WORDS[link.kind]);
  for (const link of source.by("links", "targetId", id))
    if (isGraphType(link.sourceType))
      add(keyOfNode(link.sourceType, link.sourceId), self, link.kind, ...WORDS[link.kind]);

  const own = source.get(COLLECTION[type], id) as Fields | undefined;
  for (const { from, field, to, verb, inverse, hub } of RELATIONS) {
    const named = from === type && hub !== "belongs" ? own?.[field] : null;
    if (typeof named === "string") add(self, keyOfNode(to, named), "part", verb, inverse);
    if (to !== type || (hub && !isAsked)) continue;
    for (const row of source.by(COLLECTION[from], field as never, id as never))
      add(keyOfNode(from, row.id), self, "part", verb, inverse);
  }
  return edges;
}
type Fields = { id: string; archivedAt?: string | null } & Record<string, unknown>;

/** Enough to be useful, few enough to read and to move smoothly. */
const MAX_NODES = 500;

export function exploreFrom(
  source: GraphSource,
  start: { type: GraphType; id: string },
  { depth, types, limit = MAX_NODES }: { depth: number; types: ReadonlySet<GraphType>; limit?: number },
): Graph {
  if (!exists(source, start.type, start.id)) return { nodes: [], edges: [], total: 0, absent: 0 };
  const first = keyOfNode(start.type, start.id);
  const distances = new Map([[first, 0]]);
  const edges = new Map<string, GraphEdge>();
  const absent = new Set<string>();
  let ring = [first];
  for (let distance = 1; distance <= depth + 1 && ring.length > 0; distance++) {
    const next: string[] = [];
    for (const key of ring) {
      const [type, id] = splitKey(key);
      for (const edge of edgesOf(source, type, id, key === first)) {
        const other = edge.source === key ? edge.target : edge.source;
        if (!distances.has(other)) {
          const [otherType, otherId] = splitKey(other);
          // One round more than asked for finds the connections among the outermost, but adds no objects.
          if (distance > depth || !types.has(otherType)) continue;
          if (!exists(source, otherType, otherId)) {
            if (!source.get(COLLECTION[otherType], otherId)) absent.add(other);
            continue;
          }
          distances.set(other, distance);
          next.push(other);
        }
        edges.set(edge.key, edge);
      }
    }
    ring = next;
  }
  return { ...finish(distances, [...edges.values()], limit), absent: absent.size };
}

/** What a connection says. The same few objects again and again. */
type Words = Pick<GraphEdge, "kind" | "verb" | "inverse">;
const LINK_WORDS = Object.fromEntries(
  Object.entries(WORDS).map(([kind, [verb, inverse]]) => [kind, { kind: kind as LinkKind, verb, inverse }]),
) as Record<LinkKind, Words>;
/** Objects and connections as numbers: "from[7]" is the number of the object where connection 7 begins. */
interface Net {
  nodes: { type: GraphType; id: string }[];
  from: number[];
  to: number[];
  words: Words[];
  /** Connections of each object. */
  degrees: Uint32Array;
}

/**
 * Everything that is linked, whichever way. Works on numbers, because a large workspace has tens of thousands of
 * connections and this runs again when one of them changes. Only what is shown becomes an object.
 */
export function exploreAll(
  source: GraphSource,
  { types, limit = MAX_NODES }: { types: ReadonlySet<GraphType>; limit?: number },
): Graph {
  const nodes: Net["nodes"] = [];
  const numbers = new Map<GraphType, Map<string, number>>();
  const rowsOf = (type: GraphType) => source.all(COLLECTION[type]) as readonly unknown[] as readonly Fields[];
  for (const type of types) {
    const known = new Map<string, number>();
    const canBeArchived = type === "document" || type === "project";
    for (const row of rowsOf(type)) {
      if (canBeArchived && row.archivedAt) continue;
      known.set(row.id, nodes.length);
      nodes.push({ type, id: row.id });
    }
    numbers.set(type, known);
  }

  const net: Net = { nodes, from: [], to: [], words: [], degrees: new Uint32Array(nodes.length) };
  const { from, to, words, degrees } = net;
  const connect = (a: number, b: number, said: Words) => {
    if (a === b) return;
    degrees[a] = (degrees[a] ?? 0) + 1;
    degrees[b] = (degrees[b] ?? 0) + 1;
    from.push(a);
    to.push(b);
    words.push(said);
  };
  const absent = new Set<string>();
  const missing = (type: GraphType, id: string) => {
    if (!source.get(COLLECTION[type], id)) absent.add(keyOfNode(type, id));
  };

  for (const link of source.all("links")) {
    const { sourceType, targetType } = link;
    if (!isGraphType(sourceType) || !isGraphType(targetType) || !types.has(sourceType) || !types.has(targetType))
      continue;
    const a = numbers.get(sourceType)?.get(link.sourceId);
    const b = numbers.get(targetType)?.get(link.targetId);
    if (a !== undefined && b !== undefined) connect(a, b, LINK_WORDS[link.kind]);
    else if (a !== undefined) missing(targetType, link.targetId);
    else if (b !== undefined) missing(sourceType, link.sourceId);
  }
  // Among all types a project would connect everything it contains. Chosen next to its contents, it is the point.
  const withMembers = [...types].every((type) => type === "project" || type === "issue" || type === "document");
  for (const { from: type, field, to: other, verb, inverse, hub } of RELATIONS) {
    const [sources, targets] = [numbers.get(type), numbers.get(other)];
    if (!sources || !targets || (hub === "belongs" && !withMembers)) continue;
    const said: Words = { kind: "part", verb, inverse };
    for (const row of rowsOf(type)) {
      const id = row[field];
      if (typeof id !== "string") continue;
      const a = sources.get(row.id);
      const b = targets.get(id);
      if (a === undefined) continue;
      if (b === undefined) missing(other, id);
      else connect(a, b, said);
    }
  }

  const { shown, total } = pickBest(net, types.size, limit);
  const edges: GraphEdge[] = [];
  const keyOf = (number: number) => {
    const { type, id } = nodes[number] as Net["nodes"][number];
    return keyOfNode(type, id);
  };
  words.forEach((said, edge) => {
    const [a, b] = [from[edge] as number, to[edge] as number];
    if (!shown.has(a) || !shown.has(b)) return;
    const [source, target] = [keyOf(a), keyOf(b)];
    edges.push({ key: `${source}>${target}:${said.verb}`, source, target, ...said });
  });
  const distances = new Map(Array.from(shown, (number) => [keyOf(number), 0]));
  return { ...finish(distances, edges, limit), total, absent: absent.size };
}

/** An agent or a customer can have more connections than fit. It brings this share of the picture at most. */
const HUB_SHARE = 1 / 20;
/**
 * The objects to show when not all fit. Goes by connection, not by object, so that nothing is shown without a line:
 * the ones between well connected objects first, and among equals the ones that were loaded first, which are the
 * recent ones. Every type has its turn before the room that is left goes to whoever comes next.
 */
function pickBest(
  { nodes, from, to, degrees }: Net,
  typeCount: number,
  limit: number,
): { shown: ReadonlySet<number>; total: number } {
  const linked: number[] = [];
  degrees.forEach((degree, number) => {
    if (degree > 0) linked.push(number);
  });
  if (linked.length <= limit) return { shown: new Set(linked), total: linked.length };

  const shown = new Set<number>();
  // How good a connection is and which one it is, in one number: sorting numbers is many times faster.
  const count = from.length;
  const order = Float64Array.from(
    from,
    (a, edge) => (degrees[a] ?? 0) * (degrees[to[edge] as number] ?? 0) * count + (count - 1 - edge),
  ).sort();
  const brought = new Map<number | GraphType, number>();
  const room = (key: number | GraphType, most: number) => (brought.get(key) ?? 0) < most;
  for (const isFirst of [true, false]) {
    const perHub = isFirst ? Math.max(1, Math.floor(limit * HUB_SHARE)) : limit;
    const perType = isFirst ? Math.max(1, Math.floor(limit / typeCount)) : limit;
    for (let at = count - 1; at >= 0 && shown.size < limit; at--) {
      const edge = count - 1 - ((order[at] as number) % count);
      const [a, b] = [from[edge] as number, to[edge] as number];
      const added = (shown.has(a) ? 0 : 1) + (shown.has(b) ? 0 : 1);
      if (added === 0 || shown.size + added > limit) continue;
      const hub = (degrees[a] ?? 0) > (degrees[b] ?? 0) ? a : b;
      const type = (nodes[hub] as Net["nodes"][number]).type;
      if (!room(hub, perHub) || !room(type, perType)) continue;
      brought.set(hub, (brought.get(hub) ?? 0) + added);
      brought.set(type, (brought.get(type) ?? 0) + added);
      shown.add(a).add(b);
    }
  }
  return { shown, total: linked.length };
}
const splitKey = (key: string): [GraphType, string] => {
  const at = key.indexOf(":");
  return [key.slice(0, at) as GraphType, key.slice(at + 1)];
};

/** Nearest first, then the best connected, then by id: the same data always gives the same picture. */
function finish(distances: ReadonlyMap<string, number>, edges: GraphEdge[], limit: number): Omit<Graph, "absent"> {
  const degrees = new Map<string, number>();
  const pairs = new Map<string, GraphEdge>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    // One line between two objects. The most telling relation names it.
    const pair = [edge.source, edge.target].sort().join("|");
    const known = pairs.get(pair);
    if (known && rank(known) <= rank(edge)) continue;
    pairs.set(pair, edge);
    if (known) continue;
    degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
  }
  const all = [...distances].map(([key, distance]) => ({ key, distance, degree: degrees.get(key) ?? 0 }));
  all.sort((a, b) => a.distance - b.distance || b.degree - a.degree || (a.key < b.key ? -1 : 1));
  const kept = all.slice(0, limit);
  const shown = new Set(kept.map((node) => node.key));
  const visible = [...pairs.values()]
    .filter((edge) => shown.has(edge.source) && shown.has(edge.target))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  const counts = new Map<string, number>();
  for (const { source, target } of visible) {
    counts.set(source, (counts.get(source) ?? 0) + 1);
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return {
    nodes: kept.map(({ key, distance }) => {
      const [type, id] = splitKey(key);
      return { key, type, id, distance, degree: counts.get(key) ?? 0 };
    }),
    edges: visible,
    total: all.length,
  };
}
const RANK: Record<GraphEdge["kind"], number> = {
  blocks: 0,
  duplicates: 1,
  implements: 2,
  part: 3,
  relates: 4,
  mentions: 5,
};
const rank = (edge: GraphEdge) => RANK[edge.kind];

/** What each object is connected to, in words. For the list, and for the lines next to a chosen object. */
export function connectionsOf(graph: Graph): Map<string, { other: string; word: string }[]> {
  const result = new Map<string, { other: string; word: string }[]>(graph.nodes.map((node) => [node.key, []]));
  for (const edge of graph.edges) {
    result.get(edge.source)?.push({ other: edge.target, word: edge.verb });
    result.get(edge.target)?.push({ other: edge.source, word: edge.inverse });
  }
  for (const list of result.values()) list.sort((a, b) => a.word.localeCompare(b.word) || (a.other < b.other ? -1 : 1));
  return result;
}
