import type { ObjectRef } from "@helix/contracts";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  BookText,
  Copy,
  FilePlus2,
  History,
  IndentDecrease,
  IndentIncrease,
  Network,
  Pencil,
  Printer,
  Share2,
  Smile,
} from "lucide-react";
import { linkObjects } from "@/actions/issues.ts";
import { issueOptions } from "@/commands/core.tsx";
import {
  type Command,
  type CommandContext,
  type CommandOption,
  type Icon,
  onlyType,
  registerCommands,
  useCommandBar,
} from "@/commands/registry.ts";
import { ProjectMark } from "@/components/ui/basics.tsx";
import { iCan } from "@/data/access.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { navigate } from "@/nav/router.ts";
import {
  archiveDocument,
  currentShelves,
  currentText,
  duplicateDocument,
  moveDocument,
  nameOf,
  openNewDocument,
  renameDocument,
  restoreDocument,
} from "./documents.ts";
import { isGraphType } from "./graph-model.ts";
import { DocumentIcon, iconOptions } from "./icons.tsx";
import { type Branch, type Direction, findBranch, idsIn, type Place, stepPlace } from "./tree.ts";

const documentOf = (context: CommandContext) =>
  onlyType("document")(context) && context.targets.length === 1
    ? store.get("documents", context.targets[0]?.id)
    : undefined;
const editable = (context: CommandContext) => {
  const document = documentOf(context);
  return document && !document.archivedAt && iCan("documents.write") ? document : undefined;
};
const idOf = (context: CommandContext) => documentOf(context)?.id as string;
const isPage = (context: CommandContext) => context.path === `/knowledge/${idOf(context)}`;
/** Moving with the arrow keys needs the list to have the focus. From the command bar it works anywhere. */
const inTree = () => useCommandBar.getState().open || Boolean(document.activeElement?.closest("[data-document-tree]"));

