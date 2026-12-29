import type { CapturedDiagnostic, EnvironmentInfo, FeedbackKind, WidgetConfig } from "@helix/contracts";
import type { EditorStrings } from "./editor/strings.ts";
import type { HelixStrings } from "./strings.ts";

/** What the server tells a page about its widget. */
export type PublicConfig = Omit<WidgetConfig, "allowedOrigins">;

export interface HelixUser {
  id?: string | undefined;
  name?: string | undefined;
  email?: string | undefined;
  company?: string | undefined;
  plan?: string | undefined;
}

/** Everything about the page that a report would include, frozen when the panel opens. */
export interface Snapshot {
  environment: EnvironmentInfo;
  user: HelixUser | null;
  diagnostics: CapturedDiagnostic[];
  context: CapturedDiagnostic | null;
}

export interface HelixOptions {
  /** The application's public ingest key, `hlx_pub_…`. */
  key: string;
  /** Address of your HELIX server, such as `https://helix.example.com`. The script tag fills this in. */
  host?: string | undefined;
  /** Such as `production`. Shown with every report. */
  environment?: string | undefined;
  /** Version of your site or app, such as a commit id. */
  release?: string | undefined;
  user?: HelixUser | null | undefined;
  /** `hidden` shows no button; open the widget with `Helix.open()`. */
  trigger?: "launcher" | "hidden" | undefined;
  /** Replace any text in the widget. */
  strings?: Partial<HelixStrings & EditorStrings> | undefined;
  /** Share of page views that send errors automatically, from 0 to 1. Defaults to 1. */
  errorSampleRate?: number | undefined;
  /** For a strict Content Security Policy in browsers without constructable stylesheets. */
  nonce?: string | undefined;
}

export interface OpenOptions {
  kind?: FeedbackKind | undefined;
  /** Fills in the message, unless the person already wrote something. */
  message?: string | undefined;
}

export interface HelixEvents {
  open: { kind: FeedbackKind };
  close: Record<string, never>;
  submitted: { id: string; kind: FeedbackKind };
  /** Something inside the widget failed. Your page is not affected. */
  error: { error: unknown };
}

export interface Helix {
  init(options: HelixOptions): void;
  open(options?: OpenOptions): void;
  close(): void;
  identify(user: HelixUser | null): void;
  captureException(error: unknown, options?: { extra?: Record<string, unknown> }): void;
  /** Adds facts such as `{ cartId: "c_123" }` to later reports and errors. A value of `undefined` removes one. */
  addContext(context: Record<string, unknown>): void;
  startRecording(): void;
  stopRecording(): void;
  /** Returns a function that removes the listener. */
  on<E extends keyof HelixEvents>(event: E, listener: (detail: HelixEvents[E]) => void): () => void;
  destroy(): void;
}

/** The script tag's `window.Helix` also takes queued calls: `Helix.push(["open", { kind: "bug" }])`. */
export type HelixCall = [method: Exclude<keyof Helix, "on">, ...args: unknown[]] | ["on", string, unknown];
export interface HelixGlobal extends Helix {
  push(...calls: HelixCall[]): void;
}
