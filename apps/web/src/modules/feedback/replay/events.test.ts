import { describe, expect, it } from "vitest";
import { cleanCss, createCleaner, type ReplayEvent } from "./events.ts";

let nextId = 1;
const element = (tagName: string, attributes: Record<string, unknown> = {}, childNodes: unknown[] = []) => ({
  type: 2,
  id: nextId++,
  tagName,
  attributes,
  childNodes,
});
const text = (textContent: string) => ({ type: 3, id: nextId++, textContent });
const snapshot = (...childNodes: unknown[]) => ({
  type: 2,
  timestamp: 1000,
  data: { node: { type: 0, id: nextId++, childNodes }, initialOffset: { top: 0, left: 0 } },
});
const mutation = (data: Record<string, unknown>) => ({ type: 3, timestamp: 1100, data: { source: 0, ...data } });

interface Node {
  tagName?: string;
  textContent?: string;
  attributes?: Record<string, unknown>;
  childNodes: Node[];
}
/** Cleans a page with one element in it and returns that element. */
function clean(node: unknown): Node {
  const { events } = createCleaner()([snapshot(node)]);
  return ((events[0] as ReplayEvent).data.node as Node).childNodes[0] as Node;
}

describe("elements", () => {
  it("takes away scripts, whatever they are called", () => {
    expect(clean(element("script", { src: "https://evil.test/x.js" })).tagName).toBe("noscript");
    expect(clean(element("SCRIPT")).tagName).toBe("noscript");
    expect(clean(element("svg:script")).tagName).toBe("noscript");
    expect(clean(element("object", { data: "https://evil.test/x" }))).toMatchObject({ tagName: "div", attributes: {} });
    expect(clean(element("base", { href: "https://evil.test/" }))).toMatchObject({ tagName: "div", attributes: {} });
  });
  it("takes away handlers and refreshes", () => {
    expect(clean(element("body", { onload: "alert(1)", ONCLICK: "alert(2)", class: "a" })).attributes).toEqual({
      class: "a",
    });
    expect(
      clean(element("meta", { "http-equiv": "refresh", content: "0;url=https://evil.test" })).attributes,
    ).not.toHaveProperty("http-equiv");
  });
  it("takes away every address", () => {
    const address = "https://evil.test/a";
    expect(clean(element("iframe", { src: address, srcdoc: "<script>1</script>" })).attributes).toEqual({});
    expect(clean(element("iframe", { src: "data:image/svg+xml,<svg/>" })).attributes).toEqual({});
    expect(clean(element("form", { action: address, method: "post" })).attributes).toEqual({ method: "post" });
    expect(clean(element("link", { rel: "stylesheet", href: address })).attributes).toEqual({ rel: "stylesheet" });
    expect(clean(element("video", { poster: address, src: address })).attributes).toEqual({});
    expect(clean(element("image", { "xlink:href": address })).attributes).toEqual({});
    expect(clean(element("img", { srcset: `${address} 2x`, alt: "Sofa" })).attributes).toEqual({ alt: "Sofa" });
  });
  it("keeps what a page needs to look right", () => {
    // Without an address the browser would not draw it as a link.
    expect(clean(element("a", { href: "/orders" })).attributes).toEqual({ href: "about:blank" });
    expect(clean(element("a", { href: "javascript:alert(1)" })).attributes).toEqual({ href: "about:blank" });
    expect(clean(element("use", { href: "#cart" })).attributes).toEqual({ href: "#cart" });
    const embedded = "data:image/png;base64,AAAA";
    expect(clean(element("img", { src: embedded })).attributes).toEqual({ src: embedded });
    expect(clean(element("img", { src: "/sofa.jpg" })).attributes?.src).toMatch(/^data:image\/svg/);
  });
  it("does not let an animation set an address", () => {
    expect(clean(element("animate", { attributeName: "href", to: "https://evil.test" })).attributes).not.toHaveProperty(
      "attributeName",
    );
  });
  it("drops what is not a node", () => {
    const { events } = createCleaner()([snapshot(element("div", {}, [null, "text", { type: 2 }, text("ok")]))]);
    const root = (events[0] as ReplayEvent).data.node as Node;
    expect(root.childNodes[0]?.childNodes).toHaveLength(1);
  });
});

