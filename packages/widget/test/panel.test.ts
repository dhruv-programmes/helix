import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chunks } from "../src/chunks.ts";
import { cleanUp, expectProblems, json, noChunks, press, settle, startHelix, ui } from "./helpers.ts";

beforeEach(() => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});
afterEach(cleanUp);

const file = (name: string, size: number, type = "text/plain") => {
  const out = new File(["x"], name, { type });
  Object.defineProperty(out, "size", { value: size });
  return out;
};
const drop = (files: File[]) => {
  const event = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files } });
  ui().panel().dispatchEvent(event);
  return event;
};

describe("opening and closing", () => {
  it("focuses the message, closes on Escape and gives the focus back", async () => {
    const button = document.createElement("button");
    document.body.append(button);
    const { helix } = await startHelix();
    const events: string[] = [];
    helix.on("open", ({ kind }) => events.push(`open ${kind}`));
    helix.on("close", () => events.push("close"));
    button.focus();
    helix.open({ kind: "feature" });
    expect(ui().root.activeElement).toBe(ui().message());
    expect(ui().launcher.getAttribute("aria-expanded")).toBe("true");
    const onPage = vi.fn();
    document.addEventListener("keydown", onPage);
    press(ui().message(), "Escape");
    document.removeEventListener("keydown", onPage);
    expect(ui().isOpen()).toBe(false);
    expect(document.activeElement).toBe(button);
    // The page behind must not react to the same key.
    expect(onPage).not.toHaveBeenCalled();
    expect(events).toEqual(["open feature", "close"]);
  });

  it("keeps Tab inside the panel in both directions", async () => {
    const { helix } = await startHelix();
    helix.open();
    const { get, root, send } = ui();
    const first = get("header button");
    send().focus();
    expect(press(send(), "Tab").defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(first);
    expect(press(first, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(send());
    ui().message().focus();
    expect(press(ui().message(), "Tab").defaultPrevented).toBe(false);
  });

  it("opens without animation from the keyboard only", async () => {
    await startHelix();
    const { launcher } = ui();
    launcher.dispatchEvent(new MouseEvent("click", { detail: 0 }));
    expect(ui().panel().hasAttribute("data-instant")).toBe(true);
    launcher.dispatchEvent(new MouseEvent("click", { detail: 1 }));
    expect(ui().isOpen()).toBe(false);
    launcher.dispatchEvent(new MouseEvent("click", { detail: 1 }));
    expect(ui().panel().hasAttribute("data-instant")).toBe(false);
  });

  it("only asks for the kind when there is a choice", async () => {
    const { helix } = await startHelix({ kinds: ["general"] });
    helix.open({ kind: "bug" });
    expect(ui().get<HTMLElement>(".kinds").hidden).toBe(true);
    expect(ui().get("label[for]").textContent).toBe("What would you like to tell us?");
  });

  it("uses replaced texts, the page's direction and a readable accent", async () => {
    document.documentElement.style.direction = "rtl";
    try {
      const { helix } = await startHelix(
        { accent: "#ffd400", theme: "dark" },
        { strings: { title: "Rückmeldung", send: "Senden" } },
      );
      helix.open();
      const frame = ui().get(".frame");
      expect(frame).toMatchObject({ dir: "rtl", dataset: { theme: "dark" } });
      expect(frame.hasAttribute("lang")).toBe(false);
      expect(frame.style.getPropertyValue("--on-accent")).toBe("#000000");
      expect([ui().get("h2").textContent, ui().send().textContent]).toEqual(["Rückmeldung", "Senden"]);
    } finally {
      document.documentElement.style.direction = "";
    }
  });
});

describe("sending", () => {
  it("sends the form and says so", async () => {
    const { helix, server } = await startHelix(
      {
        customFields: [
          { key: "area", label: "Area", type: "select", options: ["Cart", "Search"], required: true },
          { key: "urgent", label: "Urgent", type: "checkbox", options: [], required: false },
          { key: "order", label: "Order", type: "text", options: [], required: false },
        ],
      },
      { user: { id: "u_1", name: "Ann" }, release: "9f2c", environment: "staging" },
    );
    const submitted = vi.fn();
    helix.on("submitted", submitted);
    helix.open();
    ui().write("Checkout is stuck");
    ui().get<HTMLSelectElement>("select").value = "Cart";
    ui().get<HTMLInputElement>("input[name=helix-urgent]").checked = true;
    ui().get<HTMLInputElement>("input[type=email]").value = "ann@shop.test";
    await ui().submit();
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0]?.payload).toMatchObject({
      kind: "bug",
      message: "Checkout is stuck",
      user: { externalId: "u_1", name: "Ann", email: "ann@shop.test" },
      customFields: { area: "Cart", urgent: true },
      environment: { environment: "staging", release: "9f2c" },
      recordingConsent: false,
    });
    expect(submitted).toHaveBeenCalledExactlyOnceWith({ id: "fb_1", kind: "bug" });
    expect(ui().get<HTMLElement>(".done").hidden).toBe(false);
    expect(ui().root.activeElement?.textContent).toBe("Thank you, your message was sent");
    ui().button("Send another").click();
    expect(ui().message().value).toBe("");
    expect(ui().root.activeElement).toBe(ui().message());
  });

  it("points at what is missing and does not send", async () => {
    const { helix, server } = await startHelix({
      askEmail: "required",
      customFields: [{ key: "terms", label: "I agree", type: "checkbox", options: [], required: true }],
    });
    helix.open();
    await ui().submit();
    const problems = () =>
      [...ui().root.querySelectorAll<HTMLElement>(".problem:not([hidden])")].map((p) => p.textContent);
    expect(problems()).toEqual(["Write a short message first.", "Fill in “I agree”.", "Enter your email address."]);
    expect(ui().root.activeElement).toBe(ui().message());
    const describedBy = ui().message().getAttribute("aria-describedby") as string;
    expect(ui().get(`#${describedBy}`).textContent).toBe("Write a short message first.");
    ui().write("Hello");
    ui().get<HTMLInputElement>("input[name=helix-terms]").checked = true;
    ui().get<HTMLInputElement>("input[type=email]").value = "ann@";
    await ui().submit();
    expect(problems()).toEqual(["Enter an email address like name@example.com."]);
    expect(server.sent).toHaveLength(0);
  });

  it("keeps the text after a failure and retries with the same id", async () => {
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("It broke");
    server.replies.feedback = () => Promise.reject(new TypeError("Failed to fetch"));
    await ui().submit();
    expect(ui().status()).toBe("It could not be sent. Your text is still here. Try again.");
    expect([ui().message().value, ui().send().textContent]).toEqual(["It broke", "Try again"]);
    // Closing and opening again is still the same report.
    helix.close();
    helix.open();
    server.replies.feedback = () => json({ id: "fb_9" });
    await ui().submit();
    const [first, second] = server.sent.map(({ payload }) => payload.submissionId);
    expect(second).toBe(first);
    expectProblems("Failed to fetch");
  });

  it("uses a new id once the text changed, so the server cannot mistake it for the old report", async () => {
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("It broke");
    server.replies.feedback = () => json({ error: { message: "Try later" } }, 500);
    await ui().submit();
    ui().write("It broke again, and now I know why");
    await ui().submit();
    expect(new Set(server.sent.map(({ payload }) => payload.submissionId)).size).toBe(2);
    expectProblems("Try later", "Try later");
  });

  it.each([
    [413, "This is too large to send. Remove a file or the recording and try again."],
    [429, "Too many messages were sent at once. Wait a minute, then try again."],
    [403, "It was not accepted: This site may not send feedback"],
  ])("explains status %i", async (status, text) => {
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("It broke");
    server.replies.feedback = () => json({ error: { message: "This site may not send feedback" } }, status);
    await ui().submit();
    expect(ui().status()).toBe(text);
    expectProblems("This site may not send feedback");
  });

  it("sends once however often it is pressed", async () => {
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("It broke");
    press(ui().message(), "Enter", { ctrlKey: true });
    press(ui().message(), "Enter", { ctrlKey: true });
    expect(ui().status()).toBe("Sending…");
    expect(ui().send().getAttribute("aria-disabled")).toBe("true");
    await ui().submit();
    expect(server.sent).toHaveLength(1);
  });

  it("notices being offline and coming back", async () => {
    const { helix, server } = await startHelix();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    helix.open();
    ui().write("It broke");
    await ui().submit();
    expect(ui().status()).toBe("You are offline. Your text is saved, so you can send it later.");
    expect(server.sent).toHaveLength(0);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    expect(ui().status()).toBe("You are connected again.");
    await ui().submit();
    expect(server.sent).toHaveLength(1);
  });
});

describe("drafts", () => {
  it("survive closing and reloading, and end when the report is sent", async () => {
    const first = await startHelix();
    first.helix.open({ kind: "feature" });
    ui().write("Half a thought");
    first.helix.close();
    first.helix.open();
    expect(ui().message().value).toBe("Half a thought");
    first.helix.destroy();

    const second = await startHelix();
    second.helix.open({ message: "Prefilled by the site" });
    expect(ui().message().value).toBe("Half a thought");
    expect(ui().get<HTMLInputElement>("input[value=feature]").checked).toBe(true);
    await ui().submit();
    second.helix.destroy();

    const third = await startHelix();
    third.helix.open({ message: "Prefilled by the site" });
    expect(ui().message().value).toBe("Prefilled by the site");
  });

  it("do without storage", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("Still works");
    await ui().submit();
    expect(server.sent).toHaveLength(1);
  });
});

