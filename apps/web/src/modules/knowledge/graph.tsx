import type { ObjectRef } from "@helix/contracts";
import { ChevronDown, Network } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { issueOptions } from "@/commands/core.tsx";
import type { CommandOption, Icon } from "@/commands/registry.ts";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import {
  DashboardMenu,
  DashboardMenuCheckboxItem,
  DashboardMenuContent,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Button, EmptyState, ProjectMark, Skeleton } from "@/components/ui/basics.tsx";
import { ObjectLink, ObjectMark } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useDerived } from "@/data/hooks.ts";
import { OBJECT_LABEL, parseRef, useTitle } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { lazy, useLoaded } from "@/lib/loadable.ts";
import { useMedia } from "@/lib/media.ts";
import { setQuery, useQueryParam, useScrollMemory } from "@/nav/router.ts";
import { nameOf } from "./documents.ts";
import {
  connectionsOf,
  exploreAll,
  exploreFrom,
  GRAPH_TYPES,
  type Graph,
  type GraphNode,
  type GraphType,
  isGraphType,
} from "./graph-model.ts";
import { DocumentIcon } from "./icons.tsx";
import { arrangeInSlices, type Positions } from "./layout.ts";

const CANVAS = lazy(
  () => import("./graph-canvas.tsx"),
  (module) => module.GraphCanvas,
);
const COLLECTIONS = [
  "links",
  "issues",
  "documents",
  "projects",
  "feedback",
  "customers",
  "executions",
  "agents",
  "pullRequests",
  "errorGroups",
] as const;
const DEPTHS = [
  { id: "1", label: "1 step" },
  { id: "2", label: "2 steps" },
  { id: "3", label: "3 steps" },
] as const;
const VIEWS = [
  { id: "graph", label: "Graph" },
  { id: "list", label: "List" },
] as const;
type Depth = (typeof DEPTHS)[number]["id"];

/** Objects and what connects them. Everything that is chosen here is in the address. */
export function GraphView() {
  const from = useQueryParam("from");
  const askedDepth = useQueryParam("depth");
  const askedTypes = useQueryParam("types");
  const asked = useQueryParam("view");
  // A phone shows a corner of the picture at best. It starts with the same in words.
  const isPhone = useMedia("(max-width: 639px)");
  const isList = asked ? asked === "list" : isPhone;
  const start = useMemo(() => {
    const ref = parseRef(from);
    return ref && isGraphType(ref.type) ? { type: ref.type, id: ref.id } : null;
  }, [from]);
  const depth: Depth = askedDepth === "2" || askedDepth === "3" ? askedDepth : "1";
  const types = useMemo(() => {
    const chosen = askedTypes?.split(",").filter(isGraphType) ?? [];
    return new Set<GraphType>(chosen.length > 0 ? chosen : GRAPH_TYPES);
  }, [askedTypes]);

  const graph = useDerived(
    COLLECTIONS,
    () =>
      start
        ? exploreFrom(store, start, { depth: Number(depth), types: new Set([...types, start.type]) })
        : exploreAll(store, { types }),
    [start, depth, types],
  );
  const setTypes = (next: ReadonlySet<GraphType>) =>
    setQuery({ types: next.size === GRAPH_TYPES.length ? null : GRAPH_TYPES.filter((type) => next.has(type)).join() });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <Picker
          label="Where to start"
          placeholder="Find an object or project"
          width={340}
          options={() => startOptions(from)}
          className="h-(--hx-control) max-w-64 bg-raised px-2 shadow-control"
        >
          {start ? <StartName start={start} /> : <span className="truncate">Everything linked</span>}
          <ChevronDown className="size-3 shrink-0 text-subtle" />
        </Picker>
        {start && (
          <Parts className="w-fit! shrink-0">
            <Segmented
              label="How far from the start"
              options={DEPTHS}
              value={depth}
              onChange={(next) => setQuery({ depth: next === "1" ? null : next })}
            />
          </Parts>
        )}
        <TypesMenu types={types} onChange={setTypes} />
        <span className="grow" />
        <Parts className="w-fit! shrink-0">
          <Segmented
            label="Show as"
            options={VIEWS}
            value={isList ? "list" : "graph"}
            onChange={(next) => setQuery({ view: next === (isPhone ? "list" : "graph") ? null : next })}
          />
        </Parts>
      </div>
      {graph.nodes.length === 0 ? (
        <Nothing
          start={start}
          isFiltered={types.size < GRAPH_TYPES.length}
          onReset={() => setTypes(new Set(GRAPH_TYPES))}
        />
      ) : (
        <>
          {isList ? (
            <ConnectionList graph={graph} hasStart={start !== null} />
          ) : (
            <Canvas graph={graph} address={`${from}|${depth}|${[...types].join()}`} />
          )}
          <Summary graph={graph} hasStart={start !== null} isList={isList} />
        </>
      )}
    </div>
  );
}

