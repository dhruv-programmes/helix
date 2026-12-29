import { record as rrweb } from "@rrweb/record";
import { gunzipSync, strFromU8 } from "fflate";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolvePrivacy } from "../src/privacy.ts";
import type { RecorderChunk } from "../src/recorder.ts";
import { startRecorder } from "../src/recorder.ts";
import { gzipJsonArray } from "../src/recording/compress.ts";
import { createRollingBuffer } from "../src/recording/rolling.ts";
import { cleanUp, expectProblems, noChunks, settle, startHelix, ui, widgetConfig } from "./helpers.ts";

afterEach(cleanUp);

const gunzip = async (blob: Blob) => strFromU8(gunzipSync(new Uint8Array(await blob.arrayBuffer())));

describe("rolling buffer", () => {
  const META = 4;
  it("always starts at a full snapshot and covers at least the window", () => {
    const buffer = createRollingBuffer(60_000, 1_000_000);
    for (let t = 0; t <= 200_000; t += 1_000) {
      const checkout = t % 20_000 === 0;
      if (checkout) buffer.push({ type: META, timestamp: t }, t > 0);
      buffer.push({ type: 3, timestamp: t }, false);
    }
    const { startedAt, events } = buffer.read();
    expect(startedAt).toBe(140_000);
    expect(JSON.parse(events[0] as string)).toEqual({ type: META, timestamp: 140_000 });
  });

  it("stays within its memory limit and says when one snapshot is too much", () => {
    const buffer = createRollingBuffer(60_000, 10_000);
    const event = (type: number, size: number) => ({ type, timestamp: 1, data: "x".repeat(size) });
    for (let i = 0; i < 20; i++) {
      expect(buffer.push(event(META, 3_000), true)).toBe(true);
      expect(buffer.chars()).toBeLessThanOrEqual(10_000);
    }
    expect(buffer.push(event(META, 11_000), true)).toBe(false);
    expect(buffer.read().events).toHaveLength(1);
  });
});

it("compresses to a gzip JSON array, also when it is empty or large", async () => {
  expect(JSON.parse(await gunzip(await gzipJsonArray([])))).toEqual([]);
  const items = Array.from({ length: 300 }, (_, i) => ({ i, text: "é你x".repeat(300) }));
  const blob = await gzipJsonArray(items.map((item) => JSON.stringify(item)));
  expect(blob.type).toBe("application/gzip");
  expect(JSON.parse(await gunzip(blob))).toEqual(items);
});