describe("what will be sent", () => {
  it("shows the exact data and lets each kind of diagnostics be removed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { helix, server } = await startHelix({}, { user: { email: "ann@shop.test" } });
    console.warn("Low stock");
    helix.addContext({ cart: "c_1" });
    helix.open();
    // The site already knows the address, so nobody has to type it.
    expect(ui().get<HTMLElement>("input[type=email]").closest<HTMLElement>(".field")?.hidden).toBe(true);
    ui().write("It broke");
    const [outer, raw] = ui().root.querySelectorAll("details");
    for (const details of [outer, raw]) {
      details!.open = true;
      details!.dispatchEvent(new Event("toggle"));
    }
    const shown = () => ui().get("pre").textContent as string;
    expect(JSON.parse(shown())).toMatchObject({ message: "It broke", user: { email: "ann@shop.test" } });
    expect(shown()).toContain("Low stock");
    const box = ui().get<HTMLInputElement>("input[name=sentConsole]");
    expect(box.parentElement?.textContent).toBe("Messages from the page (1)");
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(shown()).not.toContain("Low stock");
    const preview = JSON.parse(shown());
    await ui().submit();
    const { submissionId: _, ...sent } = server.sent[0]!.payload;
    const { submissionId: __, ...promised } = preview;
    expect(sent).toEqual(promised);
    expect(sent.diagnostics.map((entry) => entry.data)).toContainEqual({ cart: "c_1" });
  });

  it("leaves out what happens after the panel opened", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { helix, server } = await startHelix();
    helix.open();
    ui().write("It broke");
    console.info("later");
    await ui().submit();
    expect(JSON.stringify(server.sent[0]?.payload)).not.toContain("later");
  });
});

