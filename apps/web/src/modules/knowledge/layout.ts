/**
 * Places the objects of a graph. The same graph always gets the same picture: nothing here is random. Objects start on
 * rings around the first one, connected ones pull and all push each other, and at the end none may cover another.
 */
export interface LayoutNode {
  key: string;
}
export interface LayoutEdge {
  source: string;
  target: string;
}
export interface Point {
  x: number;
  y: number;
}
export type Positions = Map<string, Point>;

/** The size of an object on the canvas. */
export const NODE_WIDTH = 208;
export const NODE_HEIGHT = 32;
const GAP_X = 28;
const GAP_Y = 22;
/** Objects are wide and flat. Placing happens as if they were square, and the picture is pressed flat afterwards. */
const FLATTEN = 0.46;
const SPRING = 165;
/** How strongly objects keep others away. Less gives a smaller picture, more an airier one. */
const PUSH = 0.36;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * Yields between steps, so a large graph never holds up the page. Each group of connected objects is arranged by itself,
 * then the groups are packed next to each other: pushing them apart instead would leave a picture too wide to read.
 */
export function* arrange(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[]): Generator<void, Positions> {
  const groups: Group[] = [];
  for (const { nodes: members, edges: between } of groupsOf(nodes, edges)) {
    const placed = yield* arrangeGroup(members, between);
    groups.push(placed);
    yield;
  }
  pack(groups);
  const [first] = groups;
  const originX = (first?.x[0] ?? 0) + (first?.left ?? 0);
  const originY = (first?.y[0] ?? 0) + (first?.top ?? 0);
  const positions: Positions = new Map();
  for (const group of groups)
    group.keys.forEach((key, i) => {
      positions.set(key, {
        x: Math.round((group.x[i] as number) + group.left - originX),
        y: Math.round((group.y[i] as number) + group.top - originY),
      });
    });
  return positions;
}

interface Group {
  keys: string[];
  /** Measured from the group's own corner. */
  x: Float64Array;
  y: Float64Array;
  width: number;
  height: number;
  left: number;
  top: number;
}

function groupsOf(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[]) {
  const near = new Map<string, string[]>(nodes.map((node) => [node.key, []]));
  const known = edges.filter((edge) => near.has(edge.source) && near.has(edge.target));
  for (const { source, target } of known) {
    near.get(source)?.push(target);
    near.get(target)?.push(source);
  }
  const groupOf = new Map<string, number>();
  let count = 0;
  for (const { key } of nodes) {
    if (groupOf.has(key)) continue;
    const queue = [key];
    groupOf.set(key, count);
    for (const at of queue)
      for (const other of near.get(at) ?? []) {
        if (groupOf.has(other)) continue;
        groupOf.set(other, count);
        queue.push(other);
      }
    count++;
  }
  const groups = Array.from({ length: count }, () => ({ nodes: [] as LayoutNode[], edges: [] as LayoutEdge[] }));
  for (const node of nodes) groups[groupOf.get(node.key) as number]?.nodes.push(node);
  for (const edge of known) groups[groupOf.get(edge.source) as number]?.edges.push(edge);
  return groups;
}

const MARGIN = 44;
/** In rows, the tallest first, about as wide as a screen is. */
function pack(groups: readonly Group[]): void {
  const area = groups.reduce((sum, group) => sum + (group.width + MARGIN) * (group.height + MARGIN), 0);
  const widest = Math.max(Math.sqrt(area * 1.7), ...groups.map((group) => group.width));
  const order = groups.map((group, i) => ({ group, i }));
  order.sort((a, b) => b.group.height - a.group.height || b.group.width - a.group.width || a.i - b.i);
  let left = 0;
  let top = 0;
  let row = 0;
  for (const { group } of order) {
    if (left > 0 && left + group.width > widest) {
      top += row + MARGIN;
      left = 0;
      row = 0;
    }
    group.left = left;
    group.top = top;
    left += group.width + MARGIN;
    row = Math.max(row, group.height);
  }
}