function StartName({ start }: { start: ObjectRef }) {
  const title = useTitle(start);
  return (
    <>
      <ObjectMark target={start} />
      <span className="truncate">{title === null ? "Not available" : nameOf(title)}</span>
    </>
  );
}
function startOptions(current: string | null): CommandOption[] {
  const option = (type: GraphType, id: string, title: string, icon: () => React.ReactNode, hint: string) => ({
    id: `${type}:${id}`,
    title,
    hint,
    keywords: hint,
    icon: icon as unknown as Icon,
    selected: current === `${type}:${id}`,
    run: () => setQuery({ from: `${type}:${id}` }, {}),
  });
  return [
    {
      id: "all",
      title: "Everything linked",
      icon: Network,
      selected: current === null,
      run: () => setQuery({ from: null, depth: null }, {}),
    },
    ...store
      .all("projects")
      .filter((project) => !project.archivedAt)
      .map((project) =>
        option("project", project.id, project.name, () => <ProjectMark project={project} />, "Project"),
      ),
    ...store
      .all("documents")
      .filter((each) => !each.archivedAt)
      .map((each) =>
        option("document", each.id, nameOf(each.title), () => <DocumentIcon icon={each.icon} />, "Document"),
      ),
    ...issueOptions((id) => setQuery({ from: `issue:${id}` }, {})).map((issue) => ({
      ...issue,
      selected: current === `issue:${issue.id}`,
    })),
  ];
}

function TypesMenu({
  types,
  onChange,
}: {
  types: ReadonlySet<GraphType>;
  onChange: (next: ReadonlySet<GraphType>) => void;
}) {
  const [only] = types;
  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <Button size="sm" variant="secondary" className="font-normal">
          {types.size === GRAPH_TYPES.length
            ? "All types"
            : types.size === 1 && only
              ? OBJECT_LABEL[only].many
              : `${types.size} types`}
          <ChevronDown className="size-3 text-subtle" />
        </Button>
      </DashboardMenuTrigger>
      <DashboardMenuContent align="start" className="min-w-48">
        {GRAPH_TYPES.map((type) => (
          <DashboardMenuCheckboxItem
            key={type}
            checked={types.has(type)}
            // One has to remain, or there is nothing to show.
            disabled={types.size === 1 && types.has(type)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(isOn) => {
              const next = new Set(types);
              if (isOn) next.add(type);
              else next.delete(type);
              onChange(next);
            }}
          >
            {OBJECT_LABEL[type].many}
          </DashboardMenuCheckboxItem>
        ))}
        {types.size < GRAPH_TYPES.length && (
          <DashboardMenuCheckboxItem checked={false} onSelect={() => onChange(new Set(GRAPH_TYPES))}>
            Show all types
          </DashboardMenuCheckboxItem>
        )}
      </DashboardMenuContent>
    </DashboardMenu>
  );
}

function Nothing({
  start,
  isFiltered,
  onReset,
}: {
  start: ObjectRef | null;
  isFiltered: boolean;
  onReset: () => void;
}) {
  if (start)
    return (
      <EmptyState
        icon={<Network />}
        title="This object is not available"
        action={<Button onClick={() => setQuery({ from: null, depth: null })}>Show everything linked</Button>}
      >
        It was deleted or archived, or was closed too long ago to be in the graph.
      </EmptyState>
    );
  if (isFiltered)
    return (
      <EmptyState
        icon={<Network />}
        title="Nothing links these types directly"
        action={<Button onClick={onReset}>Show all types</Button>}
      >
        They can still be linked through a type that is not shown. Choose more types to see it.
      </EmptyState>
    );
  return (
    <EmptyState icon={<Network />} title="Nothing is linked yet">
      Mention an issue with # in a document or comment, or relate two issues. Both appear here with a line between them.
    </EmptyState>
  );
}

