import type { Document, Project } from "@helix/contracts";

/** The documents of a workspace as an outline, and the rules for moving things around in it. */
export interface Branch {
  document: Document;
  children: Branch[];
}
export interface Shelf {
  /** A project's id, or "workspace". */
  key: string;
  projectId: string | null;
  branches: Branch[];
}
export type Row =
  | { kind: "shelf"; key: string; shelf: Shelf; isOpen: boolean; count: number }
  | {
      kind: "document";
      key: string;
      document: Document;
      /** 0 for a document directly in a project or the workspace. */
      depth: number;
      shelf: Shelf;
      siblings: readonly Branch[];
      /** Its place among them, from 0. */
      position: number;
      parentId: string | null;
      hasChildren: boolean;
      isOpen: boolean;
    };
const WORKSPACE = "workspace";
const shelfKey = (projectId: string | null) => projectId ?? WORKSPACE;

const inOrder = (a: Document, b: Document) =>
  a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Archived documents are left out. A document whose parent is gone stands on its own, so nothing can get lost. A nested
 * document belongs to where its outermost parent is.
 */
export function buildShelves(
  documents: readonly Document[],
  projects: readonly Pick<Project, "id" | "name" | "archivedAt">[],
): Shelf[] {
  const present = new Map(documents.filter((each) => !each.archivedAt).map((each) => [each.id, each]));
  const below = new Map<string | null, Document[]>();
  const add = (parentId: string | null, document: Document) => {
    const list = below.get(parentId);
    if (list) list.push(document);
    else below.set(parentId, [document]);
  };
  for (const document of present.values())
    add(document.parentId && present.has(document.parentId) ? document.parentId : null, document);

  const placed = new Set<string>();
  const grow = (document: Document): Branch => {
    placed.add(document.id);
    const children = (below.get(document.id) ?? []).filter((child) => !placed.has(child.id)).sort(inOrder);
    return { document, children: children.map(grow) };
  };
  const roots = [...(below.get(null) ?? [])].sort(inOrder).map(grow);
  // Two people moving documents into each other at once could leave a loop, which hangs from nothing.
  for (const document of present.values()) if (!placed.has(document.id)) roots.push(grow(document));

  const known = new Map(projects.map((project) => [project.id, project]));
  const shelves = new Map<string, Shelf>();
  for (const branch of roots) {
    const { projectId } = branch.document;
    const project = projectId && known.has(projectId) ? projectId : null;
    const shelf = shelves.get(shelfKey(project)) ?? { key: shelfKey(project), projectId: project, branches: [] };
    shelf.branches.push(branch);
    shelves.set(shelf.key, shelf);
  }
  const rank = (shelf: Shelf) => (shelf.projectId === null ? 0 : known.get(shelf.projectId)?.archivedAt ? 2 : 1);
  const nameOf = (shelf: Shelf) => known.get(shelf.projectId ?? "")?.name ?? "";
  return [...shelves.values()].sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b)));
}

const countOf = (branches: readonly Branch[]): number =>
  branches.reduce((sum, branch) => sum + 1 + countOf(branch.children), 0);

/** The lines that are visible. */
export function rowsOf(shelves: readonly Shelf[], isOpen: (key: string) => boolean): Row[] {
  const rows: Row[] = [];
  const walk = (shelf: Shelf, siblings: readonly Branch[], parentId: string | null, depth: number) => {
    siblings.forEach((branch, position) => {
      const { id } = branch.document;
      const hasChildren = branch.children.length > 0;
      const open = hasChildren && isOpen(id);
      rows.push({
        kind: "document",
        key: id,
        document: branch.document,
        depth,
        shelf,
        siblings,
        position,
        parentId,
        hasChildren,
        isOpen: open,
      });
      if (open) walk(shelf, branch.children, id, depth + 1);
    });
  };
  for (const shelf of shelves) {
    const open = isOpen(shelf.key);
    rows.push({ kind: "shelf", key: shelf.key, shelf, isOpen: open, count: countOf(shelf.branches) });
    if (open) walk(shelf, shelf.branches, null, 0);
  }
  return rows;
}

