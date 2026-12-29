/*
 * The part of rrweb's event format that HELIX reads, and making a recording safe to show.
 *
 * A recording comes from the browser of a stranger: anyone who has the public key of an application can send one. The
 * player puts it into a sandboxed frame without scripts and with its own Content Security Policy (see player.ts).
 * This is the layer in front of that: nothing that could run, load or lead somewhere reaches the player at all.
 */
export const EVENT = { fullSnapshot: 2, incremental: 3, meta: 4, custom: 5, plugin: 6 } as const;
export const SOURCE = {
  mutation: 0,
  mouseMove: 1,
  mouseInteraction: 2,
  scroll: 3,
  resize: 4,
  input: 5,
  touchMove: 6,
  media: 7,
  styleRule: 8,
  drag: 12,
  styleDeclaration: 13,
  selection: 14,
  adoptedStyles: 15,
} as const;
export const CLICK = 2;
const NODE = { document: 0, element: 2, text: 3 } as const;

export interface ReplayEvent {
  type: number;
  timestamp: number;
  data: Record<string, unknown>;
}
/** What the person who is watching should know about what they do not see. */
export interface Hidden {
  /** Texts and fields the widget replaced before anything left the visitor's browser. */
  masked: boolean;
  /** Areas the widget left out. */
  blocked: boolean;
  /** Pictures that are not part of the recording. HELIX does not fetch them from the site. */
  pictures: boolean;
}
export interface CleanEvents {
  events: ReplayEvent[];
  hidden: Hidden;
}

/** What the widget stores instead of a masked text, see packages/widget/src/recording/scrub.ts. */
const MASK = "••••••";
/** Stands in for a picture: plain grey, and takes the size the page gives it. */
const PICTURE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='72'%3E%3Crect width='100%25' height='100%25' fill='%23808080' fill-opacity='.18'/%3E%3C/svg%3E";
const EMBEDDED = /^\s*data:(?:image|font)\//i;
/** Elements that only draw an address. Anywhere else even a data: address would be a document of its own. */
const DRAWS = new Set(["img", "image", "feimage", "input", "video", "body", "table", "td", "th"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObject) : []);

/* ── Styles ── */

/** Matches a word however it is escaped: in CSS "\75rl(" is "url(". */
const word = (letters: string) =>
  [...letters]
    .map((letter) => {
      if (!/[a-z]/.test(letter)) return letter;
      const codes = [letter, letter.toUpperCase()].map((each) => each.charCodeAt(0).toString(16)).join("|");
      const escaped = `\\\\0{0,4}(?:${codes})(?:\\r\\n|[ \\t\\r\\n\\f])?`;
      // A backslash before a hexadecimal digit starts a code, before any other letter it means that letter.
      return /[a-f]/.test(letter) ? `(?:${letter}|${escaped})` : `(?:\\\\?${letter}|${escaped})`;
    })
    .join("");
const CSS_URL = new RegExp(`${word("url")}\\(\\s*("[^"]*"?|'[^']*'?|[^)]*)`, "gi");
const CSS_IMPORT = new RegExp(`@${word("import")}`, "gi");
/** These take an address without url(). */
const CSS_SOURCES = new RegExp(`(?:-webkit-)?${word("image-set")}\\(|(?<![\\w-])${word("src")}\\(`, "gi");