function Summary({ graph, hasStart, isList }: { graph: Graph; hasStart: boolean; isList: boolean }) {
  const { nodes, edges, total, absent } = graph;
  const isAlone = hasStart && nodes.length === 1;
  return (
    <p aria-live="polite" className="shrink-0 border-t border-line px-4 py-2 text-xs text-pretty text-muted">
      {total > nodes.length
        ? `Showing the ${nodes.length} ${hasStart ? "closest" : "best connected"} of ${total} objects. ${
            hasStart ? "Take fewer steps or types" : "Choose an object to start from, or fewer types,"
          } to see the others. `
        : isAlone
          ? "Nothing is linked to this yet. "
          : `${plural(nodes.length, "object")}, ${plural(edges.length, "connection")}. `}
      {absent > 0 &&
        `${plural(absent, "linked object")} ${absent === 1 ? "is" : "are"} missing: closed long ago, or deleted. `}
      {!isList && !isAlone && <span className="hidden text-subtle sm:inline">Arrow keys move, Enter opens.</span>}
    </p>
  );
}

/* ── The picture ── */

function Canvas({ graph, address }: { graph: Graph; address: string }) {
  const View = useLoaded(CANVAS);
  // The picture is arranged again only when objects or connections come or go, not when one of them changes.
  const shape = `${graph.nodes.map((node) => node.key).join()}|${graph.edges.map((edge) => edge.key).join()}`;
  const [placed, setPlaced] = useState<{ graph: Graph; address: string; positions: Positions } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the shape says when the graph differs
  useEffect(
    () => arrangeInSlices(graph.nodes, graph.edges, (positions) => setPlaced({ graph, address, positions })),
    [shape, address],
  );
  if (!View || !placed) return <Skeleton lines={5} className="max-w-md flex-1 p-6" />;
  return <View graph={placed.graph} positions={placed.positions} address={placed.address} />;
}

/* ── The same in words ── */

const FIRST_CONNECTIONS = 8;
function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): [K, T[]][] {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return [...groups];
}
function ConnectionList({ graph, hasStart }: { graph: Graph; hasStart: boolean }) {
  const shown = useDeferredValue(graph);
  const words = useMemo(() => connectionsOf(shown), [shown]);
  const remember = useScrollMemory("graph-list");
  const sections = useMemo(() => {
    const byDistance = groupBy(shown.nodes, (node) => (hasStart ? node.distance : 0));
    return byDistance.map(([distance, nodes]) => ({ distance, nodes }));
  }, [shown, hasStart]);
  return (
    <div ref={remember} className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto pb-8">
      {sections.map(({ distance, nodes }) => (
        <section key={distance}>
          {hasStart && (
            <h2 className="sticky top-0 z-[2] flex h-8 items-center gap-2 border-b border-line bg-surface px-4 text-xs font-medium text-muted">
              {distance === 0 ? "Start" : `${plural(distance, "step")} away`}
              {distance > 0 && <span className="font-normal tabular-nums text-subtle">{nodes.length}</span>}
            </h2>
          )}
          <ul>
            {nodes.map((node) => (
              <ConnectionLine key={node.key} node={node} connections={words.get(node.key) ?? []} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
function ConnectionLine({ node, connections }: { node: GraphNode; connections: { other: string; word: string }[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? connections : connections.slice(0, FIRST_CONNECTIONS);
  const groups = groupBy(shown, (connection) => connection.word);
  return (
    <li className="grid gap-x-6 gap-y-1 border-b border-line px-4 py-2 text-sm [contain-intrinsic-size:auto_52px] [content-visibility:auto] sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <span className="flex min-w-0 items-center gap-2 self-start">
        <GraphLink nodeKey={node.key} />
      </span>
      <dl className="flex min-w-0 flex-col gap-1">
        {groups.map(([word, others]) => (
          <div key={word} className="flex min-w-0 flex-col gap-x-3 gap-y-0.5 sm:flex-row">
            <dt className="w-24 shrink-0 text-xs leading-5 text-subtle">{word}</dt>
            <dd className="flex min-w-0 flex-1 flex-col gap-0.5 text-muted">
              {others.map(({ other }) => (
                <span key={other} className="flex min-w-0">
                  <GraphLink nodeKey={other} />
                </span>
              ))}
            </dd>
          </div>
        ))}
        {connections.length > shown.length && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="self-start text-xs text-muted underline decoration-line-strong underline-offset-3 hover:text-ink pointer-coarse:min-h-10"
          >
            Show {connections.length - shown.length} more
          </button>
        )}
      </dl>
    </li>
  );
}
function GraphLink({ nodeKey }: { nodeKey: string }) {
  const target = useMemo(() => parseRef(nodeKey) as ObjectRef, [nodeKey]);
  const title = useTitle(target);
  if (title !== null && !title.trim()) return <ObjectLink target={target}>Untitled</ObjectLink>;
  return <ObjectLink target={target} />;
}