function* arrangeGroup(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[]): Generator<void, Group> {
  const count = nodes.length;
  const index = new Map(nodes.map((node, i) => [node.key, i]));
  const pairs = edges.flatMap(({ source, target }) => {
    const a = index.get(source);
    const b = index.get(target);
    return a === undefined || b === undefined || a === b ? [] : [[a, b] as const];
  });
  const degree = new Float64Array(count);
  for (const [a, b] of pairs) {
    degree[a] = (degree[a] as number) + 1;
    degree[b] = (degree[b] as number) + 1;
  }
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  place(nodes, pairs, x, y);
  yield;

  const steps = count < 3 ? 0 : count > 250 ? 170 : 260;
  const moveX = new Float64Array(count);
  const moveY = new Float64Array(count);
  const reach = SPRING * 4;
  for (let step = 0; step < steps; step++) {
    const heat = 1 - step / steps;
    moveX.fill(0);
    moveY.fill(0);
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let dx = (x[i] as number) - (x[j] as number);
        let dy = (y[i] as number) - (y[j] as number);
        if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
        // Two on the same spot part in a direction that depends only on which ones they are.
        if (dx === 0 && dy === 0) {
          dx = Math.cos(i * GOLDEN);
          dy = Math.sin(i * GOLDEN);
        }
        const squared = Math.max(dx * dx + dy * dy, 400);
        const push = (SPRING * SPRING * PUSH) / squared;
        moveX[i] = (moveX[i] as number) + dx * push;
        moveY[i] = (moveY[i] as number) + dy * push;
        moveX[j] = (moveX[j] as number) - dx * push;
        moveY[j] = (moveY[j] as number) - dy * push;
      }
    }
    for (const [a, b] of pairs) {
      const dx = (x[a] as number) - (x[b] as number);
      const dy = (y[a] as number) - (y[b] as number);
      const length = Math.max(Math.hypot(dx, dy), 1);
      // A hub with many connections may not drag everything into one heap.
      const pull = ((length - SPRING) / length) * (1.4 / Math.sqrt(Math.min(degree[a] as number, degree[b] as number)));
      moveX[a] = (moveX[a] as number) - dx * pull;
      moveY[a] = (moveY[a] as number) - dy * pull;
      moveX[b] = (moveX[b] as number) + dx * pull;
      moveY[b] = (moveY[b] as number) + dy * pull;
    }
    const longest = 14 + 130 * heat;
    for (let i = 0; i < count; i++) {
      const mx = moveX[i] as number;
      const my = moveY[i] as number;
      const length = Math.hypot(mx, my);
      const scale = length > longest ? longest / length : 1;
      x[i] = (x[i] as number) + mx * scale * 0.5;
      y[i] = (y[i] as number) + my * scale * 0.5;
    }
    yield;
  }
  for (let i = 0; i < count; i++) y[i] = (y[i] as number) * FLATTEN;
  yield* separate(x, y);

  const left = x.reduce((least, value) => Math.min(least, value), Number.POSITIVE_INFINITY);
  const top = y.reduce((least, value) => Math.min(least, value), Number.POSITIVE_INFINITY);
  for (let i = 0; i < count; i++) {
    x[i] = (x[i] as number) - left + NODE_WIDTH / 2;
    y[i] = (y[i] as number) - top + NODE_HEIGHT / 2;
  }
  const width = x.reduce((most, value) => Math.max(most, value), 0) + NODE_WIDTH / 2;
  const height = y.reduce((most, value) => Math.max(most, value), 0) + NODE_HEIGHT / 2;
  return { keys: nodes.map((node) => node.key), x, y, width, height, left: 0, top: 0 };
}

/** On rings around the first one, each near the one that led to it. */
function place(
  nodes: readonly LayoutNode[],
  pairs: readonly (readonly [number, number])[],
  x: Float64Array,
  y: Float64Array,
): void {
  const near: number[][] = nodes.map(() => []);
  for (const [a, b] of pairs) {
    near[a]?.push(b);
    near[b]?.push(a);
  }
  const isPlaced = new Uint8Array(nodes.length);
  isPlaced[0] = 1;
  let ring = [{ at: 0, from: 0, to: Math.PI * 2 }];
  for (let radius = SPRING; ring.length > 0; radius += SPRING) {
    const next: typeof ring = [];
    for (const { at, from, to } of ring) {
      const children = [...new Set(near[at])].filter((each) => !isPlaced[each]);
      const share = (to - from) / children.length;
      children.forEach((child, i) => {
        const middle = from + share * (i + 0.5);
        isPlaced[child] = 1;
        x[child] = Math.cos(middle) * radius;
        y[child] = Math.sin(middle) * radius;
        next.push({ at: child, from: from + share * i, to: from + share * (i + 1) });
      });
    }
    ring = next;
  }
}

/** Pushes apart whatever still overlaps, along the shorter way out, until nothing does. */
function* separate(x: Float64Array, y: Float64Array): Generator<void, void> {
  const count = x.length;
  const width = NODE_WIDTH + GAP_X;
  const height = NODE_HEIGHT + GAP_Y;
  for (let round = 0; round < 600; round++) {
    let touched = false;
    const order = Array.from({ length: count }, (_, i) => i).sort(
      (a, b) => (x[a] as number) - (x[b] as number) || a - b,
    );
    for (let i = 0; i < count; i++) {
      const a = order[i] as number;
      for (let j = i + 1; j < count; j++) {
        const b = order[j] as number;
        // Sorted by x: the rest is further away still. The positions move a little meanwhile, hence the margin.
        if ((x[b] as number) - (x[a] as number) > width * 1.5) break;
        const dx = (x[b] as number) - (x[a] as number);
        const dy = (y[b] as number) - (y[a] as number);
        const overlapX = width - Math.abs(dx);
        const overlapY = height - Math.abs(dy);
        if (overlapX <= 0.5 || overlapY <= 0.5) continue;
        touched = true;
        if (overlapY <= overlapX) {
          const push = (overlapY / 2 + 0.5) * (dy > 0 || (dy === 0 && a < b) ? 1 : -1);
          y[a] = (y[a] as number) - push;
          y[b] = (y[b] as number) + push;
        } else {
          const push = (overlapX / 2 + 0.5) * (dx > 0 || (dx === 0 && a < b) ? 1 : -1);
          x[a] = (x[a] as number) - push;
          x[b] = (x[b] as number) + push;
        }
      }
    }
    if (!touched) return;
    yield;
  }
}

