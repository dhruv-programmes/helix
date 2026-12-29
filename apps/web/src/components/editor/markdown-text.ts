import { Marked } from "marked";

/**
 * The parser behind the editor. HTML in the text is text: "the <Button> component" would otherwise lose a word, because
 * the editor has no node for that tag and drops it without saying so.
 */
export function createParser(): Marked {
  const parser = new Marked({ gfm: true, breaks: true });
  parser.use({ tokenizer: { html: () => undefined, tag: () => undefined } });
  return parser;
}

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
/**
 * The editor writes "src/a\_b.ts" and "1 &lt; 2". Both are valid Markdown, but people, agents and search read the stored
 * text as it is, so escapes that change nothing are taken out again, and so are empty lines at the end.
 */
export function tidyMarkdown(markdown: string): string {
  return (
    markdown
      .split(CODE)
      .map((part, i) =>
        i % 2
          ? part
          : part
              .replace(/(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, "_")
              .replace(/&lt;/g, "<")
              // At the start of a line ">" would become a quote.
              .replace(/(?<!^[ \t]*)&gt;/gm, ">")
              // "&amp;lt;" is somebody writing about "&lt;".
              .replace(/&amp;(?!#?\w+;)/g, "&"),
      )
      .join("")
      // The empty line at the end, where someone is about to go on.
      .replace(/(?:\s|&nbsp;)+$/, "")
  );
}
