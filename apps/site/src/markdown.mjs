import { existsSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { Marked } from "marked";
import sharp from "sharp";
import { highlight, languageName } from "./highlight.mjs";
import { icon } from "./icons.mjs";
import { escapeHtml, plainText, slug } from "./text.mjs";

/*
 * Turns a Markdown file of the repository into the content of a page. What GitHub understands is used as it is: alerts
 * become notes, and a picture with a dark source becomes one for each theme. The rest hides in comments, so that the
 * file still reads well on GitHub:
 *
 *   ```bash title=".env" {2,4-5}         a file name, and lines to point out
 *   <!-- tabs --> … <!-- /tabs -->       a choice; each part starts with a paragraph that is only a bold name
 *   <!-- steps --> … <!-- /steps -->     the headings inside are numbered
 *   <!-- playground:query -->            something of the site that works, from `inserts`
 */
const ALERTS = { NOTE: "info", TIP: "tip", IMPORTANT: "important", WARNING: "warning", CAUTION: "warning" };
const COMMENT = /^\s*<!--\s*(\/?)([a-z]+)(?::([a-z]+))?\s*-->\s*$/;

/** `title="a b" {1,3-4}` */
function readInfo(info = "") {
  const [, language = "", rest = ""] = /^(\S*)\s*(.*)$/.exec(info);
  const lines = new Set();
  for (const part of (/\{([\d,-]+)\}/.exec(rest)?.[1] ?? "").split(",").filter(Boolean)) {
    const [from, to = from] = part.split("-").map(Number);
    for (let line = from; line <= to; line++) lines.add(line);
  }
  return { language, title: /title="([^"]*)"/.exec(rest)?.[1] ?? "", lines };
}

/** A piece of code with its colours, a name if it has one, and a button that copies it. */
export function codeBlock(code, info) {
  const { language, title, lines } = readInfo(info);
  const html = highlight(code.replace(/\n+$/, ""), language)
    .map((line, i) => `<span class="line${lines.has(i + 1) ? " marked" : ""}">${line}</span>`)
    .join("\n");
  const label = title || languageName(language);
  const copy = `<button type="button" data-copy aria-label="Copy ${escapeHtml(title || "this code")}">${icon("copy")}${icon("check")}</button>`;
  return `<figure class="code">${label ? `<figcaption>${title ? `<code>${escapeHtml(title)}</code>` : escapeHtml(label)}</figcaption>` : ""}${copy}<pre tabindex="0"><code>${html}</code></pre></figure>\n`;
}

/** Radio buttons, so that a choice works without a script. site.js remembers it and applies it to the whole site. */
let groups = 0;
export function tabs(parts) {
  const group = `tabs-${++groups}`;
  return `<div class="tabs"><fieldset><legend class="hidden">Show the text for</legend>${parts
    .map(
      ([name], i) =>
        `<label><input type="radio" name="${group}" value="${escapeHtml(name)}"${i === 0 ? " checked" : ""}>${escapeHtml(name)}</label>`,
    )
    .join("")}</fieldset>${parts.map(([, html]) => `<div class="tab">${html}</div>`).join("")}</div>\n`;
}

/** One picture for a light page and one for a dark one. The browser only fetches the one that shows. */
export function themed({ base, name, alt, sizes, isFirst = false, files }) {
  const one = (theme) => {
    const { wide, phone } = files[theme];
    const set = (list) => list.map(({ file, width }) => `${base}${file} ${width}w`).join(", ");
    const largest = wide.at(-1);
    return `<picture class="when-${theme}">${
      phone
        ? `<source media="(max-width: 600px)" srcset="${set(phone)}" sizes="92vw" width="${phone[0].width}" height="${phone[0].height}">`
        : ""
    }<img src="${base}${wide[0].file}" srcset="${set(wide)}" sizes="${sizes}" width="${largest.width}" height="${largest.height}" alt="${escapeHtml(alt)}" ${isFirst ? "" : 'loading="lazy" '}decoding="async"></picture>`;
  };
  return `<button type="button" class="zoom" data-zoom aria-label="Enlarge: ${escapeHtml(name)}">${one("light")}${one("dark")}</button>`;
}
export const measure = async (folder, file) => {
  const { width, height } = await sharp(join(folder, file)).metadata();
  return { file: basename(file), width, height };
};

/**
 * `link` turns an address in the file into one on the site. `inserts` holds what a comment such as playground:query
 * stands for. Returns the page's parts and what search needs to know about each of them.
 */
