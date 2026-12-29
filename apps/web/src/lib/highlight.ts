import type { HighlighterCore, ThemedToken } from "shiki/core";

/**
 * Syntax colours for diffs, code blocks and logs. The highlighter and each language load when first needed, and
 * nothing waits for them: code is readable without colour and gains it a moment later.
 */
const LANGUAGES: Record<string, () => Promise<unknown>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
};
const ALIASES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  py: "python",
  rs: "rust",
  kt: "kotlin",
  rb: "ruby",
  cs: "csharp",
  cc: "cpp",
  h: "cpp",
  hpp: "cpp",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  yml: "yaml",
  htm: "html",
  dockerfile: "docker",
  gql: "graphql",
};
export type CodeLine = readonly { content: string; color?: string }[];
/** Colouring one huge line or file costs more than it helps. */
const MAX_CHARS = 200_000;

/** "ts", "TypeScript", or null when there are no colours for it. */
export function languageOf(name: string | undefined): string | null {
  const key = name?.trim().toLowerCase() ?? "";
  const language = ALIASES[key] ?? key;
  return language in LANGUAGES ? language : null;
}
export function languageOfPath(path: string): string | null {
  const file = path.split("/").at(-1) ?? "";
  return languageOf(/^dockerfile/i.test(file) ? "docker" : file.split(".").at(-1));
}

let core: Promise<HighlighterCore> | null = null;
const loaded = new Map<string, Promise<unknown>>();
const createCore = async () => {
  const [{ createHighlighterCore, createCssVariablesTheme }, { createJavaScriptRegexEngine }] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
  ]);
  return createHighlighterCore({
    themes: [createCssVariablesTheme({ name: "helix", variablePrefix: "--hx-code-" })],
    langs: [],
    // No WebAssembly, so the content security policy can stay strict.
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
};

/** Coloured tokens per line, or null when this code stays plain. */
export async function highlight(code: string, language: string | null): Promise<CodeLine[] | null> {
  const load = language ? LANGUAGES[language] : undefined;
  if (!language || !load || code.length > MAX_CHARS) return null;
  try {
    core ??= createCore();
    const highlighter = await core;
    let language_ = loaded.get(language);
    if (!language_) {
      language_ = load().then((module) => highlighter.loadLanguage((module as { default: never }).default));
      loaded.set(language, language_);
    }
    await language_;
    const { tokens } = highlighter.codeToTokens(code, { lang: language, theme: "helix", tokenizeMaxLineLength: 2000 });
    return tokens.map((line: ThemedToken[]) =>
      line.map((token) => (token.color ? { content: token.content, color: token.color } : { content: token.content })),
    );
  } catch {
    // For example offline before the language was loaded.
    loaded.delete(language);
    return null;
  }
}