/** Leaves a style as it is, except that it cannot load anything: no pictures, fonts or further style sheets. */
export function cleanCss(css: string): string {
  if (!css.includes("(") && !css.includes("@")) return css;
  return css
    .replace(CSS_IMPORT, "@removed")
    .replace(CSS_SOURCES, "removed(")
    .replace(CSS_URL, (match, target: string) => {
      const address = target.trim().replace(/^["']/, "");
      return EMBEDDED.test(address) || address.startsWith("#") ? match : 'url("data:,"';
    });
}

/* ── Elements ── */

/** Attributes whose value is an address the browser would load, open or send something to. */
const ADDRESSES = new Set(
  (
    "src srcset srcdoc href xlink:href poster data action formaction background ping cite longdesc manifest " +
    "imagesrcset lowsrc dynsrc codebase archive classid profile attributionsrc rr_src"
  ).split(" "),
);
const LINKS = new Set(["a", "area"]);

/** Changes attributes in place. */
function cleanAttributes(tag: string, attributes: Record<string, unknown>): { picture: boolean } {
  let picture = false;
  for (const [name, value] of Object.entries(attributes)) {
    const key = name.toLowerCase();
    // Handlers never run in the sandbox. They have no use here either.
    if (key.startsWith("on") || key === "http-equiv" || key === "nonce" || key === "autofocus") {
      delete attributes[name];
      continue;
    }
    if (key === "style" && isObject(value)) {
      cleanStyles(value);
      continue;
    }
    if (typeof value !== "string") continue;
    if (ADDRESSES.has(key)) {
      if (EMBEDDED.test(value) && DRAWS.has(tag) && !key.endsWith("srcset")) continue;
      // A part of the same drawing, such as <use href="#icon">.
      if (value.startsWith("#") && !LINKS.has(tag) && key.endsWith("href")) continue;
      if (key === "src" && tag === "img" && value) {
        attributes[name] = PICTURE;
        picture = true;
      } else if (LINKS.has(tag) && key === "href") attributes[name] = "about:blank";
      else delete attributes[name];
    } else if (key === "rr_dataurl") {
      if (!EMBEDDED.test(value)) delete attributes[name];
    } else if (key === "attributename" && /href|src/i.test(value)) delete attributes[name];
    else attributes[name] = cleanCss(value);
  }
  return { picture };
}
/** The values of a style attribute that changed: "red", or ["red", "important"], or false when it was removed. */
function cleanStyles(styles: Record<string, unknown>): void {
  for (const [property, value] of Object.entries(styles)) {
    if (typeof value === "string") styles[property] = cleanCss(value);
    else if (Array.isArray(value)) styles[property] = [cleanCss(String(value[0])), value[1] ? "important" : ""];
    else if (value !== false) delete styles[property];
  }
}

/** Cleans the events of one recording. Keeps in mind which elements hold styles, so pass every part of it in order. */
export function createCleaner(): (raw: unknown) => CleanEvents {
  const styleElements = new Set<number>();
  const styleTexts = new Set<number>();
  const hidden: Hidden = { masked: false, blocked: false, pictures: false };
  const tags = new Map<number, string>();

  function cleanNode(node: unknown, inStyle: boolean, depth: number): boolean {
    if (!isObject(node) || typeof node.type !== "number" || typeof node.id !== "number" || depth > 2000) return false;
    if (node.type === NODE.text && typeof node.textContent === "string") {
      if (inStyle) {
        styleTexts.add(node.id);
        node.textContent = cleanCss(node.textContent);
      } else if (node.textContent.includes(MASK)) hidden.masked = true;
    }
    let isStyle = false;
    if (node.type === NODE.element) {
      // rrweb turns "script" into "noscript", but only when it is spelled like that.
      let tag = String(node.tagName).toLowerCase();
      if (!/^[a-z][\w:.-]*$/.test(tag)) return false;
      if (/(?:^|:)script$/.test(tag)) tag = "noscript";
      else if (/^(?:object|embed|applet|portal|frame|fencedframe|base)$/.test(tag)) tag = "div";
      node.tagName = tag;
      tags.set(node.id, tag);
      const attributes = isObject(node.attributes) ? node.attributes : {};
      node.attributes = attributes;
      if (attributes.value === MASK) hidden.masked = true;
      if (attributes.rr_width !== undefined && attributes.rr_src === undefined) hidden.blocked = true;
      isStyle = tag === "style" || typeof attributes._cssText === "string";
      if (isStyle) styleElements.add(node.id);
      if (cleanAttributes(tag, attributes).picture) hidden.pictures = true;
    }
    if (node.type === NODE.element || node.type === NODE.document)
      node.childNodes = (Array.isArray(node.childNodes) ? node.childNodes : []).filter((child) =>
        cleanNode(child, isStyle, depth + 1),
      );
    return true;
  }

  function cleanMutation(data: Record<string, unknown>): void {
    data.adds = list(data.adds).filter((add) => cleanNode(add.node, styleElements.has(Number(add.parentId)), 0));
    data.removes = list(data.removes);
    data.texts = list(data.texts).filter((text) => {
      if (typeof text.value !== "string") return text.value === null;
      if (styleTexts.has(Number(text.id))) text.value = cleanCss(text.value);
      else if (text.value === MASK) hidden.masked = true;
      return true;
    });
    data.attributes = list(data.attributes).filter((change) => {
      const tag = tags.get(Number(change.id));
      if (!tag || !isObject(change.attributes)) return false;
      if (cleanAttributes(tag, change.attributes).picture) hidden.pictures = true;
      return true;
    });
  }

  function cleanRules(rules: unknown): Record<string, unknown>[] {
    return list(rules).flatMap((rule) =>
      typeof rule.rule === "string" ? [{ ...rule, rule: cleanCss(rule.rule) }] : [],
    );
  }

  /** False drops the event. */
  function cleanIncremental(data: Record<string, unknown>): boolean {
    switch (data.source) {
      case SOURCE.mutation:
        cleanMutation(data);
        return true;
      case SOURCE.mouseMove:
      case SOURCE.touchMove:
      case SOURCE.drag:
        return list(data.positions).length > 0;
      case SOURCE.mouseInteraction:
      case SOURCE.scroll:
      case SOURCE.resize:
      case SOURCE.selection:
        return true;
      case SOURCE.input:
        if (data.text === MASK) hidden.masked = true;
        return true;
      case SOURCE.styleRule:
        if (data.adds) data.adds = cleanRules(data.adds);
        for (const key of ["replace", "replaceSync"])
          if (typeof data[key] === "string") data[key] = cleanCss(data[key]);
        return true;
      case SOURCE.styleDeclaration:
        if (isObject(data.set) && typeof data.set.value === "string") data.set.value = cleanCss(data.set.value);
        return true;
      case SOURCE.adoptedStyles:
        if (data.styles) data.styles = list(data.styles).map((style) => ({ ...style, rules: cleanRules(style.rules) }));
        return true;
      // Fonts are loaded in HELIX's own window, drawing on a canvas needs scripts, and media has nothing to play.
      default:
        return false;
    }
  }

  return (raw) => {
    const events = list(raw).flatMap((event): ReplayEvent[] => {
      const { type, timestamp, data } = event;
      if (typeof type !== "number" || typeof timestamp !== "number" || !Number.isFinite(timestamp)) return [];
      if (!isObject(data)) return type <= 1 ? [{ type, timestamp, data: {} }] : [];
      if (type === EVENT.fullSnapshot && !cleanNode(data.node, false, 0)) return [];
      if (type === EVENT.incremental && !cleanIncremental(data)) return [];
      if (type === EVENT.meta && !(Number(data.width) > 0 && Number(data.height) > 0)) return [];
      return type <= EVENT.meta ? [{ type, timestamp, data }] : [];
    });
    return { events, hidden: { ...hidden } };
  };
}
