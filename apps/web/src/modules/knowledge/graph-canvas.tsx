import type { ObjectRef } from "@helix/contracts";
import {
  type Node,
  type NodeProps,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Viewport,
  ViewportPortal,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { Maximize, Minus, Plus } from "lucide-react";
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { type Command, useCommands, useTargets } from "@/commands/registry.ts";
import { IconButton } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { useDerived } from "@/data/hooks.ts";
import { hrefFor, parseRef, useTitle } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { nameOf } from "./documents.ts";
import { connectionsOf, type Graph, type GraphEdge } from "./graph-model.ts";
import {
  FAR_ZOOM,
  type Heading,
  LEAST_ZOOM,
  NODE_HEIGHT,
  NODE_WIDTH,
  nearestTowards,
  openingView,
  type Positions,
  viewOfAll,
} from "./layout.ts";

/** The one object pointed at or focused, and what it is connected to. */
const useSpot = create<{ key: string | null; near: ReadonlyMap<string, string> }>()(() => ({
  key: null,
  near: new Map(),
}));
/** The object Tab leads to. The arrow keys move it. */
const useStop = create<{ key: string | null }>()(() => ({ key: null }));
/** Where the picture was left, for coming back to it. */
let left: { address: string; viewport: Viewport } | null = null;

interface CanvasProps {
  graph: Graph;
  positions: Positions;
  /** Changes when someone asks for another graph. Then the picture starts anew. */
  address: string;
}
export function GraphCanvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Flow {...props} />
    </ReactFlowProvider>
  );
}

const NODE_TYPES = { object: memo(ObjectNode) };
const ARROWS: Record<string, Heading> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

