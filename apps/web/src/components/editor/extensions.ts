import {
  type FileLink,
  fileLinks,
  formatFile,
  formatReference,
  type ObjectRef,
  type ObjectType,
} from "@helix/contracts";
import { mergeAttributes, Node } from "@tiptap/react";
import { sizeIn } from "@/lib/files.ts";

/** An object mentioned in text: "[@Maya](helix:user/usr_…)" in Markdown, one unit in the editor. */
export const Reference = Node.create({
  name: "reference",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ type: { default: "issue" }, id: { default: "" }, label: { default: "" } }),
  parseHTML: () => [
    {
      tag: "span[data-reference]",
      getAttrs: (element) => {
        const [type, id] = (element.dataset.reference ?? "").split(":");
        return type && id ? { type, id, label: element.textContent } : false;
      },
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => {
    const { type, id, label } = node.attrs;
    const key = `${type}:${id}`;
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-reference": key, "data-obj": key, class: "hx-mention" }),
      label,
    ];
  },
  renderText: ({ node }) => node.attrs.label,
  markdownTokenName: "reference",
  markdownTokenizer: {
    name: "reference",
    level: "inline",
    start: (source) => source.search(/\[[^\]\n]+\]\(helix:/),
    tokenize: (source) => {
      const match = /^\[([^\]\n]{1,300})\]\(helix:([a-z_]+)\/([a-z]{3}_[0-9a-z]{22})\)/.exec(source);
      return match
        ? { type: "reference", raw: match[0], label: match[1], refType: match[2], refId: match[3] }
        : undefined;
    },
  },
  parseMarkdown: (token, helpers) =>
    helpers.createNode("reference", { type: token.refType, id: token.refId, label: token.label }),
  renderMarkdown: (node) =>
    formatReference(
      { type: node.attrs?.type as ObjectType, id: node.attrs?.id as string } satisfies ObjectRef,
      String(node.attrs?.label ?? ""),
    ),
});

/** Pictures stored in this HELIX. Anything else pasted as an image is left out, as in the Markdown view. */
export const Picture = Node.create({
  name: "image",
  group: "inline",
  inline: true,
  draggable: true,
  addAttributes: () => ({
    src: { default: "" },
    alt: { default: "" },
    note: {
      default: "",
      parseHTML: (element) => element.dataset.note ?? "",
      renderHTML: ({ note }) => (note ? { "data-note": note, ...sizeIn(note) } : {}),
    },
  }),
  parseHTML: () => [
    {
      tag: "img[src]",
      getAttrs: (element) => (element.getAttribute("src")?.startsWith("/api/v1/files/") ? null : false),
    },
  ],
  renderHTML: ({ HTMLAttributes }) => [
    "img",
    mergeAttributes(HTMLAttributes, { class: "max-h-[420px] max-w-full rounded-lg shadow-control" }),
  ],
  markdownTokenName: "image",
  parseMarkdown: (token, helpers) =>
    String(token.href).startsWith("/api/v1/files/")
      ? helpers.createNode("image", { src: token.href, alt: token.text, note: token.title ?? "" })
      : helpers.createTextNode(String(token.raw ?? "")),
  renderMarkdown: ({ attrs = {} }) => {
    const id = String(attrs.src).split("/").at(-1) ?? "";
    return formatFile({ id, name: String(attrs.alt ?? ""), isImage: true, note: String(attrs.note ?? "") });
  },
});

const PAPERCLIP =
  "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551";
const FILE = /^\[[^\]\n]*\]\(\/api\/v1\/files\/[^)\n]*\)/;
/** Any other file, as one unit with its name: "[trace.har](/api/v1/files/att_… "2 MB")" in Markdown. */
export const FileChip = Node.create({
  name: "fileLink",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addAttributes: () => ({ id: { default: "" }, name: { default: "" }, note: { default: "" } }),
  parseHTML: () => [
    {
      tag: "span[data-file]",
      getAttrs: ({ dataset: { file, note }, textContent }) => (file ? { id: file, name: textContent, note } : false),
    },
  ],
  renderHTML: ({ node: { attrs } }) => [
    "span",
    { "data-file": attrs.id, "data-note": attrs.note, title: attrs.note, class: "hx-file" },
    [
      "http://www.w3.org/2000/svg svg",
      { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round" },
      ["http://www.w3.org/2000/svg path", { d: PAPERCLIP }],
    ],
    ["span", {}, attrs.name],
  ],
  renderText: ({ node }) => node.attrs.name,
  markdownTokenName: "fileLink",
  markdownTokenizer: {
    name: "fileLink",
    level: "inline",
    start: (source) => source.search(/\[[^\]\n]*\]\(\/api\/v1\/files\//),
    tokenize: (source) => {
      const raw = FILE.exec(source)?.[0];
      const [file] = raw ? fileLinks(raw) : [];
      return raw && file ? { type: "fileLink", raw, file } : undefined;
    },
  },
  parseMarkdown: (token, helpers) => {
    const { id, name, note } = token.file as FileLink;
    return helpers.createNode("fileLink", { id, name, note });
  },
  renderMarkdown: ({ attrs = {} }) =>
    formatFile({ id: String(attrs.id), name: String(attrs.name), isImage: false, note: String(attrs.note ?? "") }),
});