describe("files", () => {
  it("takes up to five files of 10 MB and can remove them", async () => {
    const { helix, server } = await startHelix();
    helix.open();
    expect(drop([file("huge.zip", 11 * 1024 * 1024)]).defaultPrevented).toBe(true);
    expect(ui().status()).toMatch(/^“huge\.zip” is larger than 10\s?MB\. Choose a smaller file\.$/);
    drop([1, 2, 3, 4, 5, 6].map((n) => file(`${n}.txt`, 10)));
    expect(ui().status()).toBe("You can attach up to 5 files.");
    ui().button("Remove 2.txt").click();
    expect(ui().root.activeElement?.getAttribute("aria-label")).toBe("Remove 3.txt");
    ui().write("See files");
    await ui().submit();
    const names = server.sent[0]?.form.getAll("file").map((part) => (part as File).name);
    expect(names).toEqual(["1.txt", "3.txt", "4.txt", "5.txt"]);
  });

  it("ignores dropped files when attachments and screenshots are off, without leaving the page", async () => {
    const { helix } = await startHelix({ attachments: false, screenshots: false });
    helix.open();
    expect(drop([file("a.txt", 1)]).defaultPrevented).toBe(true);
    expect(ui().get<HTMLElement>(".files").hidden).toBe(true);
    expect(ui().root.querySelector(".composer button")).toBeNull();
  });
});

