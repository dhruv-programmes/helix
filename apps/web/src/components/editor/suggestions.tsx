import type { ObjectRef, ObjectType } from "@helix/contracts";
import { PluginKey } from "@tiptap/pm/state";
import { type Editor, Extension } from "@tiptap/react";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Paperclip,
  Quote,
  Table,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import type { Icon } from "@/commands/registry.ts";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { OBJECT_LABEL, refKey, titleOf } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { finishIndexing, index } from "@/search/local.ts";

/** "/" inserts a block, "@" mentions a person or an agent, "#" links any object. */
interface Item {
  key: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  run: (editor: Editor, range: { from: number; to: number }) => void;
}
interface Popup {
  items: Item[];
  active: number;
  choose: (item: Item) => void;
  element: HTMLElement;
  label: string;
}
const usePopup = create<{ popup: Popup | null }>()(() => ({ popup: null }));

export function SuggestionPopup() {
  const popup = usePopup((state) => state.popup);
  const list = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the active item
  useLayoutEffect(() => {
    list.current?.querySelector("[data-active=true]")?.scrollIntoView({ block: "nearest" });
  }, [popup?.active]);
  if (!popup || popup.items.length === 0) return null;
  return createPortal(
    <div
      ref={list}
      role="listbox"
      aria-label={popup.label}
      className="hx-scroll max-h-72 w-72 overflow-y-auto rounded-[10px] bg-raised p-1 shadow-layer"
    >
      {popup.items.map((item, i) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the editor keeps the focus and handles the keys
        // biome-ignore lint/a11y/useFocusableInteractive: the editor keeps the focus
        <div
          key={item.key}
          role="option"
          aria-selected={i === popup.active}
          data-active={i === popup.active}
          onPointerMove={() => i !== popup.active && usePopup.setState({ popup: { ...popup, active: i } })}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => popup.choose(item)}
          className="flex h-[30px] cursor-pointer items-center gap-2 rounded-md px-2 text-sm data-[active=true]:bg-active [&_svg]:size-3.5 [&_svg]:shrink-0"
        >
          {item.icon}
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {item.hint && <span className="shrink-0 text-2xs text-subtle">{item.hint}</span>}
        </div>
      ))}
    </div>,
    popup.element,
  );
}

function suggestionFor(
  editor: Editor,
  char: string,
  label: string,
  items: (query: string) => Item[],
  startOfLine = false,
) {
  return Suggestion<Item, Item>({
    editor,
    char,
    startOfLine,
    pluginKey: new PluginKey(`suggest-${label}`),
    allow: ({ state }) => !state.selection.$from.parent.type.spec.code,
    items: ({ query }) => items(query),
    command: ({ editor: target, range, props }) => props.run(target, range),
    render: () => {
      let unmount: (() => void) | null = null;
      const show = (props: SuggestionProps<Item, Item>, element: HTMLElement, active: number) =>
        usePopup.setState({
          popup: {
            items: props.items,
            active: Math.min(active, Math.max(0, props.items.length - 1)),
            choose: (item) => props.command(item),
            element,
            label,
          },
        });
      const close = () => {
        unmount?.();
        unmount = null;
        usePopup.setState({ popup: null });
      };
      return {
        onStart: (props) => {
          const element = document.createElement("div");
          element.style.zIndex = "60";
          unmount = props.mount(element);
          show(props, element, 0);
        },
        onUpdate: (props) => {
          const { popup } = usePopup.getState();
          if (popup) show(props, popup.element, 0);
        },
        onKeyDown: ({ event }) => {
          const { popup } = usePopup.getState();
          if (!popup || popup.items.length === 0) return false;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step !== 0) {
            usePopup.setState({
              popup: { ...popup, active: (popup.active + step + popup.items.length) % popup.items.length },
            });
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const item = popup.items[popup.active];
            if (item) popup.choose(item);
            return true;
          }
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
            return true;
          }
          return false;
        },
        onExit: close,
      };
    },
  });
}

const insertReference = (ref: ObjectRef, label: string) => (editor: Editor, range: { from: number; to: number }) =>
  editor
    .chain()
    .focus()
    .insertContentAt(range, [
      { type: "reference", attrs: { ...ref, label } },
      { type: "text", text: " " },
    ])
    .run();

