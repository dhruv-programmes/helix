// Search over the documentation, with the same engine that HELIX itself uses. Loaded when somebody reaches for it. The
// index is one file of this site, so nothing that is typed leaves the browser.
import { SearchIndex } from "@helix/search";

const RECENT = "recent-pages";
const element = (tag, properties = {}, ...children) => {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
};

/** The words around the first match, with every match marked. */
function snippet(text, ranges = [], length = 150) {
  const first = ranges[0]?.[0] ?? 0;
  let from = Math.max(0, first - 50);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  const part = marked(text, ranges, from, Math.min(text.length, from + length));
  if (from > 0) part.prepend("… ");
  if (from + length < text.length) part.append(" …");
  return part;
}
function marked(text, ranges, from = 0, to = text.length) {
  const result = document.createDocumentFragment();
  let at = from;
  for (const [start, end] of ranges) {
    if (start < at || end > to) continue;
    result.append(text.slice(at, start), element("mark", { textContent: text.slice(start, end) }));
    at = end;
  }
  result.append(text.slice(at, to));
  return result;
}

export async function start(address, { switchTheme, copyPage }) {
  const { base, pages } = await (await fetch(address)).json();
  const index = new SearchIndex();
  const entries = new Map();
  for (const page of pages)
    for (const [i, [id, title, text, keywords = []]] of page.sections.entries()) {
      const key = page.path + (id ? `#${id}` : "");
      entries.set(key, { page, title: title || page.name, text, address: key, isPage: i === 0 });
      index.upsert({
        key,
        id: key,
        type: "document",
        title: title || page.name,
        text,
        keywords: i === 0 ? [page.title, ...keywords] : [page.name, ...keywords],
        weight: i === 0 ? 1 : id.startsWith("endpoint-") ? 0.1 : 0.5,
      });
    }

  const commands = [
    { title: "Switch between light and dark", keywords: "theme mode colour appearance", run: switchTheme },
    ...(document.querySelector("[data-copy-page]")
      ? [
          {
            title: "Copy this page as Markdown",
            keywords: "llm agent ai",
            run: () => copyPage(document.querySelector("[data-copy-page]")),
          },
        ]
      : []),
  ];

  const input = element("input", {
    type: "text",
    placeholder: "Search the documentation",
    autocomplete: "off",
    spellcheck: false,
    enterKeyHint: "go",
  });
  for (const [name, value] of Object.entries({
    role: "combobox",
    "aria-expanded": "true",
    "aria-controls": "search-results",
    "aria-autocomplete": "list",
    "aria-label": "Search the documentation",
  }))
    input.setAttribute(name, value);
  const list = element("div", { id: "search-results", role: "listbox" });
  list.setAttribute("aria-label", "Results");
  const count = element("p", { className: "hidden" });
  count.setAttribute("role", "status");
  const close = element("button", { type: "button", textContent: "Close" });
  const help = element("p", { className: "help" });
  help.innerHTML =
    "<span><kbd>↑</kbd> <kbd>↓</kbd> to choose</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span><span class='by'>Runs on HELIX’s own search, in this tab</span>";
  const dialog = element(
    "dialog",
    { className: "palette" },
    element("div", { className: "field" }, input, close),
    count,
    list,
    help,
  );
  dialog.setAttribute("aria-label", "Search the documentation");
  document.body.append(dialog);

  let options = [];
  let at = 0;
  const select = (next, scroll = true) => {
    options[at]?.setAttribute("aria-selected", "false");
    at = (next + options.length) % options.length;
    const option = options[at];
    if (!option) return input.removeAttribute("aria-activedescendant");
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    if (scroll) option.scrollIntoView({ block: "nearest" });
  };
  const group = (name, items) => {
    if (items.length === 0) return;
    const heading = element("p", { textContent: name });
    heading.setAttribute("role", "presentation");
    const block = element("div", {}, heading, ...items);
    block.setAttribute("role", "group");
    block.setAttribute("aria-label", name);
    list.append(block);
  };
  const option = (content) => {
    content.setAttribute("role", "option");
    content.setAttribute("aria-selected", "false");
    content.id = `search-option-${options.length}`;
    content.tabIndex = -1;
    const own = options.push(content) - 1;
    content.addEventListener("pointermove", () => own !== at && select(own, false));
    return content;
  };
  const toPage = (entry, title, text, where = "") => {
    const link = element(
      "a",
      { href: base + entry.address },
      element("span", { className: "title" }, title),
      element("span", { className: "where", textContent: where }),
    );
    if (text) link.append(element("span", { className: "text" }, text));
    link.addEventListener("click", () => dialog.close());
    return option(link);
  };
  const toCommand = (command) => {
    const button = element(
      "button",
      { type: "button" },
      element("span", { className: "title", textContent: command.title }),
    );
    button.addEventListener("click", () => {
      dialog.close();
      command.run();
    });
    return option(button);
  };

  const recent = () => {
    try {
      return JSON.parse(localStorage.getItem(RECENT) ?? "[]").filter((path) => entries.has(path));
    } catch {
      return [];
    }
  };
  function draw() {
    const query = input.value.trim();
    list.replaceChildren();
    options = [];
    at = 0;
    if (!query) {
      const read = recent().filter((path) => !location.pathname.endsWith(path));
      group(
        "Read lately",
        read
          .slice(0, 4)
          .map((path) => toPage(entries.get(path), entries.get(path).title, "", entries.get(path).page.group)),
      );
      group(
        "Good places to start",
        pages
          .filter(({ isStart, path }) => isStart && !read.slice(0, 4).includes(path))
          .map(({ path, description }) =>
            toPage(entries.get(path), entries.get(path).title, description, entries.get(path).page.group),
          ),
      );
      group("Do", commands.map(toCommand));
      count.textContent = "";
    } else {
      const found = index.search(query, { limit: 40 });
      // Parts of one page stay together, in the place of the best one.
      const byPage = new Map();
      for (const { doc, matches } of found) {
        const entry = entries.get(doc.key);
        if (!byPage.has(entry.page)) byPage.set(entry.page, []);
        const parts = byPage.get(entry.page);
        if (parts.length >= 5) continue;
        const inTitle = matches.find(({ field }) => field === "title")?.ranges ?? [];
        const inText = matches.find(({ field }) => field === "text")?.ranges;
        parts.push([entry, marked(entry.title, inTitle), inText || entry.text ? snippet(entry.text, inText) : null]);
      }
      const words = query.toLowerCase().split(/\s+/);
      const fitting = commands.filter(({ title, keywords }) =>
        words.every((word) => `${title} ${keywords}`.toLowerCase().includes(word)),
      );
      for (const [page, parts] of byPage)
        group(
          page.name,
          parts.map((part) => toPage(...part)),
        );
      group("Do", fitting.map(toCommand));
      count.textContent = options.length === 1 ? "1 result" : `${options.length} results`;
      if (options.length === 0) {
        const none = element("p", { className: "none" });
        none.append(`Nothing in the documentation has “${query}”. Try fewer words, or `);
        none.append(
          element("a", {
            href: `https://github.com/dhruv-programmes/helix/issues?q=${encodeURIComponent(query)}`,
            textContent: "look through the issues on GitHub",
          }),
          ".",
        );
        list.append(none);
      }
    }
    list.scrollTop = 0;
    if (options.length) select(0);
  }

  input.addEventListener("input", draw);
  dialog.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && options.length) {
      event.preventDefault();
      select(at + step);
    } else if (event.key === "Enter" && event.target === input && !event.isComposing) {
      event.preventDefault();
      // The real click, so that Ctrl and Shift open a new tab or window as with any link.
      options[at]?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        }),
      );
    }
  });
  dialog.addEventListener("click", ({ target }) => target === dialog && dialog.close());
  close.addEventListener("click", () => dialog.close());

  // What was read lately is kept in this browser only.
  const here = [...entries.keys()].find((path) => !path.includes("#") && location.pathname.endsWith(`/${path}`));
  if (here)
    try {
      localStorage.setItem(RECENT, JSON.stringify([here, ...recent().filter((path) => path !== here)].slice(0, 8)));
    } catch {
      // Without storage there is no such list.
    }

  return () => {
    if (dialog.open) return dialog.close();
    draw();
    dialog.showModal();
    input.select();
  };
}