describe("screenshots", () => {
  const blob = new Blob(["pixels"], { type: "image/webp" });
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;

  /** Pretends to be a browser that can share the tab. */
  function allowCapture(answer: () => Promise<MediaStream>) {
    const getDisplayMedia = vi.fn(answer);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia } });
    return getDisplayMedia;
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
  const editor = (result: Blob | null): Chunks => ({
    ...noChunks,
    capture: async () => ({
      openEditor: vi.fn(async (source, { onImage }) => {
        expect(ui().root.host.hasAttribute("data-capturing")).toBe(source === stream);
        onImage();
        expect(ui().root.host.hasAttribute("data-capturing")).toBe(false);
        const canvas = document.createElement("canvas");
        return result && { blob: result, preview: canvas, image: canvas, drawing: { shapes: [], crop: null } };
      }),
    }),
  });

  it("hides the widget while the picture is taken, ends the sharing and attaches the result", async () => {
    const getDisplayMedia = allowCapture(async () => stream);
    const { helix, server } = await startHelix({}, { chunks: editor(blob) });
    helix.open();
    ui().button("Take a screenshot").click();
    expect(ui().root.host.hasAttribute("data-capturing")).toBe(true);
    await settle();
    expect(getDisplayMedia.mock.calls[0]).toMatchObject([{ preferCurrentTab: true, audio: false }]);
    expect(track.stop).toHaveBeenCalled();
    ui().write("Look");
    await ui().submit();
    expect((server.sent[0]!.form.get("screenshot") as File).type).toBe("image/webp");
  });

  it("offers another way when the person declines, and shows the widget again", async () => {
    allowCapture(() => Promise.reject(new DOMException("No", "NotAllowedError")));
    const { helix } = await startHelix({}, { chunks: editor(blob) });
    helix.open();
    ui().button("Take a screenshot").click();
    await settle();
    expect(ui().status()).toBe("No screenshot was taken. You can add or paste an image instead.");
    expect(ui().root.host.hasAttribute("data-capturing")).toBe(false);
    expect(ui().button("Add an image").hidden).toBe(false);
  });

  it("ends the sharing even when the editor cannot load", async () => {
    allowCapture(async () => stream);
    const { helix } = await startHelix();
    helix.open();
    ui().button("Take a screenshot").click();
    await settle();
    expect(track.stop).toHaveBeenCalled();
    expect(ui().status()).toBe("The screenshot did not work. You can add or paste an image instead.");
    expectProblems(/capture chunk/, /capture chunk/);
  });

  it("opens a pasted picture in the editor but leaves pasted text alone", async () => {
    const { helix, server } = await startHelix({}, { chunks: editor(blob) });
    helix.open();
    const paste = (files: File[], types: string[]) => {
      const event = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
        clipboardData: { files, types },
      });
      ui().message().dispatchEvent(event);
      return event;
    };
    const image = file("image.png", 100, "image/png");
    expect(paste([image], ["text/plain", "Files"]).defaultPrevented).toBe(false);
    expect(paste([image], ["Files"]).defaultPrevented).toBe(true);
    await settle();
    ui().write("Look");
    await ui().submit();
    expect(server.sent[0]?.form.has("screenshot")).toBe(true);
    expect(server.sent[0]?.form.has("file")).toBe(false);
  });
});

it("keeps typing and focus inside the widget away from the page", async () => {
  const { helix } = await startHelix();
  helix.open();
  const heard = vi.fn();
  const types = ["keydown", "keyup", "input", "click", "pointerdown", "mousedown", "focusin", "paste"];
  for (const type of types) document.addEventListener(type, heard);
  for (const type of types)
    ui()
      .message()
      .dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  for (const type of types) document.removeEventListener(type, heard);
  expect(heard).not.toHaveBeenCalled();
});