/** Documents whose title contains every word, with the documents they are in. */
export function filterShelves(shelves: readonly Shelf[], query: string): Shelf[] {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (wanted.length === 0) return [...shelves];
  const matches = (document: Document) => {
    const title = document.title.toLowerCase();
    return wanted.every((word) => title.includes(word));
  };
  const prune = (branches: readonly Branch[]): Branch[] =>
    branches.flatMap((branch) => {
      const children = prune(branch.children);
      return children.length > 0 || matches(branch.document) ? [{ ...branch, children }] : [];
    });
  return shelves
    .map((shelf) => ({ ...shelf, branches: prune(shelf.branches) }))
    .filter((shelf) => shelf.branches.length > 0);
}

export function findBranch(
  shelves: readonly Shelf[],
  id: string,
): { branch: Branch; path: Branch[]; shelf: Shelf } | null {
  const search = (branches: readonly Branch[], path: Branch[]): Branch[] | null => {
    for (const branch of branches) {
      const here = [...path, branch];
      if (branch.document.id === id) return here;
      const found = search(branch.children, here);
      if (found) return found;
    }
    return null;
  };
  for (const shelf of shelves) {
    const path = search(shelf.branches, []);
    const branch = path?.at(-1);
    if (path && branch) return { branch, path: path.slice(0, -1), shelf };
  }
  return null;
}
export const idsIn = (branch: Branch): string[] => [branch.document.id, ...branch.children.flatMap(idsIn)];

/* ── Moving ── */

export interface Place {
  projectId: string | null;
  parentId: string | null;
  /** Among the documents already there, not counting the one that moves. */
  index: number;
}
export type Zone = "before" | "inside" | "after";

/**
 * Where a document dropped on a row goes. `depth` is how far to the right the pointer is: below the last document of a
 * list, further left means further out.
 */
export function dropPlace(
  rows: readonly Row[],
  at: number,
  zone: Zone,
  depth: number,
  moving: ReadonlySet<string>,
): Place | null {
  const row = rows[at];
  if (!row) return null;
  if (row.kind === "shelf") {
    // The gap above a heading belongs to the end of the list before it.
    const above = zone === "before" ? rows[at - 1] : undefined;
    if (above) return above.kind === "shelf" ? end(above.shelf) : dropPlace(rows, at - 1, "after", depth, moving);
    return { projectId: row.shelf.projectId, parentId: null, index: 0 };
  }
  if (moving.has(row.key)) return null;
  const { projectId } = row.shelf;
  const beside = (target: Extract<Row, { kind: "document" }>, step: 0 | 1): Place => ({
    projectId,
    parentId: target.parentId,
    index: without(target.siblings.slice(0, target.position + step), moving).length,
  });
  if (zone === "before") return beside(row, 0);
  if (zone === "inside") {
    const inside = findBranch([row.shelf], row.key)?.branch.children ?? [];
    return { projectId, parentId: row.key, index: without(inside, moving).length };
  }
  if (row.isOpen) return { projectId, parentId: row.key, index: 0 };
  let target = row;
  while (target.depth > Math.max(0, depth) && target.position === target.siblings.length - 1 && target.parentId) {
    const { parentId } = target;
    const parent = rows.find((each) => each.kind === "document" && each.key === parentId);
    if (parent?.kind !== "document") break;
    target = parent;
  }
  return beside(target, 1);
}
const without = (branches: readonly Branch[], moving: ReadonlySet<string>) =>
  branches.filter((branch) => !moving.has(branch.document.id));
const end = (shelf: Shelf): Place => ({ projectId: shelf.projectId, parentId: null, index: shelf.branches.length });

