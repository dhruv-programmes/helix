import { afterEach, describe, expect, it, vi } from "vitest";
import { createHelix } from "../src/helix.ts";
import type { HelixGlobal } from "../src/types.ts";
import {
  cleanUp,
  expectProblems,
  fakeServer,
  HOST,
  host,
  json,
  KEY,
  noChunks,
  settle,
  startHelix,
  ui,
  widgetConfig,
} from "./helpers.ts";

afterEach(cleanUp);

describe("starting", () => {
  it("leaves the page as it was when the configuration cannot be loaded, and tries again on open()", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const server = fakeServer(widgetConfig());
    server.replies.config = () => json({ error: { message: "This origin is not allowed" } }, 403);
    document.body.innerHTML = "<p>Shop</p>";
    const before = [window.fetch, console.log, XMLHttpRequest.prototype.send, history.pushState];
    const helix = createHelix(noChunks);
    const errors: unknown[] = [];
    helix.on("error", ({ error }) => errors.push(error));
    helix.init({ key: KEY, host: HOST });
    helix.captureException(new Error("too early"));
    await settle();
    expect(document.body.innerHTML).toBe("<p>Shop</p>");
    expect([window.fetch, console.log, XMLHttpRequest.prototype.send, history.pushState]).toEqual(before);
    expect(warn).toHaveBeenCalledExactlyOnceWith("[Helix] The widget is not available: This origin is not allowed");
    expect(errors).toHaveLength(1);

    server.replies.config = () => json({ application: "Shop", config: widgetConfig() });
    helix.open();
    await settle();
    expect(ui().isOpen()).toBe(true);
    helix.destroy();
  });

  it("runs calls made while loading, in order", async () => {
    const server = fakeServer(widgetConfig());
    const helix = createHelix(noChunks);
    helix.init({ key: KEY, host: `${HOST}/` });
    helix.identify({ id: "u_1", email: "ann@shop.test" });
    helix.open({ kind: "general", message: "Hello" });
    expect(host()).toBeNull();
    await settle();
    await ui().submit();
    expect(server.sent[0]?.payload).toMatchObject({ kind: "general", message: "Hello", user: { externalId: "u_1" } });
    helix.destroy();
  });

  it("forgets what one person did when another signs in", async () => {
    // The same person with more details is nobody new.
    for (const [next, isKept] of [
      [{ id: "u_1", name: "Ann" }, true],
      [{ id: "u_2" }, false],
      [null, false],
    ] as const) {
      const { helix, server } = await startHelix({}, { user: { id: "u_1" } });
      const button = document.body.appendChild(document.createElement("button"));
      button.textContent = "Private thing";
      button.click();
      helix.identify(next);
      helix.open();
      ui().write("Broken");
      await ui().submit();
      expect(JSON.stringify(server.sent[0]?.payload.diagnostics).includes("Private thing")).toBe(isKept);
      helix.destroy();
      button.remove();
    }
  });

  it("ignores a second init and a missing key", async () => {
    const { helix, server } = await startHelix();
    helix.init({ key: KEY, host: HOST });
    await settle();
    expect(document.querySelectorAll("[data-helix-widget]")).toHaveLength(1);
    expect(server.fetch).toHaveBeenCalledTimes(1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    createHelix(noChunks).init({ key: "" });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("shows no launcher when hidden, but opens on request", async () => {
    const { helix } = await startHelix({}, { trigger: "hidden" });
    expect(ui().launcher.hidden).toBe(true);
    helix.open();
    expect(ui().panel().classList.contains("alone")).toBe(true);
  });
});

describe("running", () => {
  it("puts itself back when the page replaces its body, but not forever", async () => {
    await startHelix();
    const element = host();
    document.body.replaceChildren();
    await settle();
    expect(host()).toBe(element);
    for (let i = 0; i < 40; i++) {
      element?.remove();
      await settle();
    }
    expect(host()).toBeNull();
  });

  it("never lets a failing listener or call reach the page", async () => {
    const { helix } = await startHelix();
    helix.on("open", () => {
      throw new Error("listener broke");
    });
    helix.on("error", () => {
      throw new Error("error listener broke");
    });
    expect(() => helix.open()).not.toThrow();
    expect(ui().isOpen()).toBe(true);
    // @ts-expect-error: a page without type checks can pass anything.
    expect(() => helix.addContext(null)).not.toThrow();
    expectProblems("listener broke", /./);
  });

  it("stops calling a listener that was removed", async () => {
    const { helix } = await startHelix();
    const listener = vi.fn();
    const remove = helix.on("open", listener);
    remove();
    helix.open();
    expect(listener).not.toHaveBeenCalled();
  });

  it("leaves nothing behind after destroy, also while loading", async () => {
    const before = [console.error, XMLHttpRequest.prototype.open, history.replaceState];
    const { helix, server } = await startHelix();
    helix.open();
    helix.destroy();
    expect(host()).toBeNull();
    expect(window.fetch).toBe(server.fetch);
    expect([console.error, XMLHttpRequest.prototype.open, history.replaceState]).toEqual(before);
    helix.init({ key: KEY, host: HOST });
    helix.destroy();
    await settle();
    expect(host()).toBeNull();
  });
});

describe("script tag", () => {
  const load = async (attributes: Record<string, string>) => {
    const script = document.createElement("script");
    for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
    // Not inserted: the browser would load it. document.currentScript is what the loader looks at.
    script.src = `${HOST}/widget/widget.js`;
    vi.spyOn(document, "currentScript", "get").mockReturnValue(script);
    vi.stubGlobal("__CHUNK_VERSION__", "test");
    vi.resetModules();
    await import("../src/loader.ts");
    await settle();
    return (window as unknown as { Helix: HelixGlobal }).Helix;
  };
  const page = window as unknown as { Helix?: unknown };
  afterEach(() => {
    delete page.Helix;
  });

  it("reads its settings from the tag and replays queued calls", async () => {
    const server = fakeServer(widgetConfig());
    page.Helix = [["open", { kind: "feature", message: "Dark mode" }]];
    const helix = await load({
      "data-key": KEY,
      "data-environment": "production",
      "data-release": "1.2",
      "data-user-id": "u_7",
      "data-user-email": "ann@shop.test",
      "data-trigger": "hidden",
    });
    expect(ui().launcher.hidden).toBe(true);
    await ui().submit();
    expect(server.sent[0]?.payload).toMatchObject({
      kind: "feature",
      message: "Dark mode",
      user: { externalId: "u_7", email: "ann@shop.test" },
      environment: { environment: "production", release: "1.2" },
    });
    helix.push(["close"], ["identify", null]);
    expect(ui().isOpen()).toBe(false);
    // The tag included twice keeps the first widget.
    expect(await load({ "data-key": KEY })).toBe(helix);
    expect(document.querySelectorAll("[data-helix-widget]")).toHaveLength(1);
    helix.destroy();
  });

  it("waits for init() without a key, and then knows its own server", async () => {
    const server = fakeServer(widgetConfig());
    const helix = await load({});
    expect(server.fetch).not.toHaveBeenCalled();
    helix.init({ key: KEY });
    await settle();
    expect(host()).not.toBeNull();
    helix.destroy();
  });
});
