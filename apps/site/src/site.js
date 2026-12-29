// Every page can be read without this. It adds copying, the theme switch, the place on the page, larger pictures and the
// key that opens search. Search itself is loaded when somebody first reaches for it.
const root = document.documentElement;
const remember = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // A choice that cannot be kept still counts for this page.
  }
};
const recall = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const system = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : system.matches);
export function switchTheme() {
  const next = isDark() ? "light" : "dark";
  // Back at what the system wants, the page follows it again.
  const isSystem = (next === "dark") === system.matches;
  if (isSystem) delete root.dataset.theme;
  else root.dataset.theme = next;
  remember("theme", isSystem ? null : next);
}
for (const button of document.querySelectorAll("[data-theme-switch]")) button.addEventListener("click", switchTheme);
addEventListener("storage", ({ key, newValue }) => {
  if (key !== "theme") return;
  if (newValue) root.dataset.theme = newValue;
  else delete root.dataset.theme;
});

/** Shows on the button for a moment that something was copied. */
async function copy(button, text) {
  try {
    await navigator.clipboard.writeText(await text);
    button.dataset.state = "done";
    say("Copied");
  } catch {
    say("The browser did not allow copying. Select the text and copy it.");
  }
  setTimeout(() => delete button.dataset.state, 1600);
}
const live = document.createElement("div");
live.className = "hidden";
live.setAttribute("role", "status");
document.body.append(live);
const say = (words) => {
  live.textContent = words;
};
for (const button of document.querySelectorAll("[data-copy]"))
  button.addEventListener("click", () =>
    copy(button, button.closest(".code").querySelector("code:not(figcaption *)").textContent),
  );
export const copyPage = (button) =>
  copy(
    button,
    fetch("index.md").then((answer) => (answer.ok ? answer.text() : Promise.reject(new Error("No Markdown here")))),
  );
for (const button of document.querySelectorAll("[data-copy-page]"))
  button.addEventListener("click", () => copyPage(button));

// A choice such as Docker or Node.js counts for every place that offers it, here and on the next page.
const applyTab = (name, except) => {
  for (const input of document.querySelectorAll(".tabs input"))
    if (input.value === name && input.closest(".tabs") !== except) input.checked = true;
};
for (const name of JSON.parse(recall("tabs") ?? "[]")) applyTab(name);
document.addEventListener("change", ({ target }) => {
  const group = target.closest?.(".tabs");
  if (!group) return;
  const top = group.getBoundingClientRect().top;
  applyTab(target.value, group);
  // Other choices above may have changed their height. What the reader looks at stays where it is.
  scrollBy({ top: group.getBoundingClientRect().top - top, behavior: "instant" });
  const others = [...group.querySelectorAll("input")].map(({ value }) => value);
  const kept = JSON.parse(recall("tabs") ?? "[]").filter((name) => !others.includes(name));
  remember("tabs", JSON.stringify([...kept, target.value].slice(-12)));
});

// Which part of the page is being read.
const toc = document.querySelector(".toc");
const links = [...document.querySelectorAll(".toc a[href^='#']")];
if (links.length) {
  const parts = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let waiting = false;
  const mark = () => {
    waiting = false;
    const line = 120;
    let at = parts.findLastIndex((part) => part.getBoundingClientRect().top <= line);
    // The last parts can be too short to ever reach the line.
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) at = parts.length - 1;
    for (const [i, link] of links.entries()) {
      if (i === at) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    const current = links[Math.max(at, 0)];
    toc.style.setProperty("--at", `${current.offsetTop}px`);
    toc.style.setProperty("--size", `${at < 0 ? 0 : current.offsetHeight}px`);
    if (at >= 0 && toc.scrollHeight > toc.clientHeight) {
      const above = current.offsetTop - toc.scrollTop;
      if (above < 60 || above > toc.clientHeight - 60) toc.scrollTop = current.offsetTop - toc.clientHeight / 2;
    }
  };
  const ask = () => {
    if (!waiting) requestAnimationFrame(mark);
    waiting = true;
  };
  addEventListener("scroll", ask, { passive: true });
  addEventListener("resize", ask);
  mark();
}
document.querySelector(".menu [aria-current]")?.scrollIntoView({ block: "nearest" });
for (const link of document.querySelectorAll(".here a"))
  link.addEventListener("click", () => link.closest("details").removeAttribute("open"));
for (const menu of document.querySelectorAll(".more")) {
  document.addEventListener("click", ({ target }) => {
    if (!menu.contains(target)) menu.open = false;
  });
  menu.addEventListener("keydown", ({ key }) => {
    if (key !== "Escape" || !menu.open) return;
    menu.open = false;
    menu.querySelector("summary").focus();
  });
}

// An address can lead into something that is folded.
const reveal = () => {
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target?.matches?.("details")) target.open = true;
};
addEventListener("hashchange", reveal);
reveal();

// A picture at its full size.
let viewer;
document.addEventListener("click", ({ target }) => {
  const button = target.closest?.("[data-zoom]");
  if (!button) return;
  if (!viewer) {
    viewer = document.createElement("dialog");
    viewer.className = "viewer";
    viewer.addEventListener("click", () => viewer.close());
    document.body.append(viewer);
  }
  const shown = [...button.querySelectorAll("img")].find((image) => image.offsetWidth > 0);
  const large = new Image();
  large.alt = shown.alt;
  // The largest file the page has, whatever fitted beside the text.
  const source = matchMedia("(max-width: 600px)").matches ? shown.previousElementSibling : null;
  large.src = (source ?? shown).srcset.split(", ").at(-1).split(" ")[0];
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  viewer.replaceChildren(large, close);
  viewer.setAttribute("aria-label", shown.alt);
  viewer.showModal();
});

const { searchScript, searchIndex } = document.body.dataset;
let search;
const loadSearch = () => {
  search ??= import(searchScript).then((module) => module.start(searchIndex, { switchTheme, copyPage }));
  return search;
};
const openSearch = () => loadSearch().then((open) => open());
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
for (const button of document.querySelectorAll("[data-search]")) {
  const keys = button.querySelector("kbd");
  if (mac && keys) keys.textContent = "⌘ K";
  // Reaching for the button is early enough: the index is there before the click.
  button.addEventListener("pointerenter", loadSearch, { once: true });
  button.addEventListener("click", openSearch);
}
document.addEventListener("keydown", (event) => {
  const isTyping = event.target.closest?.("input, textarea, select, [contenteditable]");
  const isShortcut =
    (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k";
  const isSlash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !isTyping;
  if (!isShortcut && !isSlash) return;
  event.preventDefault();
  openSearch();
});

const { playground } = document.querySelector("[data-playground]")?.dataset ?? {};
if (playground) import(playground);

const filter = document.querySelector("[data-endpoints]");
filter?.addEventListener("input", () => {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  let count = 0;
  for (const group of document.querySelectorAll(".endpoints")) {
    let shown = 0;
    for (const each of group.querySelectorAll(".endpoint")) {
      const text =
        `${group.querySelector("h3").textContent} ${each.querySelector("summary").textContent}`.toLowerCase();
      each.hidden = !words.every((word) => text.includes(word));
      if (!each.hidden) shown++;
    }
    group.hidden = shown === 0;
    count += shown;
  }
  filter.nextElementSibling.textContent = words.length ? `${count} found` : "";
});
