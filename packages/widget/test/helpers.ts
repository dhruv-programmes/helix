import { DEFAULT_WIDGET_CONFIG, type FeedbackSubmission, feedbackSubmissionSchema } from "@helix/contracts";
import { expect, vi } from "vitest";
import type { Chunks } from "../src/chunks.ts";
import { createHelix } from "../src/helix.ts";
import type { Helix, HelixOptions, PublicConfig } from "../src/types.ts";

export const HOST = "https://helix.test";
export const KEY = "hlx_pub_test";

export type ConfigChanges = Partial<Omit<PublicConfig, "privacy">> & { privacy?: Partial<PublicConfig["privacy"]> };

export function widgetConfig({ privacy, ...changes }: ConfigChanges = {}): PublicConfig {
  const { allowedOrigins: _, ...defaults } = DEFAULT_WIDGET_CONFIG;
  return { ...defaults, ...changes, privacy: { ...defaults.privacy, ...privacy } };
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Reply = () => Response | Promise<Response>;

/** Answers like a HELIX server and keeps what it was sent. Everything else on the network fails the test. */
export function fakeServer(config: PublicConfig) {
  const sent: { payload: FeedbackSubmission; form: FormData }[] = [];
  const errors: unknown[] = [];
  const replies = {
    config: (() => json({ application: "Shop", config })) as Reply,
    feedback: (() => json({ id: `fb_${sent.length}` })) as Reply,
    errors: (() => json({ accepted: 1 })) as Reply,
  };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (new Headers(init?.headers).get("x-helix-key") !== KEY) throw new Error(`Missing key for ${url}`);
    if (url === `${HOST}/ingest/v1/config`) return replies.config();
    if (url === `${HOST}/ingest/v1/errors`) {
      errors.push(JSON.parse(String(init?.body)));
      return replies.errors();
    }
    if (url !== `${HOST}/ingest/v1/feedback`) throw new Error(`Unexpected request to ${url}`);
    const form = init?.body as FormData;
    // Strict: a field the contract does not know is a bug here, not something the server should drop.
    sent.push({ payload: feedbackSubmissionSchema.strict().parse(JSON.parse(String(form.get("payload")))), form });
    return replies.feedback();
  });
  window.fetch = fetch as typeof window.fetch;
  return { sent, errors, replies, fetch };
}

export const noChunks: Chunks = {
  capture: () => Promise.reject(new Error("The capture chunk was not expected to load")),
  recorder: () => Promise.reject(new Error("The recorder was not expected to load")),
};

/** Lets every promise that can settle without a timer or the network do so. */
export const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

export const host = () => document.querySelector("body > [data-helix-widget]");

export function ui() {
  const root = host()?.shadowRoot;
  if (!root) throw new Error("The widget is not on the page");
  const get = <T extends HTMLElement>(selector: string) => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`Nothing matches ${selector}`);
    return element;
  };
  return {
    root,
    get,
    launcher: get<HTMLButtonElement>(".launcher"),
    panel: () => get(".panel"),
    isOpen: () => root.querySelector(".panel")?.hasAttribute("data-open") ?? false,
    message: () => get<HTMLTextAreaElement>("textarea"),
    status: () => get(".status").textContent,
    send: () => get<HTMLButtonElement>("button[type=submit]"),
    button: (label: string) => {
      const match = [...root.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
      );
      if (!match) throw new Error(`No button called ${label}`);
      return match;
    },
    write(text: string) {
      const message = get<HTMLTextAreaElement>("textarea");
      message.value = text;
      message.dispatchEvent(new Event("input", { bubbles: true }));
    },
    async submit() {
      get("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    },
  };
}

export function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true, ...init });
  target.dispatchEvent(event);
  return event;
}

const running: Helix[] = [];
/** Everything the SDK reported as going wrong. A test that provokes a problem takes it out with expectProblems. */
let problems: unknown[] = [];

export function expectProblems(...messages: (string | RegExp)[]) {
  const found = problems.map((error) => (error instanceof Error ? error.message : String(error)));
  problems = [];
  expect(found).toHaveLength(messages.length);
  messages.forEach((message, index) => {
    expect(found[index]).toMatch(message);
  });
}

export async function startHelix(
  changes: ConfigChanges = {},
  { chunks = noChunks, ...options }: Partial<HelixOptions> & { chunks?: Chunks } = {},
) {
  const server = fakeServer(widgetConfig(changes));
  const helix = createHelix(chunks);
  running.push(helix);
  helix.on("error", ({ error }) => problems.push(error));
  helix.init({ key: KEY, host: HOST, ...options });
  await settle();
  return { helix, server };
}

const nativeFetch = window.fetch;

/** Call after each test: the page, its storage and its functions are as they were. */
export function cleanUp() {
  for (const helix of running.splice(0)) helix.destroy();
  window.fetch = nativeFetch;
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.useRealTimers();
  expectProblems();
}
