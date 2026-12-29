import { parseQuery } from "@helix/search";
import { createHighlighter } from "shiki";
import { escapeHtml } from "./text.mjs";

/**
 * Colours code while the site is built, so a page carries no highlighter. Each kind of token becomes a class, and
 * site.css has its colour for light and for dark. The number in the theme below only says which class that is.
 */
const KINDS = {
  comment: ["comment", "punctuation.definition.comment"],
  punctuation: ["punctuation", "meta.brace", "meta.delimiter", "keyword.operator"],
  keyword: ["keyword", "storage", "keyword.control", "keyword.operator.expression", "keyword.operator.new"],
  string: ["string", "punctuation.definition.string", "markup.inline.raw"],
  constant: ["constant", "variable.other.constant", "constant.numeric", "support.constant"],
  function: ["entity.name.function", "support.function", "entity.name.command", "meta.function-call entity.name"],
  name: [
    "entity.name.tag",
    "support.type.property-name",
    "punctuation.support.type.property-name",
    "variable.other.assignment",
    "entity.other.attribute-name",
    "meta.object-literal.key",
    "variable.other.property",
    "keyword.other.definition.ini",
  ],
  // Words after a command are text of their own. As strings they would paint a whole terminal green.
  plain: ["string.unquoted.argument", "string.unquoted.plain"],
  type: ["entity.name.type", "support.type", "support.class", "entity.name.section"],
};
const kinds = Object.keys(KINDS);
const colour = (i) => `#0000${(i + 1).toString(16).padStart(2, "0")}`;
const kindOf = new Map(kinds.map((kind, i) => [colour(i), kind]));

const ALIASES = {
  env: "ini",
  dotenv: "ini",
  sh: "bash",
  js: "javascript",
  ts: "typescript",
  yml: "yaml",
  caddy: "nginx",
};
const NAMES = {
  bash: "Shell",
  powershell: "PowerShell",
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  html: "HTML",
  javascript: "JavaScript",
  typescript: "TypeScript",
  ini: "Settings",
  nginx: "nginx",
  http: "HTTP",
  sql: "SQL",
  diff: "Diff",
  query: "Filter",
};
const highlighter = await createHighlighter({
  themes: [
    {
      name: "helix",
      type: "light",
      colors: { "editor.foreground": "#000000", "editor.background": "#ffffff" },
      tokenColors: kinds.map((kind, i) => ({ scope: KINDS[kind], settings: { foreground: colour(i) } })),
    },
  ],
  langs: Object.keys(NAMES).filter((name) => name !== "query"),
});

const languageOf = (name = "") => ALIASES[name] ?? name;
/** What a reader calls it, or an empty text when a label would say nothing. */
export const languageName = (name) => (name === "caddy" ? "Caddy" : (NAMES[languageOf(name)] ?? ""));

const wrap = (kind, text) => (kind ? `<span class="t-${kind}">${escapeHtml(text)}</span>` : escapeHtml(text));

/** Filters are read by HELIX's own parser, so the documentation shows exactly the parts the product sees. */
function query(line) {
  let at = 0;
  let html = "";
  const kind = { field: "name", value: "string", operator: "punctuation", text: null };
  for (const token of parseQuery(line).tokens) {
    html += escapeHtml(line.slice(at, token.start)) + wrap(kind[token.kind], line.slice(token.start, token.end));
    at = token.end;
  }
  return html + escapeHtml(line.slice(at));
}

/** The lines of a piece of code as HTML. */
export function highlight(code, name) {
  const lang = languageOf(name);
  if (lang === "query") return code.split("\n").map(query);
  if (!highlighter.getLoadedLanguages().includes(lang)) return code.split("\n").map(escapeHtml);
  return highlighter
    .codeToTokensBase(code, { lang, theme: "helix" })
    .map((line) => line.map(({ content, color }) => wrap(kindOf.get(color?.toLowerCase()), content)).join(""));
}
