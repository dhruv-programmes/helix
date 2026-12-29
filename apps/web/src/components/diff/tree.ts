import type { ChangedFile } from "@helix/contracts";

export interface Folder {
  type: "folder";
  /** Full path, which identifies it. */
  path: string;
  /** What to show: "src/checkout" when a folder holds nothing but another folder. */
  name: string;
  depth: number;
}
export interface Leaf {
  type: "file";
  path: string;
  name: string;
  depth: number;
  file: ChangedFile;
}
export type Entry = Folder | Leaf;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

interface Node {
  folders: Map<string, Node>;
  files: ChangedFile[];
}

/** Folders before files, each in alphabetical order, as in every editor. */
export function sortFiles(files: readonly ChangedFile[]): ChangedFile[] {
  return [...files].sort((a, b) => {
    const [x, y] = [a.path.split("/"), b.path.split("/")];
    for (let i = 0; ; i++) {
      const [lastX, lastY] = [i === x.length - 1, i === y.length - 1];
      if (lastX !== lastY) return lastX ? 1 : -1;
      const order = (x[i] ?? "").localeCompare(y[i] ?? "", "en", { numeric: true });
      if (order !== 0 || lastX) return order;
    }
  });
}

/** Every word of the filter has to be somewhere in the path. */
export function matchesName(file: Pick<ChangedFile, "path" | "oldPath">, filter: string): boolean {
  const text = `${file.path} ${file.oldPath ?? ""}`.toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** The visible lines of the file list, in the order the files are shown. */
export function listEntries(
  files: readonly ChangedFile[],
  { asTree, closed }: { asTree: boolean; closed: ReadonlySet<string> },
): Entry[] {
  if (!asTree) return files.map((file) => ({ type: "file", path: file.path, name: nameOf(file.path), depth: 0, file }));
  const root: Node = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      const next = node.folders.get(part) ?? { folders: new Map(), files: [] };
      node.folders.set(part, next);
      node = next;
    }
    node.files.push(file);
  }
  const entries: Entry[] = [];
  const visit = (node: Node, path: string, depth: number) => {
    for (const [part, first] of node.folders) {
      let folder = first;
      let name = part;
      while (folder.files.length === 0 && folder.folders.size === 1) {
        const [[inner, next]] = [...folder.folders] as [[string, Node]];
        name += `/${inner}`;
        folder = next;
      }
      const full = path + name;
      entries.push({ type: "folder", path: full, name, depth });
      if (!closed.has(full)) visit(folder, `${full}/`, depth + 1);
    }
    for (const file of node.files)
      entries.push({ type: "file", path: file.path, name: nameOf(file.path), depth, file });
  };
  visit(root, "", 0);
  return entries;
}
