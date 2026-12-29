import { capturedDiagnosticSchema, exceptionBatchSchema } from "@helix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeElement } from "../src/diagnostics/activity.ts";
import { patch } from "../src/patch.ts";
import { resolvePrivacy } from "../src/privacy.ts";
import type { Helix } from "../src/types.ts";
import {
  type ConfigChanges,
  cleanUp,
  expectProblems,
  HOST,
  json,
  settle,
  startHelix,
  ui,
  widgetConfig,
} from "./helpers.ts";

afterEach(cleanUp);

/** Opens the panel, sends a report and returns what the server received. */
async function report(helix: Helix, server: Awaited<ReturnType<typeof startHelix>>["server"]) {
  helix.open();
  ui().write("Something broke");
  await ui().submit();
  const { diagnostics } = server.sent.at(-1)!.payload;
  for (const entry of diagnostics) capturedDiagnosticSchema.strict().parse(entry);
  return diagnostics;
}

describe("patch", () => {
  it("keeps name, length, own properties and toString, and restores the exact property", () => {
    function run(a: number, b: number) {
      return a + b;
    }
    const target = { run: Object.assign(run, { marker: 1 }) };
    const before = Object.getOwnPropertyDescriptor(target, "run");
    const text = String(history.pushState);
    const undo = patch(target, "run", (call) => call());
    const undoHistory = patch(history, "pushState", (call) => call());
    expect(target.run(1, 2)).toBe(3);
    expect([target.run.name, target.run.length, target.run.marker]).toEqual(["run", 2, 1]);
    undo();
    expect(Object.getOwnPropertyDescriptor(target, "run")).toEqual(before);
    undoHistory();
    expect(Object.hasOwn(history, "pushState")).toBe(false);
    expect(String(history.pushState)).toBe(text);
  });

  it("stays out of the way when someone wrapped it afterwards", () => {
    const observe = vi.fn((call: () => unknown) => call());
    const target = { run: () => "original" };
    const undo = patch(target, "run", observe);
    const ours = target.run;
    const theirs = () => `${ours()}+theirs`;
    target.run = theirs;
    undo();
    expect(target.run).toBe(theirs);
    expect(target.run()).toBe("original+theirs");
    expect(observe).not.toHaveBeenCalled();
  });
});

describe("console", () => {
  it("passes every call through unchanged, records it, and restores the console", async () => {
    const log = vi.fn();
    const original = console.log;
    console.log = log;
    try {
      const { helix, server } = await startHelix();
      const cart = { id: 7 };
      console.log("cart", cart);
      expect(log).toHaveBeenCalledExactlyOnceWith("cart", cart);
      expect(log.mock.calls[0]?.[1]).toBe(cart);
      const entries = (await report(helix, server)).filter((entry) => entry.kind === "console");
      expect(entries).toMatchObject([{ level: "info", message: 'cart {"id":7}' }]);
      helix.destroy();
      expect(console.log).toBe(log);
    } finally {
      console.log = original;
    }
  });

  it("keeps the last 200 entries", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const { helix, server } = await startHelix();
    for (let i = 0; i < 260; i++) console.debug(`line ${i}`);
    const entries = (await report(helix, server)).filter((entry) => entry.kind === "console");
    expect(entries).toHaveLength(200);
    expect([entries[0]?.message, entries.at(-1)?.message]).toEqual(["line 60", "line 259"]);
  });
});

