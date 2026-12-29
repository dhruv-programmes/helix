import { readFileSync } from "node:fs";
import { createId, formatReference, parseReferences } from "@helix/contracts";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Picture, Reference } from "@/components/editor/extensions.ts";
import { createParser, tidyMarkdown } from "@/components/editor/markdown-text.ts";
import { Markdown, toggleTask } from "@/components/markdown.tsx";

const html = (source: string) => renderToStaticMarkup(<Markdown source={source} />);
const ISSUE = `iss_${"0".repeat(22)}`;
const USER = `usr_${"1".repeat(22)}`;

describe("Markdown", () => {
  it("shows HTML as text and never runs it", () => {
    const out = html('<img src=x onerror="alert(1)">\n\nHello <script>alert(1)</script>');
    expect(out).not.toMatch(/<img|<script/);
    expect(out).toContain("&lt;script&gt;");
  });
  it("drops links that could run code and keeps their words", () => {
    const out = html("[click](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.com)");
    expect(out).not.toMatch(/href="(javascript|data):/);
    expect(out).toContain("click");
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain("noopener");
  });
  it("loads pictures only from this HELIX", () => {
    expect(html("![pixel](https://tracker.example/p.gif)")).not.toContain("<img");
    const own = `/api/v1/files/${createId("attachment")}`;
    expect(html(`![shot](${own})`)).toMatch(new RegExp(`<img[^>]* src="${own}"`));
  });
  it("does not escape text twice", () => {
    expect(html('a < b && c > "d"')).toContain("a &lt; b &amp;&amp; c &gt; &quot;d&quot;");
    expect(html("`a && b`")).toContain("<code>a &amp;&amp; b</code>");
  });
  it("lets every paragraph and list read in its own direction", () => {
    expect(html("- زر الدفع PAY-1")).toContain('<ul dir="auto">');
    const css = readFileSync("src/styles/tokens.css", "utf8");
    expect(css).toMatch(/\.hx-prose :is\(p, li, h1[^{]*\{\s*unicode-bidi: plaintext;/);
  });
  it("shows mentions by name", () => {
    expect(html(formatReference({ type: "user", id: USER }, "@Maya"))).toContain(`data-obj="user:${USER}"`);
  });
});

describe("toggleTask", () => {
  it("changes only the box that was clicked", () => {
    const source = "- [ ] one\n- [x] two\n\n```\n- [ ] code\n```\n1. [ ] three";
    expect(toggleTask(source, 0)).toBe(source.replace("[ ] one", "[x] one"));
    expect(toggleTask(source, 1)).toBe(source.replace("[x] two", "[ ] two"));
    expect(toggleTask(source, 2)).toBe(source.replace("[ ] three", "[x] three"));
  });
});

describe("the editor keeps what was written", () => {
  const manager = new MarkdownManager({
    marked: createParser() as never,
    extensions: [
      StarterKit.configure({ underline: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit,
      Reference,
      Picture,
    ],
  });
  const roundTrip = (source: string) => tidyMarkdown(manager.serialize(manager.parse(source)));

  it.each([
    ["headings and lists", "## Steps\n\n1. Open the cart\n2. Press **Pay**\n\n- one\n- two\n  - nested"],
    ["tasks", "- [ ] reproduce\n- [x] write a test"],
    ["code with a language", "```ts\nconst a = 1 < 2 && true;\n```"],
    ["quotes", "> It *never* loads"],
    ["links", "See [the docs](https://example.com/a?b=1&c=2)."],
    ["pictures", "![shot](/api/v1/files/att_1)"],
    ["snake_case and globs", "Set `MAX_ROWS` in src/a_b_c.ts"],
    ["text that looks like HTML", "The <Button> component and a <b>bold</b> word"],
    ["comparisons and ampersands", "1 < 2 && 3 > 2, R&D"],
    ["code with entities", "`&lt;` and `a\\_b`"],
  ])("%s", (_name, source) => {
    expect(roundTrip(source).trim()).toBe(source);
    expect(roundTrip(roundTrip(source))).toBe(roundTrip(source));
  });
  it("tables", () => {
    const once = roundTrip("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(once.replace(/[ -]+/g, "")).toContain("|a|b|");
    expect(roundTrip(once)).toBe(once);
  });
  it("references survive with their target", () => {
    const source = `Fixed in ${formatReference({ type: "issue", id: ISSUE }, "HEL-42")} by ${formatReference({ type: "user", id: USER }, "@Maya Lin")} today`;
    expect(roundTrip(source).trim()).toBe(source);
    expect(parseReferences(roundTrip(source)).refs).toHaveLength(2);
  });
  it("a line that starts with > stays text", () => {
    const written = tidyMarkdown(
      manager.serialize({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "> not a quote" }] }],
      }),
    );
    expect(html(written)).not.toContain("<blockquote>");
    expect(html(written)).toContain("&gt; not a quote");
  });
});