function people(query: string): Item[] {
  const wanted = query.toLowerCase();
  const matches = (name: string) =>
    name
      .toLowerCase()
      .split(/\s+/)
      .some((word) => word.startsWith(wanted));
  const users = store.all("users").filter((user) => user.active && matches(user.name));
  const agents = store.all("agents").filter((agent) => matches(agent.name));
  return [
    ...users.map((user) => ({ ref: { type: "user" as const, id: user.id }, name: user.name })),
    ...agents.map((agent) => ({ ref: { type: "agent" as const, id: agent.id }, name: agent.name })),
  ]
    .slice(0, 8)
    .map(({ ref, name }) => ({
      key: refKey(ref),
      title: name,
      ...(ref.type === "agent" ? { hint: "Agent" } : {}),
      icon: <ObjectMark target={ref} />,
      run: insertReference(ref, `@${name}`),
    }));
}

const LINKABLE: ObjectType[] = ["issue", "document", "feedback", "project", "execution", "pull_request", "customer"];
function objects(query: string): Item[] {
  finishIndexing();
  const refs: ObjectRef[] = query
    ? index.search(query, { types: LINKABLE, limit: 8 }).map((result) => ({ type: result.doc.type, id: result.doc.id }))
    : [...store.all("issues")]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 8)
        .map((issue) => ({ type: "issue", id: issue.id }));
  return refs.map((ref) => {
    const identifier = ref.type === "issue" ? store.get("issues", ref.id)?.identifier : undefined;
    const title = titleOf(ref) ?? OBJECT_LABEL[ref.type].one;
    return {
      key: refKey(ref),
      title,
      hint: identifier ?? OBJECT_LABEL[ref.type].one,
      icon: <ObjectMark target={ref} />,
      run: insertReference(ref, identifier ?? title),
    };
  });
}

const BLOCKS: { title: string; words: string; icon: Icon; run: (editor: Editor) => void }[] = [
  {
    title: "Heading 1",
    words: "title h1",
    icon: Heading1,
    run: (e) => e.chain().focus().setHeading({ level: 1 }).run(),
  },
  { title: "Heading 2", words: "h2", icon: Heading2, run: (e) => e.chain().focus().setHeading({ level: 2 }).run() },
  { title: "Heading 3", words: "h3", icon: Heading3, run: (e) => e.chain().focus().setHeading({ level: 3 }).run() },
  {
    title: "Task list",
    words: "todo checkbox check",
    icon: ListChecks,
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    title: "Bulleted list",
    words: "unordered points",
    icon: List,
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    title: "Numbered list",
    words: "ordered steps",
    icon: ListOrdered,
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  { title: "Code block", words: "snippet pre", icon: Code, run: (e) => e.chain().focus().setCodeBlock().run() },
  { title: "Quote", words: "blockquote", icon: Quote, run: (e) => e.chain().focus().setBlockquote().run() },
  {
    title: "Table",
    words: "grid columns rows",
    icon: Table,
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    title: "Divider",
    words: "line rule separator",
    icon: Minus,
    run: (e) => e.chain().focus().setHorizontalRule().run(),
  },
];

export const Suggestions = Extension.create<{ pickFiles: (() => void) | null }>({
  name: "suggestions",
  addOptions: () => ({ pickFiles: null }),
  addProseMirrorPlugins() {
    const { pickFiles } = this.options;
    const blocks = (query: string): Item[] => {
      const wanted = query.toLowerCase();
      const all = [
        ...BLOCKS,
        ...(pickFiles
          ? [
              {
                title: "Image or file",
                words: "picture screenshot photo attach attachment upload document",
                icon: Paperclip,
                run: () => pickFiles(),
              },
            ]
          : []),
      ];
      return all
        .filter((block) =>
          `${block.title} ${block.words}`
            .toLowerCase()
            .split(" ")
            .some((word) => word.startsWith(wanted)),
        )
        .map((block) => ({
          key: block.title,
          title: block.title,
          icon: <block.icon />,
          run: (editor, range) => {
            editor.chain().focus().deleteRange(range).run();
            block.run(editor);
          },
        }));
    };
    return [
      suggestionFor(this.editor, "/", "Insert a block", blocks),
      suggestionFor(this.editor, "@", "Mention someone", people),
      suggestionFor(this.editor, "#", "Link something", objects),
    ];
  },
});