describe("network", () => {
  /** Replaces what the widget's own fake server answers for the page's requests. */
  async function withPageFetch(answer: () => Promise<Response>, changes: ConfigChanges = {}) {
    const started = await startHelix(changes);
    started.helix.destroy();
    const own = started.server.fetch;
    const page = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith(HOST) ? own(input, init) : answer(),
    );
    window.fetch = page as typeof window.fetch;
    started.helix.init({ key: "hlx_pub_test", host: HOST });
    await settle();
    return { ...started, page };
  }

  it("records method, stripped address, status and duration, and never headers or bodies", async () => {
    const response = json({ private: "answer body" }, 503);
    const { helix, server, page } = await withPageFetch(async () => response, { privacy: { keepQueryParams: ["id"] } });
    const init = { method: "post", headers: { "x-secret": "header value" }, body: "request body" };
    const result = await window.fetch("https://api.shop.test/pay?id=1&token=abc#x", init);
    expect(result).toBe(response);
    expect(page).toHaveBeenLastCalledWith("https://api.shop.test/pay?id=1&token=abc#x", init);
    const all = await report(helix, server);
    const entries = all.filter((entry) => entry.kind === "network");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: "error",
      data: { method: "POST", url: "https://api.shop.test/pay?id=1", status: 503 },
    });
    expect(entries[0]?.message).toMatch(/^POST https:\/\/api\.shop\.test\/pay\?id=1 503 in \d+ ms$/);
    expect(JSON.stringify(all)).not.toMatch(/header value|request body|answer body|abc/);
    helix.destroy();
    expect(window.fetch).toBe(page);
  });

  it("rejects with the same error and records the failure", async () => {
    const failure = new TypeError("Failed to fetch");
    const { helix, server } = await withPageFetch(() => Promise.reject(failure));
    await expect(window.fetch("/api/stock")).rejects.toBe(failure);
    const entries = (await report(helix, server)).filter((entry) => entry.kind === "network");
    expect(entries).toMatchObject([{ level: "error", data: { status: null } }]);
    expect(entries[0]?.message).toContain("failed");
  });

  it("shows a request that never got an answer, and tells an aborted one apart", async () => {
    const controller = new AbortController();
    const { helix, server } = await withPageFetch(
      () =>
        new Promise((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
        }),
    );
    const aborted = window.fetch("/api/search", { signal: controller.signal }).catch(() => "aborted");
    controller.abort();
    expect(await aborted).toBe("aborted");
    void window.fetch("/api/slow");
    const messages = (await report(helix, server)).filter((e) => e.kind === "network").map((e) => e.message);
    expect(messages[0]).toMatch(/\/api\/search aborted in/);
    expect(messages[1]).toMatch(/\/api\/slow \(no answer yet\)$/);
  });

  it("keeps the last 100 requests and leaves out requests to HELIX", async () => {
    const { helix, server } = await withPageFetch(async () => json({}));
    for (let i = 0; i < 130; i++) await window.fetch(`/api/${i}`);
    const entries = (await report(helix, server)).filter((entry) => entry.kind === "network");
    expect(entries).toHaveLength(100);
    expect(entries.some((entry) => entry.message.includes(HOST))).toBe(false);
  });

  it("observes XMLHttpRequest once per request, also when the object is reused", async () => {
    const send = XMLHttpRequest.prototype.send;
    const open = XMLHttpRequest.prototype.open;
    // Stands in for the network: open() and send() do nothing until the test says how the request ended.
    XMLHttpRequest.prototype.open = vi.fn();
    XMLHttpRequest.prototype.send = vi.fn();
    try {
      const { helix, server } = await startHelix();
      const xhr = new XMLHttpRequest();
      const status = vi.spyOn(xhr, "status", "get");
      for (const code of [200, 404]) {
        xhr.open("GET", `https://api.shop.test/poll?n=${code}`);
        xhr.send();
        status.mockReturnValue(code);
        xhr.dispatchEvent(new ProgressEvent("loadend", { loaded: 12 }));
      }
      const entries = (await report(helix, server)).filter((entry) => entry.kind === "network");
      expect(entries.map(({ level, data }) => [level, data.status, data.size, data.url])).toEqual([
        ["info", 200, 12, "https://api.shop.test/poll"],
        ["warn", 404, 12, "https://api.shop.test/poll"],
      ]);
    } finally {
      XMLHttpRequest.prototype.send = send;
      XMLHttpRequest.prototype.open = open;
    }
  });
});