describe("styles", () => {
  it("cannot load anything", () => {
    expect(cleanCss("a{background:url(https://evil.test/x)}")).not.toContain("evil");
    expect(cleanCss("a{background:URL( 'https://evil.test/x' )}")).not.toContain("evil");
    expect(cleanCss('a{background:url("https://evil.test/a)b")}')).not.toContain("evil");
    expect(cleanCss("a{background:\\75rl(https://evil.test/x)}")).not.toContain("evil");
    expect(cleanCss("a{background:\\000075 \\72 l(https://evil.test/x)}")).not.toContain("evil");
    expect(cleanCss("a{background:u\\rl(https://evil.test/x)}")).not.toContain("evil");
    expect(cleanCss('@import "https://evil.test/x.css";')).toMatch(/^@removed/);
    expect(cleanCss('@\\69mport "https://evil.test/x.css";')).toMatch(/^@removed/);
    expect(cleanCss('a{background:image-set("https://evil.test/x" 1x)}')).toContain("removed(");
    expect(cleanCss('a{background:-webkit-image-set("https://evil.test/x" 1x)}')).toContain("removed(");
  });
  it("stays as it was otherwise", () => {
    const css =
      "@media (min-width:600px){.a{color:rgb(1 2 3);mask:url(#m);background:url(data:image/png;base64,AA==)}}";
    expect(cleanCss(css)).toBe(css);
  });
  it("are cleaned wherever they are", () => {
    const css = "a{background:url(https://evil.test/x)}";
    expect(JSON.stringify(clean(element("div", { style: css })))).not.toContain("evil");
    expect(JSON.stringify(clean(element("style", { _cssText: css })))).not.toContain("evil");
    expect(JSON.stringify(clean(element("style", {}, [text(css)])))).not.toContain("evil");
    const events = [
      { type: 3, timestamp: 1, data: { source: 8, id: 1, adds: [{ rule: css }], replace: css } },
      { type: 3, timestamp: 2, data: { source: 13, id: 1, set: { property: "background", value: css } } },
      { type: 3, timestamp: 3, data: { source: 15, id: 1, styles: [{ styleId: 1, rules: [{ rule: css }] }] } },
    ];
    const cleaned = createCleaner()(events);
    expect(cleaned.events).toHaveLength(3);
    expect(JSON.stringify(cleaned)).not.toContain("evil");
  });
});

describe("later changes", () => {
  it("are cleaned like the first picture", () => {
    const link = element("a", { href: "/" });
    const image = element("img", { src: "/a.jpg" });
    const styleText = text("a{}");
    const read = createCleaner();
    read([snapshot(link, image, element("style", {}, [styleText]))]);
    const { events } = read([
      mutation({
        adds: [{ parentId: link.id, nextId: null, node: element("iframe", { src: "https://evil.test" }) }],
        texts: [{ id: styleText.id, value: "a{background:url(https://evil.test)}" }],
        attributes: [
          { id: image.id, attributes: { src: "https://evil.test/a.jpg", onerror: "x()" } },
          { id: link.id, attributes: { href: "https://evil.test", style: { background: "url(https://evil.test)" } } },
          { id: 99_999, attributes: { href: "https://evil.test" } },
        ],
        removes: [],
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("evil");
    expect(events[0]?.data.attributes).toHaveLength(2);
  });
  it("never load a font or draw on a canvas", () => {
    const { events } = createCleaner()([
      { type: 3, timestamp: 1, data: { source: 10, family: "x", fontSource: "url(https://evil.test)" } },
      { type: 3, timestamp: 2, data: { source: 9, id: 1, commands: [{ property: "drawImage", args: [] }] } },
      { type: 6, timestamp: 3, data: { plugin: "x", payload: {} } },
      { type: 3, timestamp: "soon", data: { source: 1 } },
      "nonsense",
    ]);
    expect(events).toEqual([]);
  });
});

it("says what is hidden", () => {
  const read = createCleaner();
  expect(read([snapshot(element("p", {}, [text("Hello")]))]).hidden).toEqual({
    masked: false,
    blocked: false,
    pictures: false,
  });
  expect(
    read([
      snapshot(
        element("input", { value: "••••••" }),
        element("div", { rr_width: "10px", rr_height: "10px" }),
        element("img", { src: "/a.jpg" }),
      ),
    ]).hidden,
  ).toEqual({ masked: true, blocked: true, pictures: true });
});