const SLICE_MS = 8;
/** Runs the steps in short slices. Calls back at once when everything fits into the first one. */
export function arrangeInSlices(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  done: (positions: Positions) => void,
): () => void {
  const work = arrange(nodes, edges);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slice = () => {
    const end = performance.now() + SLICE_MS;
    do {
      const step = work.next();
      if (step.done) {
        done(step.value);
        return;
      }
    } while (performance.now() < end);
    timer = setTimeout(slice);
  };
  slice();
  return () => clearTimeout(timer);
}

/** The part of the canvas that is shown: where its corner is, in pixels of the screen, and how large it is drawn. */
export interface View extends Point {
  zoom: number;
}
export interface Size {
  width: number;
  height: number;
}
export const LEAST_ZOOM = 0.08;
/** Below this, names are written larger so that they can still be read. */
export const FAR_ZOOM = 0.66;
/** Where the larger names are 11 pixels high. Any smaller and the picture is dots. */
const READABLE_ZOOM = 0.65;
const PADDING = 32;

/** Everything in view, but never larger than its natural size. */
export function viewOfAll(positions: Positions, { width, height }: Size): View {
  const { left, right, top, bottom } = bounds(positions);
  const fitting = Math.min((width - 2 * PADDING) / (right - left), (height - 2 * PADDING) / (bottom - top));
  const zoom = Math.min(Math.max(fitting, LEAST_ZOOM), 1);
  return { x: (width - (left + right) * zoom) / 2, y: (height - (top + bottom) * zoom) / 2, zoom };
}
/** What a graph opens with: all of it if its names can be read then, else the surroundings of one object. */
export function openingView(positions: Positions, around: string | undefined, size: Size): View {
  const all = viewOfAll(positions, size);
  const middle = positions.get(around ?? "");
  if (all.zoom >= READABLE_ZOOM || !middle) return all;
  const zoom = READABLE_ZOOM;
  const { left, right, top, bottom } = bounds(positions);
  // Centred on the object, but not so far that the window shows emptiness beyond the last ones.
  const place = (at: number, from: number, to: number, room: number) => {
    const first = PADDING - from * zoom;
    const last = room - PADDING - to * zoom;
    return first <= last ? (room - (from + to) * zoom) / 2 : Math.min(Math.max(room / 2 - at * zoom, last), first);
  };
  return { x: place(middle.x, left, right, size.width), y: place(middle.y, top, bottom, size.height), zoom };
}
function bounds(positions: Positions) {
  let [left, right, top, bottom] = [0, 0, 0, 0];
  let isFirst = true;
  for (const { x, y } of positions.values()) {
    left = isFirst ? x : Math.min(left, x);
    right = isFirst ? x : Math.max(right, x);
    top = isFirst ? y : Math.min(top, y);
    bottom = isFirst ? y : Math.max(bottom, y);
    isFirst = false;
  }
  return {
    left: left - NODE_WIDTH / 2,
    right: right + NODE_WIDTH / 2,
    top: top - NODE_HEIGHT / 2,
    bottom: bottom + NODE_HEIGHT / 2,
  };
}

export type Heading = "up" | "down" | "left" | "right";
/** Where an arrow key leads: the closest object in that direction, preferring one straight ahead. */
export function nearestTowards(positions: Positions, from: string, heading: Heading): string | null {
  const origin = positions.get(from);
  if (!origin) return null;
  const horizontal = heading === "left" || heading === "right";
  const sign = heading === "right" || heading === "down" ? 1 : -1;
  let best: string | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (const [key, point] of positions) {
    if (key === from) continue;
    const dx = point.x - origin.x;
    // Rows are close together. Measured as it looks, not as it is in pixels.
    const dy = (point.y - origin.y) / FLATTEN;
    const ahead = (horizontal ? dx : dy) * sign;
    const aside = Math.abs(horizontal ? dy : dx);
    if (ahead <= 1 || aside > ahead * 2.5) continue;
    const cost = ahead + aside * 2;
    if (cost < score) {
      score = cost;
      best = key;
    }
  }
  return best;
}