describe("activity", () => {
  const privacy = (changes: Partial<ReturnType<typeof widgetConfig>["privacy"]> = {}) =>
    resolvePrivacy(widgetConfig({ privacy: changes }).privacy);
  const element = (html: string, selector = "[data-target]") => {
    document.body.innerHTML = html;
    return document.querySelector(selector) as Element;
  };

  it("names controls the way a person would, and never by what was typed", () => {
    const cases: [string, string][] = [
      ["<button><b data-target>Pay</b> now</button>", 'button "Pay now"'],
      ["<a href='/x' data-target>Terms</a>", 'link "Terms"'],
      ["<label>Card <input data-target value='4242'></label>", 'text field "Card"'],
      ["<input type=checkbox data-target aria-label='Gift wrap'>", 'checkbox "Gift wrap"'],
      ["<textarea data-target name=note>typed words</textarea>", 'text field "note"'],
      ["<div contenteditable='true'><a href='#' data-target>typed link</a></div>", "text field"],
      ["<div id=card data-target>Ann Lee, 12 High Street</div>", "div #card"],
    ];
    for (const [html, expected] of cases) {
      expect(describeElement(element(html), privacy())?.message, html).toBe(expected);
    }
  });

  it("hides masked text and skips blocked elements", () => {
    const html = "<button class=name data-target>Ann Lee</button>";
    expect(describeElement(element(html), privacy({ maskSelectors: [".name"] }))?.message).toBe("button (text hidden)");
    expect(describeElement(element(html), privacy({ maskAllText: true }))?.message).toBe("button (text hidden)");
    expect(describeElement(element(html), privacy({ blockSelectors: [".name"] }))).toBeNull();
    // What was chosen stays private, whichever part of the choice is clicked.
    for (const choice of [
      '<div role="option" data-target>Diabetes</div>',
      '<label data-target><input type="radio" name="illness">Diabetes</label>',
      '<label><input type="radio" name="illness" data-target>Diabetes</label>',
    ])
      expect(describeElement(element(choice), privacy())?.message, choice).not.toContain("Diabetes");
    expect(describeElement(element("<p data-helix-block><button data-target>x</button></p>"), privacy())).toBeNull();
    const inside = (host: string) => {
      const root = element(host).attachShadow({ mode: "open" });
      root.innerHTML = "<button>Ann Lee</button>";
      return root.querySelector("button")!;
    };
    expect(describeElement(inside("<div data-target data-helix-block></div>"), privacy())).toBeNull();
    expect(describeElement(inside("<div data-target data-helix-mask></div>"), privacy())?.message).toBe(
      "button (text hidden)",
    );
  });

  it("masks everything when a configured selector is broken", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const strict = privacy({ maskSelectors: [".name", "div[["] });
    expect(strict).toMatchObject({ maskAll: true, canRecord: false });
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it("records the last 50 clicks and page changes, without the widget's own", async () => {
    document.body.innerHTML = "<button id=buy>Buy</button>";
    const { helix, server } = await startHelix();
    history.pushState({}, "", "/cart?token=1");
    history.replaceState({ scroll: 5 }, "", "/cart?token=2");
    for (let i = 0; i < 60; i++) document.getElementById("buy")?.click();
    history.pushState({}, "", "/checkout#pay");
    ui().launcher.click();
    const entries = (await report(helix, server)).filter((e) => e.kind === "interaction" || e.kind === "navigation");
    expect(entries).toHaveLength(50);
    expect(entries.at(-1)).toMatchObject({ kind: "navigation", message: `Went to ${location.origin}/checkout` });
    expect(new Set(entries.slice(0, -1).map((entry) => entry.message))).toEqual(new Set(['Clicked button "Buy"']));
    helix.destroy();
    expect(Object.hasOwn(history, "pushState")).toBe(false);
  });
});

describe("exceptions", () => {
  const fail = (message: string) => {
    const error = new Error(message);
    window.dispatchEvent(new ErrorEvent("error", { error, message }));
  };
  const unhandled = (reason: unknown) =>
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason, promise: Promise.resolve() }));

  it("sends errors in one batch, each once, that the contract accepts", async () => {
    vi.useFakeTimers();
    const { helix, server } = await startHelix({}, { release: "1.4.0", environment: "production" });
    helix.addContext({ cart: "c_1", apiKey: "k" });
    for (let i = 0; i < 5; i++) fail("Cannot read total");
    unhandled("plain reason");
    helix.captureException(new RangeError("declined"), { extra: { step: 3 } });
    fail("Script error.");
    expect(server.errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(server.errors).toHaveLength(1);
    const { exceptions } = exceptionBatchSchema.parse(server.errors[0]);
    expect(exceptions.map(({ type, message, handled }) => [type, message, handled])).toEqual([
      ["Error", "Cannot read total", false],
      ["Error", "plain reason", false],
      ["RangeError", "declined", true],
    ]);
    expect(exceptions[2]).toMatchObject({
      extra: { cart: "c_1", apiKey: "[redacted]", step: 3 },
      environment: { release: "1.4.0", environment: "production" },
    });
  });

  it("sends at most 20 different errors per page view", async () => {
    vi.useFakeTimers();
    const { server } = await startHelix();
    for (let i = 0; i < 50; i++) fail(`different ${i}`);
    await vi.advanceTimersByTimeAsync(5_000);
    const total = server.errors.reduce<number>(
      (sum, batch) => sum + exceptionBatchSchema.parse(batch).exceptions.length,
      0,
    );
    expect(total).toBe(20);
  });

  it("stops after a failed delivery, even when the page reports our own failure back to us", async () => {
    vi.useFakeTimers();
    const { helix, server } = await startHelix();
    server.replies.errors = () => json({ error: { code: "unavailable", message: "Down" } }, 503);
    helix.on("error", ({ error }) => helix.captureException(error));
    fail("first");
    await vi.advanceTimersByTimeAsync(60_000);
    fail("second");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.errors).toHaveLength(1);
    expectProblems("Down");
  });

  it("sends what is waiting when the page closes", async () => {
    vi.useFakeTimers();
    const { server } = await startHelix();
    fail("last words");
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(server.errors).toHaveLength(1);
    expect(server.fetch.mock.lastCall?.[1]).toMatchObject({ keepalive: true });
  });

  it("sends nothing on its own when sampled out, but keeps the error for a report", async () => {
    vi.useFakeTimers();
    const { helix, server } = await startHelix({}, { errorSampleRate: 0 });
    fail("quiet");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(server.errors).toHaveLength(0);
    expect((await report(helix, server)).filter((entry) => entry.kind === "exception")).toHaveLength(1);
  });
});

it("touches nothing when the application captures nothing", async () => {
  const before = [console.log, console.error, XMLHttpRequest.prototype.open, history.pushState];
  const { server } = await startHelix({ captureConsole: false, captureNetwork: false, captureExceptions: false });
  expect([console.log, console.error, XMLHttpRequest.prototype.open, history.pushState]).toEqual(before);
  expect(window.fetch).toBe(server.fetch);
});