export async function renderMarkdown(text, { source, root, link, inserts = {}, pictures }) {
  const headings = [];
  const sections = [{ id: "", title: "", text: "" }];
  const images = [];
  const seen = new Map();
  let title = "";
  let steps = 0;
  const add = (words) => {
    const section = sections.at(-1);
    section.text = `${section.text} ${words}`.trim();
  };

  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const words = plainText(inner);
        if (depth === 1) {
          title = words;
          return "";
        }
        const base = slug(words);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        if (depth <= 3) headings.push({ id, depth, name: words });
        sections.push({ id, title: words, text: "" });
        const number = steps && depth === 3 ? `<span class="number" aria-hidden="true">${steps++}</span>` : "";
        return `<h${depth} id="${id}">${number}<a class="anchor" href="#${id}">${inner}</a></h${depth}>\n`;
      },
      code({ text: code, lang }) {
        add(code);
        return codeBlock(code, lang);
      },
      link({ href, title: hint, tokens }) {
        const address = link(href);
        const outside = /^https?:/.test(address) ? ' rel="noopener"' : "";
        return `<a href="${escapeHtml(address)}"${hint ? ` title="${escapeHtml(hint)}"` : ""}${outside}>${this.parser.parseInline(tokens)}</a>`;
      },
      table(token) {
        const cells = (row, tag) =>
          row
            .map(({ tokens }, i) => {
              const inner = this.parser.parseInline(tokens);
              // The first column names the row, wherever the table has a heading for it.
              return `<${tag}${tag === "th" ? ' scope="col"' : ""}${i === 0 ? ' class="first"' : ""}>${inner}</${tag}>`;
            })
            .join("");
        const rows = token.rows.map((row) => `<tr>${cells(row, "td")}</tr>`);
        add(
          plainText(
            rows
              .join(" ")
              .replace(/<\/td>(?=<td)/g, ": ")
              .replace(/<\/tr>/g, ". "),
          ),
        );
        const hasHeader = token.header.some(({ text: words }) => words.trim());
        return `<div class="table" tabindex="0" role="region" aria-label="Table: ${escapeHtml(sections.at(-1).title || title)}"><table>${hasHeader ? `<thead><tr>${cells(token.header, "th")}</tr></thead>` : ""}<tbody>${rows.join("\n")}</tbody></table></div>\n`;
      },
      blockquote({ tokens }) {
        const first = tokens[0]?.text ?? "";
        const kind = /^\[!([A-Z]+)\]/.exec(first)?.[1];
        if (!ALERTS[kind]) return `<blockquote>${this.parser.parse(tokens)}</blockquote>\n`;
        const inner = this.parser
          .parse(tokens)
          .replace(/\[![A-Z]+\]\s*(<br\s*\/?>)?\s*/, "")
          .replace(/<p>\s*<\/p>/, "");
        return `<aside class="note ${kind.toLowerCase()}">${icon(ALERTS[kind])}<div><strong>${kind[0]}${kind.slice(1).toLowerCase()}</strong>${inner}</div></aside>\n`;
      },
      paragraph({ tokens }) {
        const inner = this.parser.parseInline(tokens);
        add(plainText(inner));
        return `<p>${inner}</p>\n`;
      },
      listitem(item) {
        const inner = this.parser.parse(item.tokens);
        // A loose list has paragraphs, which count themselves.
        if (!item.loose) add(plainText(inner));
        return `<li>${inner}</li>\n`;
      },
    },
  });

  /** Pictures are measured beforehand, because Markdown is rendered without waiting. */
  const figures = new Map();
  for (const [whole] of text.matchAll(/<picture>[\s\S]*?<\/picture>/g)) {
    const alt = /<img[^>]*alt="([^"]*)"/.exec(whole)[1];
    const light = /<img[^>]*src="([^"]*)"/.exec(whole)[1];
    const dark = /srcset="([^"]*)"/.exec(whole)[1];
    const files = {};
    for (const [theme, address] of [
      ["light", light],
      ["dark", dark],
    ]) {
      const folder = join(root, dirname(posix.join(posix.dirname(source), address)));
      const file = basename(address);
      const phone = file.replace(".webp", "-phone.webp");
      files[theme] = { wide: [await measure(folder, file)] };
      if (existsSync(join(folder, phone))) files[theme].phone = [await measure(folder, phone)];
      images.push(join(folder, file), ...(files[theme].phone ? [join(folder, phone)] : []));
    }
    const sizes = "(max-width: 860px) 92vw, 760px";
    figures.set(
      whole,
      `<figure class="shot">${themed({ base: pictures, name: alt.split(/[.:]/)[0], alt, sizes, files })}</figure>\n`,
    );
  }

  const walk = (tokens) => {
    let html = "";
    let run = [];
    const flush = () => {
      if (run.length) html += marked.parser(Object.assign(run, { links: tokens.links ?? {} }));
      run = [];
    };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const [, closing, name, what] = (token.type === "html" && COMMENT.exec(token.raw)) || [];
      const picture = token.type === "html" && figures.get(token.raw.trim());
      if (picture) {
        flush();
        html += picture;
      } else if (name && !closing && ["tabs", "steps"].includes(name)) {
        flush();
        const end = tokens.findIndex(
          (other, at) =>
            at > i && other.type === "html" && COMMENT.exec(other.raw)?.[2] === name && other.raw.includes("/"),
        );
        if (end < 0) throw new Error(`${source}: <!-- ${name} --> is never closed`);
        const inside = tokens.slice(i + 1, end);
        i = end;
        if (name === "steps") {
          steps = 1;
          html += `<div class="steps">${walk(inside)}</div>\n`;
          steps = 0;
          continue;
        }
        const parts = [];
        for (const each of inside) {
          const only = each.type === "paragraph" && each.tokens.length === 1 && each.tokens[0].type === "strong";
          if (only) parts.push([each.tokens[0].text, []]);
          else if (parts.length) parts.at(-1)[1].push(each);
          else if (each.type !== "space") throw new Error(`${source}: a tab has to start with its name in bold`);
        }
        html += tabs(parts.map(([label, content]) => [label, walk(content)]));
      } else if (name && !closing) {
        flush();
        const insert = inserts[what ? `${name}:${what}` : name];
        if (!insert) throw new Error(`${source}: nothing is known by the name in ${token.raw.trim()}`);
        const { html: own, headings: more = [], sections: found = [] } = insert;
        headings.push(...more);
        sections.push(...found);
        html += own;
      } else if (token.type !== "html" || !COMMENT.test(token.raw)) run.push(token);
    }
    flush();
    return html;
  };
  // Links on every page end up in one place, so a definition below the text still counts.
  const tokens = marked.lexer(text);
  let html = walk(tokens);
  let lead = "";
  html = html.replace(/^\s*<p>([\s\S]*?)<\/p>\n?/, (_, inner) => {
    lead = inner;
    return "";
  });
  return { title, lead, html, headings, sections, images };
}