describe("recorder", () => {
  beforeAll(() => {
    // Interfaces every browser has and happy-dom only half declares; rrweb looks for them when it starts.
    for (const [name, sample] of [
      ["NodeList", document.childNodes],
      ["DOMTokenList", document.body.classList],
    ] as const) {
      Object.defineProperty(window, name, { configurable: true, value: sample.constructor });
    }
    // rrweb reads text through Node.prototype. In happy-dom that getter is empty and only the subclasses answer,
    // which would make every "is not in the recording" check below pass for the wrong reason.
    Object.defineProperty(Node.prototype, "textContent", {
      configurable: true,
      get(this: Node) {
        let prototype = Object.getPrototypeOf(this);
        while (prototype && !Object.hasOwn(prototype, "textContent")) prototype = Object.getPrototypeOf(prototype);
        const own =
          prototype === Node.prototype ? undefined : Object.getOwnPropertyDescriptor(prototype, "textContent");
        return own?.get?.call(this) ?? null;
      },
    });
  });
  /** Records the page with the real rrweb and returns everything it would send, as text. */
  async function record(
    html: string,
    act: (startAgain: () => void) => void,
    privacy: Partial<ReturnType<typeof widgetConfig>["privacy"]> = {},
  ) {
    document.body.innerHTML = html;
    // rrweb opens an empty frame to find DOM functions nobody has patched, and uses the page's own without one.
    const create = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      if (tag === "iframe") throw new Error("happy-dom does not load frames here");
      return create(tag);
    });
    const onError = vi.fn();
    const recorder = startRecorder({
      privacy: resolvePrivacy(widgetConfig({ privacy }).privacy),
      onError,
      onGiveUp: () => {
        throw new Error("gave up");
      },
    });
    act(() => rrweb.takeFullSnapshot(true));
    // Mutation observers and rrweb's own batching run on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await recorder.export();
    recorder.stop();
    expect(onError).not.toHaveBeenCalled();
    expect(await recorder.export()).toBeNull();
    const text = await gunzip(result!.blob);
    return { text, events: JSON.parse(text) as { type: number }[], result: result! };
  }
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const type = (id: string, value: string) => {
    const field = byId<HTMLInputElement>(id);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };

  it("records the page but nothing that was typed, hidden or preset in a field", async () => {
    history.replaceState({}, "", "/cart?session=tok_123#frag");
    const { text, events, result } = await record(
      `<h1>Your cart</h1>
       <a id=link href="/reset?token=tok_456">Reset</a>
       <input id=name value="preset name"><input id=pw type=password value="preset pw">
       <input type=hidden name=csrf value="csrf_789"><input id=card autocomplete="billing cc-number">
       <textarea id=note>preset note</textarea>
       <div id=editor contenteditable=true>draft words</div>
       <p data-helix-mask title="masked title">masked text</p>
       <section class=private><b>blocked text</b></section>`,
      () => {
        byId<HTMLInputElement>("name").value = "";
        type("name", "typed name");
        type("pw", "typed pw");
        type("card", "4242424242424242");
        type("note", "typed note");
        byId("editor").append("typed words");
        byId("link").setAttribute("href", "/reset?token=tok_later");
        const added = document.createElement("p");
        added.innerHTML = '<input value="late value"><span>visible news</span>';
        document.body.append(added);
      },
      { blockSelectors: [".private"] },
    );
    expect(events[0]?.type).toBe(4);
    for (const visible of ["Your cart", "visible news", "Reset", "/cart"]) expect(text).toContain(visible);
    expect(text).not.toMatch(/tok_|frag|preset|typed|csrf_789|4242|draft words|masked t|blocked text|late value/);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(result.durationMs)).toBe(true);
  });

  it("masks what a masked component renders in its shadow root, also later", async () => {
    const { text } = await record(
      `<x-card id=card data-helix-mask></x-card><x-card id=open></x-card>`,
      (startAgain) => {
        const [masked, open] = ["card", "open"].map((id) => byId(id).attachShadow({ mode: "open" }));
        masked!.innerHTML = `<p title="hidden title">hidden first</p>`;
        open!.innerHTML = "<p>shown text</p>";
        // A second look at the page, now with both components in it, then changes inside them.
        startAgain();
        masked!.querySelector("p")!.firstChild!.nodeValue = "hidden second";
        masked!.append(Object.assign(document.createElement("b"), { textContent: "hidden third" }));
      },
    );
    expect(text).toContain("shown text");
    expect(text).not.toMatch(/hidden/);
  });

  it("leaves the query out of every address, also of pictures", async () => {
    const { text } = await record(
      `<img src="/a.png?sig=tok_1" srcset="/a.png?sig=tok_2 1x, /b.png?sig=tok_3 2x"><video poster="/c.png?sig=tok_4"></video>
       <div style="background: url('/d.png?sig=tok_5')"></div><embed src="/e?sig=tok_6"><object data="/f?sig=tok_7"></object>
       <img id=late src="data:image/gif;base64,R0lGOD"><svg><use href="#icon-pay"></use></svg>`,
      () => byId("late").setAttribute("src", "/g.png?sig=tok_8"),
    );
    for (const kept of ["/a.png 1x", "/b.png 2x", "/c.png", "R0lGOD", "#icon-pay", "/g.png"])
      expect(text).toContain(kept);
    expect(text).not.toMatch(/tok_/);
  });

  it("masks all text, tooltips and button labels when asked to", async () => {
    const { text } = await record(
      `<h1>Ann Lee</h1><img alt="Ann portrait"><button title="Call Ann">Call</button><input type=submit value="Pay Ann">`,
      () => {},
      { maskAllText: true },
    );
    expect(text).not.toMatch(/Ann|Call/);
  });
});