export type Direction = "up" | "down" | "in" | "out";
/** The same moves from the keyboard. Null when there is nowhere to go in that direction. */
export function stepPlace(shelves: readonly Shelf[], id: string, direction: Direction): Place | null {
  const found = findBranch(shelves, id);
  if (!found) return null;
  const { path, shelf } = found;
  const { projectId } = shelf;
  const parent = path.at(-1);
  const siblings = parent?.children ?? shelf.branches;
  const position = siblings.findIndex((branch) => branch.document.id === id);
  const parentId = parent?.document.id ?? null;
  if (direction === "up") return position > 0 ? { projectId, parentId, index: position - 1 } : null;
  if (direction === "down") return position < siblings.length - 1 ? { projectId, parentId, index: position + 1 } : null;
  if (direction === "in") {
    const above = siblings[position - 1];
    return above ? { projectId, parentId: above.document.id, index: above.children.length } : null;
  }
  if (!parent) return null;
  const outer = path.at(-2);
  const around = outer?.children ?? shelf.branches;
  return { projectId, parentId: outer?.document.id ?? null, index: around.indexOf(parent) + 1 };
}

export interface Edit {
  id: string;
  patch: Partial<Pick<Document, "parentId" | "projectId" | "sortOrder">>;
}
const SPACING = 1024;

/**
 * The rows to write for a move: normally one. Neighbours get new positions only when there is no room between them,
 * and nested documents follow their parent into another project.
 */
export function planMove(shelves: readonly Shelf[], id: string, place: Place): Edit[] {
  const found = findBranch(shelves, id);
  if (!found) return [];
  const { branch } = found;
  const moving = new Set(idsIn(branch));
  if (place.parentId && moving.has(place.parentId)) return [];
  const target = shelves.find((shelf) => shelf.projectId === place.projectId);
  const all = place.parentId ? (findBranch(shelves, place.parentId)?.branch.children ?? []) : (target?.branches ?? []);
  const siblings = all.filter((each) => each !== branch && each.document.id !== id).map((each) => each.document);
  const index = Math.max(0, Math.min(place.index, siblings.length));
  const before = siblings[index - 1]?.sortOrder;
  const after = siblings[index]?.sortOrder;

  const { document } = branch;
  const patch: Edit["patch"] = {};
  if (document.parentId !== place.parentId) patch.parentId = place.parentId;
  if (document.projectId !== place.projectId) patch.projectId = place.projectId;
  const stays =
    !("parentId" in patch) && !("projectId" in patch) && all.findIndex((each) => each.document.id === id) === index;
  const edits: Edit[] = [];
  if (!stays) {
    patch.sortOrder = between(before, after);
    if (before !== undefined && after !== undefined && !(before < patch.sortOrder && patch.sortOrder < after)) {
      const order = [...siblings.slice(0, index), document, ...siblings.slice(index)];
      patch.sortOrder = (index + 1) * SPACING;
      order.forEach((each, i) => {
        if (each !== document && each.sortOrder !== (i + 1) * SPACING)
          edits.push({ id: each.id, patch: { sortOrder: (i + 1) * SPACING } });
      });
    }
  }
  if (Object.keys(patch).length > 0) edits.unshift({ id, patch });
  const follow = (children: readonly Branch[]) => {
    for (const child of children) {
      if (child.document.projectId !== place.projectId)
        edits.push({ id: child.document.id, patch: { projectId: place.projectId } });
      follow(child.children);
    }
  };
  follow(branch.children);
  return edits;
}
function between(before: number | undefined, after: number | undefined): number {
  if (before !== undefined && after !== undefined) return (before + after) / 2;
  if (before !== undefined) return before + SPACING;
  if (after !== undefined) return after - SPACING;
  return 0;
}
/** Below everything that is already there. */
export function orderAtEnd(shelves: readonly Shelf[], projectId: string | null, parentId: string | null): number {
  const siblings = parentId
    ? findBranch(shelves, parentId)?.branch.children
    : shelves.find((shelf) => shelf.projectId === projectId)?.branches;
  return between(siblings?.at(-1)?.document.sortOrder, undefined);
}