function Flow({ graph, positions, address }: CanvasProps) {
  const flow = useReactFlow();
  const frame = useRef<HTMLDivElement>(null);
  const nodes = useMemo(
    (): Node[] =>
      graph.nodes.map((node) => {
        const at = positions.get(node.key) ?? { x: 0, y: 0 };
        return {
          id: node.key,
          type: "object",
          position: { x: at.x - NODE_WIDTH / 2, y: at.y - NODE_HEIGHT / 2 },
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          data: { isStart: node.distance === 0 && graph.nodes.some((each) => each.distance > 0) },
          style: { pointerEvents: "all" },
        };
      }),
    [graph, positions],
  );
  const words = useMemo(() => connectionsOf(graph), [graph]);
  const spot = useCallback(
    (key: string | null) =>
      useSpot.setState(
        key
          ? { key, near: new Map(words.get(key)?.map(({ other, word }) => [other, word])) }
          : { key, near: new Map() },
      ),
    [words],
  );
  useEffect(() => {
    useStop.setState(({ key }) => ({ key: key && positions.has(key) ? key : (graph.nodes[0]?.key ?? null) }));
    return () => useSpot.setState({ key: null, near: new Map() });
  }, [graph, positions]);

  const [initial] = useState(() => (left?.address === address ? left.viewport : null));
  const shownAddress = useRef(address);
  /** Until someone moves the picture it keeps its frame, also when objects appear or the window changes. */
  const isMoved = useRef(initial !== null);
  const wantsAll = useRef(false);
  const first = graph.nodes[0]?.key;
  const frameIt = useCallback(() => {
    if (!frame.current) return;
    const { clientWidth: width, clientHeight: height } = frame.current;
    const size = { width, height };
    void flow.setViewport(wantsAll.current ? viewOfAll(positions, size) : openingView(positions, first, size));
  }, [positions, first, flow]);
  const fit = useCallback(() => {
    isMoved.current = false;
    wantsAll.current = true;
    left = null;
    frameIt();
  }, [frameIt]);
  useEffect(() => {
    if (shownAddress.current !== address) {
      isMoved.current = false;
      wantsAll.current = false;
    }
    shownAddress.current = address;
    const element = frame.current;
    if (!element) return;
    // Reports the size once at the start, too.
    const observer = new ResizeObserver(() => {
      if (!isMoved.current) frameIt();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [address, frameIt]);

  const zoom = useCallback(
    (way: "in" | "out") => {
      isMoved.current = true;
      void (way === "in" ? flow.zoomIn() : flow.zoomOut());
    },
    [flow],
  );
  /** Brings an object into view when it is not, and gives it the focus. */
  const focus = useCallback(
    (key: string) => {
      const at = positions.get(key);
      if (!at) return;
      useStop.setState({ key });
      const { clientWidth: width = 0, clientHeight: height = 0 } = frame.current ?? {};
      const { x, y, zoom } = flow.getViewport();
      const screen = { x: at.x * zoom + x, y: at.y * zoom + y };
      const margin = { x: (NODE_WIDTH / 2) * zoom + 24, y: NODE_HEIGHT * zoom + 24 };
      const isVisible =
        screen.x > margin.x && screen.x < width - margin.x && screen.y > margin.y && screen.y < height - margin.y;
      if (!isVisible) {
        isMoved.current = true;
        void flow.setCenter(at.x, at.y, { zoom });
      }
      frame.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    },
    [positions, flow],
  );
  const onKeyDown = (event: KeyboardEvent) => {
    const key = (event.target as HTMLElement).dataset.node;
    if (!key || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const heading = ARROWS[event.key];
    const next = heading ? nearestTowards(positions, key, heading) : event.key === "Home" ? graph.nodes[0]?.key : null;
    if (!heading && event.key !== "Home") return;
    event.preventDefault();
    if (next) focus(next);
  };

  const commands = useMemo(
    (): Command[] => [
      { id: "graph.fit", title: "Fit the graph to the window", group: "View", icon: Maximize, shortcut: "0", run: fit },
      {
        id: "graph.in",
        title: "Zoom in",
        group: "View",
        icon: Plus,
        shortcut: "+",
        repeat: true,
        run: () => zoom("in"),
      },
      {
        id: "graph.out",
        title: "Zoom out",
        group: "View",
        icon: Minus,
        shortcut: "-",
        repeat: true,
        run: () => zoom("out"),
      },
    ],
    [zoom, fit],
  );
  useCommands(commands);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: moves the focus between the links inside
    <div
      ref={frame}
      className="hx-graph relative min-h-0 flex-1"
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const key = (event.target as HTMLElement).dataset.node;
        const ref = parseRef(key);
        if (!key || !ref) return;
        useStop.setState({ key });
        useTargets.setState({ cursor: ref });
        spot(key);
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        useTargets.setState({ cursor: null });
        spot(null);
      }}
      onPointerOver={(event) => {
        const key = (event.target as HTMLElement).closest<HTMLElement>("[data-node]")?.dataset.node;
        if (key) spot(key);
      }}
      onPointerOut={(event) => {
        const to = event.relatedTarget instanceof Element ? event.relatedTarget.closest("[data-node]") : null;
        if (!to) spot((document.activeElement as HTMLElement | null)?.dataset.node ?? null);
      }}
    >
      <ReactFlow
        nodes={nodes}
        nodeTypes={NODE_TYPES}
        aria-label="Relationship graph"
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        elementsSelectable={false}
        disableKeyboardA11y
        zoomOnDoubleClick={false}
        panOnScroll
        minZoom={LEAST_ZOOM}
        maxZoom={1.6}
        {...(initial && { defaultViewport: initial })}
        onMove={(_event, { zoom }) => frame.current?.toggleAttribute("data-far", zoom < FAR_ZOOM)}
        onMoveStart={() => frame.current?.setAttribute("data-moving", "")}
        onMoveEnd={(event, viewport) => {
          frame.current?.removeAttribute("data-moving");
          // Without an event the move came from here, and only a person's own view is worth keeping.
          if (event) isMoved.current = true;
          if (isMoved.current) left = { address, viewport };
        }}
        attributionPosition="bottom-left"
      >
        <Lines edges={graph.edges} positions={positions} />
      </ReactFlow>
      <div className="absolute right-3 bottom-3 z-[5] flex rounded-lg bg-raised p-0.5 shadow-control">
        <IconButton label="Zoom out" shortcut="-" className="size-7 pointer-coarse:size-10" onClick={() => zoom("out")}>
          <Minus />
        </IconButton>
        <IconButton label="Zoom in" shortcut="+" className="size-7 pointer-coarse:size-10" onClick={() => zoom("in")}>
          <Plus />
        </IconButton>
        <IconButton label="Fit to the window" shortcut="0" className="size-7 pointer-coarse:size-10" onClick={fit}>
          <Maximize />
        </IconButton>
      </div>
    </div>
  );
}

function ObjectNode({ id, data }: NodeProps) {
  const target = useMemo(() => parseRef(id) as ObjectRef, [id]);
  const title = useTitle(target);
  const identifier = useDerived(
    ["issues"],
    () => (target.type === "issue" ? (store.get("issues", target.id)?.identifier ?? null) : null),
    [target],
  );
  const isStop = useStop((state) => state.key === id);
  const word = useSpot((state) => state.near.get(id));
  const isSpot = useSpot((state) => state.key === id);
  return (
    <>
      <Link
        href={hrefFor(target)}
        data-obj={id}
        data-node={id}
        draggable={false}
        tabIndex={isStop ? 0 : -1}
        className={cn(
          "flex size-full items-center gap-1.5 rounded-lg bg-raised px-2.5 text-xs in-data-far:gap-2 in-data-far:text-[17px] in-data-far:[&_svg]:size-5",
          data.isStart
            ? "font-semibold shadow-[0_0_0_1.5px_var(--hx-ink)]"
            : word || isSpot
              ? "shadow-[0_0_0_1.5px_var(--hx-muted)]"
              : "shadow-control",
        )}
      >
        <ObjectMark target={target} />
        {identifier && <span className="shrink-0 tabular-nums text-subtle">{identifier}</span>}
        <span className="truncate">{nameOf(title ?? "")}</span>
      </Link>
      {word && (
        <span className="pointer-events-none absolute top-full left-2.5 mt-0.5 rounded bg-surface px-1 text-2xs whitespace-nowrap text-muted">
          {word}
        </span>
      )}
    </>
  );
}

/** Quieter than text, and still clear enough to follow: a little over 3:1 in both themes. */
const LINE = "color-mix(in srgb, var(--hx-subtle) 80%, var(--hx-surface))";
/** One path for all lines. Hundreds of separate ones are what makes such pictures slow. */
function Lines({ edges, positions }: { edges: readonly GraphEdge[]; positions: Positions }) {
  const paths = useMemo(() => {
    const path = (wanted: (edge: GraphEdge) => boolean) =>
      edges
        .filter(wanted)
        .map((edge) => line(edge, positions))
        .join("");
    return { firm: path((edge) => edge.kind !== "mentions"), light: path((edge) => edge.kind === "mentions") };
  }, [edges, positions]);
  return (
    <ViewportPortal>
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 -z-[1] size-px overflow-visible"
        fill="none"
      >
        <path d={paths.firm} stroke={LINE} strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
        <path
          d={paths.light}
          stroke={LINE}
          strokeWidth={1.25}
          vectorEffect="non-scaling-stroke"
          strokeDasharray="3 4"
        />
        <SpotLines edges={edges} positions={positions} />
      </svg>
    </ViewportPortal>
  );
}
function SpotLines({ edges, positions }: { edges: readonly GraphEdge[]; positions: Positions }) {
  const key = useSpot((state) => state.key);
  if (!key) return null;
  const path = edges
    .filter((edge) => edge.source === key || edge.target === key)
    .map((edge) => line(edge, positions))
    .join("");
  return <path d={path} stroke="var(--hx-muted)" strokeWidth={1.75} vectorEffect="non-scaling-stroke" />;
}
function line({ source, target }: GraphEdge, positions: Positions): string {
  const a = positions.get(source);
  const b = positions.get(target);
  return a && b ? `M${a.x} ${a.y}L${b.x} ${b.y}` : "";
}