/** Every place a document can be put: the workspace, a project, or inside another document. */
function placeOptions(choose: (place: Place) => void, moving: string | null): CommandOption[] {
  const shelves = currentShelves();
  const branch = moving ? findBranch(shelves, moving)?.branch : undefined;
  const excluded = new Set(branch ? idsIn(branch) : []);
  const inside = (branches: readonly Branch[], projectId: string | null, path: string): CommandOption[] =>
    branches.flatMap((each) => {
      const { id, title, icon } = each.document;
      if (excluded.has(id)) return [];
      return [
        {
          id,
          title: nameOf(currentText(id)?.title ?? title),
          hint: path,
          keywords: path,
          icon: (() => <DocumentIcon icon={icon} />) as unknown as Icon,
          run: () => choose({ projectId, parentId: id, index: Number.POSITIVE_INFINITY }),
        },
        ...inside(each.children, projectId, nameOf(title)),
      ];
    });
  const top = (projectId: string | null): Place => ({ projectId, parentId: null, index: Number.POSITIVE_INFINITY });
  const projects = store
    .all("projects")
    .filter((project) => !project.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
  const names = new Map(projects.map((project) => [project.id, project.name]));
  return [
    { id: "workspace", title: "Workspace", hint: "All projects", icon: BookText, run: () => choose(top(null)) },
    ...projects.map((project) => ({
      id: project.id,
      title: project.name,
      hint: "Project",
      icon: (() => <ProjectMark project={project} />) as unknown as Icon,
      run: () => choose(top(project.id)),
    })),
    ...shelves.flatMap((shelf) =>
      inside(shelf.branches, shelf.projectId, names.get(shelf.projectId ?? "") ?? "Workspace"),
    ),
  ];
}
export const moveOptions = (id: string) => placeOptions((place) => moveDocument(id, place, true), id);
export const newDocumentOptions = () =>
  placeOptions(({ projectId, parentId }) => openNewDocument({ projectId, parentId }), null);

const canStep = (document: { id: string } | undefined, direction: Direction) =>
  Boolean(document && stepPlace(currentShelves(), document.id, direction));
function step(id: string, direction: Direction): void {
  const place = stepPlace(currentShelves(), id, direction);
  if (place) moveDocument(id, place);
}
const STEPS: [Direction, string, string, Icon][] = [
  ["up", "Move document up", "shift+up", ArrowUp],
  ["down", "Move document down", "shift+down", ArrowDown],
  ["in", "Move document into the one above", "shift+right", IndentIncrease],
  ["out", "Move document out one level", "shift+left", IndentDecrease],
];

/**
 * The same keys again, for as long as the tree has the focus. A list beside it also uses Shift with the arrows, and of
 * two commands with one key the later wins.
 */
export const TREE_MOVES: Command[] = STEPS.map(([direction, title, shortcut]) => ({
  id: `document.tree.${direction}`,
  title,
  group: "Document",
  shortcut,
  hidden: true,
  repeat: true,
  when: (context) => canStep(editable(context), direction),
  run: (context) => step(idOf(context), direction),
}));

export const graphHref = (from: ObjectRef) => `/knowledge?tab=graph&from=${encodeURIComponent(refKey(from))}`;

const DOCUMENT_COMMANDS: Command[] = [
  {
    id: "document.rename",
    title: "Rename document",
    group: "Document",
    icon: Pencil,
    shortcut: "e",
    menu: true,
    keywords: "title edit",
    when: (context) => Boolean(editable(context)),
    input: {
      placeholder: "Document title",
      initial: (context) => currentText(idOf(context))?.title ?? documentOf(context)?.title ?? "",
      submit: (title, context) => renameDocument(idOf(context), title),
    },
  },
  {
    id: "document.child",
    title: "New document inside",
    group: "Document",
    icon: FilePlus2,
    menu: true,
    keywords: "new sub page nested",
    when: (context) => Boolean(editable(context)),
    run: (context) => openNewDocument({ parentId: idOf(context) }),
  },
  {
    id: "document.move",
    title: "Move document to",
    group: "Document",
    icon: ArrowRightLeft,
    shortcut: "shift+p",
    menu: true,
    keywords: "project nest parent folder",
    when: (context) => Boolean(editable(context)),
    options: (context) => moveOptions(idOf(context)),
  },
  ...STEPS.map(
    ([direction, title, shortcut, icon]): Command => ({
      id: `document.${direction}`,
      title,
      group: "Document",
      icon,
      shortcut,
      repeat: true,
      keywords: "reorder order list nest",
      when: (context) => context.path.startsWith("/knowledge") && inTree() && canStep(editable(context), direction),
      run: (context) => step(idOf(context), direction),
    }),
  ),
  {
    id: "document.icon",
    title: "Change icon",
    group: "Document",
    icon: Smile,
    menu: true,
    keywords: "symbol picture",
    when: (context) => Boolean(editable(context)),
    options: (context) => {
      const document = documentOf(context);
      return document ? iconOptions(document) : [];
    },
  },
  {
    id: "document.duplicate",
    title: "Duplicate document",
    group: "Document",
    icon: Copy,
    menu: true,
    keywords: "copy template",
    when: (context) => Boolean(documentOf(context)) && iCan("documents.write"),
    run: (context) => void duplicateDocument(idOf(context)),
  },
  {
    id: "document.relate",
    title: "Relate to issue",
    group: "Document",
    icon: Share2,
    menu: true,
    keywords: "link connect",
    when: (context) => Boolean(documentOf(context)) && iCan("issues.write"),
    options: (context) => {
      const source: ObjectRef = { type: "document", id: idOf(context) };
      return issueOptions((id) => linkObjects(source, { type: "issue", id }, "relates"));
    },
  },
  {
    id: "document.versions",
    title: "Version history",
    group: "Document",
    icon: History,
    menu: true,
    keywords: "history restore changes compare",
    when: (context) => Boolean(documentOf(context)),
    run: (context) => navigate(`/knowledge/${idOf(context)}?versions=1`),
  },
  {
    id: "document.print",
    title: "Print document",
    group: "Document",
    icon: Printer,
    keywords: "pdf paper export",
    when: (context) => Boolean(documentOf(context)) && isPage(context),
    // The command bar has to be gone first.
    run: () => setTimeout(() => window.print(), 50),
  },
  {
    id: "document.archive",
    title: "Archive document",
    group: "Document",
    icon: Archive,
    menu: true,
    keywords: "delete remove hide",
    when: (context) => Boolean(editable(context)),
    run: (context) => archiveDocument(idOf(context)),
  },
  {
    id: "document.restore",
    title: "Restore document",
    group: "Document",
    icon: ArchiveRestore,
    menu: true,
    keywords: "unarchive bring back",
    when: (context) => Boolean(documentOf(context)?.archivedAt) && iCan("documents.write"),
    run: (context) => restoreDocument(idOf(context)),
  },
  {
    id: "object.graph",
    title: "Show in graph",
    group: "View",
    icon: Network,
    shortcut: "shift+g",
    menu: true,
    keywords: "links connections map",
    when: ({ targets: [first, ...others] }) => Boolean(first && others.length === 0 && isGraphType(first.type)),
    run: ({ targets: [first] }) => first && navigate(graphHref(first)),
  },
];
// Not tied to the Knowledge screen: a document can be renamed or moved wherever it is mentioned.
registerCommands(DOCUMENT_COMMANDS);