describe("consent", () => {
  const recording = () => {
    const recorder = {
      stop: vi.fn(),
      export: vi.fn(async () => ({
        blob: new Blob(["gz"], { type: "application/gzip" }),
        startedAt: 5,
        durationMs: 9,
      })),
    };
    const startRecorder = vi.fn<RecorderChunk["startRecorder"]>(() => recorder);
    return { recorder, startRecorder, chunks: { ...noChunks, recorder: vi.fn(async () => ({ startRecorder })) } };
  };
  const box = () => ui().get<HTMLInputElement>("input[name=helix-recording]");
  const tick = async (checked: boolean) => {
    box().checked = checked;
    box().dispatchEvent(new Event("change"));
    await settle();
  };

  it("ask: loads and records only after the person agrees, shows it, and stops once sent", async () => {
    const { recorder, startRecorder, chunks } = recording();
    const { helix, server } = await startHelix({ recording: "ask" }, { chunks, trigger: "hidden" });
    // The site can bring up the question but cannot answer it.
    helix.startRecording();
    await settle();
    expect(chunks.recorder).not.toHaveBeenCalled();
    expect([ui().isOpen(), box().checked]).toEqual([true, false]);
    await tick(true);
    expect(startRecorder).toHaveBeenCalledOnce();
    expect(ui().get(".check").textContent).toMatch(/Recording since .+Close this window/);
    helix.close();
    expect(ui().launcher.hidden).toBe(false);
    expect(ui().launcher.getAttribute("aria-label")).toBe("Recording. Finish report");
    ui().launcher.click();
    ui().write("Watch this");
    await ui().submit();
    expect(server.sent[0]?.payload).toMatchObject({
      recording: { startedAt: 5, durationMs: 9 },
      recordingConsent: true,
    });
    expect((server.sent[0]!.form.get("recording") as File).type).toBe("application/gzip");
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(ui().launcher.hidden).toBe(true);
  });

  it("ask: taking consent back discards the recording", async () => {
    const { recorder, chunks } = recording();
    const { helix, server } = await startHelix({ recording: "ask" }, { chunks });
    helix.open();
    await tick(true);
    await tick(false);
    expect(recorder.stop).toHaveBeenCalledOnce();
    ui().write("No video");
    await ui().submit();
    expect(server.sent[0]?.payload).toMatchObject({ recording: null, recordingConsent: false });
    expect(server.sent[0]?.form.has("recording")).toBe(false);
  });

  it("ask: consent withdrawn while the recorder loads never starts it", async () => {
    const { startRecorder, chunks } = recording();
    let arrive = () => {};
    chunks.recorder.mockImplementation(() => new Promise((resolve) => (arrive = () => resolve({ startRecorder }))));
    const { helix } = await startHelix({ recording: "ask" }, { chunks });
    helix.open();
    await tick(true);
    await tick(false);
    arrive();
    await settle();
    expect(startRecorder).not.toHaveBeenCalled();
    expect(box().checked).toBe(false);
  });

  it("ask: says so when recording is impossible on this page", async () => {
    const { helix } = await startHelix({ recording: "ask" });
    helix.open();
    await tick(true);
    expect(box().checked).toBe(false);
    expect(ui().status()).toBe("Recording is not available here.");
    expectProblems(/recorder was not expected/);
  });

  it("always: records from the start, and the person can leave it out", async () => {
    const { startRecorder, chunks } = recording();
    const { helix, server } = await startHelix({ recording: "always" }, { chunks });
    expect(startRecorder).toHaveBeenCalledOnce();
    expect(server.fetch).toHaveBeenCalledTimes(1);
    helix.open();
    expect(box().checked).toBe(true);
    ui().write("One");
    await ui().submit();
    ui().button("Send another").click();
    await tick(false);
    ui().write("Two");
    await ui().submit();
    expect(server.sent.map(({ payload }) => payload.recordingConsent)).toEqual([true, false]);
  });

  it.each(["globalPrivacyControl", "doNotTrack"])("never records with %s", async (signal) => {
    const { chunks } = recording();
    Object.defineProperty(navigator, signal, { configurable: true, value: signal === "doNotTrack" ? "1" : true });
    try {
      for (const mode of ["always", "ask"] as const) {
        const { helix } = await startHelix({ recording: mode }, { chunks });
        helix.open();
        expect(ui().get<HTMLElement>("label:has(input[name=helix-recording])").hidden).toBe(true);
        helix.destroy();
      }
      expect(chunks.recorder).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, signal);
    }
  });

  it("off: never loads the recorder", async () => {
    const { chunks } = recording();
    const { helix } = await startHelix({ recording: "off" }, { chunks });
    helix.startRecording();
    await settle();
    expect(chunks.recorder).not.toHaveBeenCalled();
  });
});
