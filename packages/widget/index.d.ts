/**
 * Types of the package, for sites that install it. Written by hand, because the source imports packages that are not
 * published. test/types.test.ts compares them with the source.
 */

export type FeedbackKind = "bug" | "feature" | "general";

export interface HelixUser {
  id?: string | undefined;
  name?: string | undefined;
  email?: string | undefined;
  company?: string | undefined;
  plan?: string | undefined;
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

export interface HelixApi {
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

/** One widget per page. Safe to import on a server, where every call does nothing. */
export declare const Helix: HelixApi;
export declare const init: (options: HelixOptions) => void;

/** Every text in the widget. Keep the {placeholders}. */
export type HelixStrings = Record<
  | "launcher"
  | "launcherRecording"
  | "title"
  | "close"
  | "kindLabel"
  | "bug"
  | "feature"
  | "general"
  | "bugLabel"
  | "featureLabel"
  | "generalLabel"
  | "bugExample"
  | "featureExample"
  | "generalExample"
  | "screenshot"
  | "addImage"
  | "editScreenshot"
  | "removeScreenshot"
  | "screenshotName"
  | "screenshotDeclined"
  | "screenshotFailed"
  | "imageUnreadable"
  | "attach"
  | "removeFile"
  | "fileTooLarge"
  | "tooManyFiles"
  | "optional"
  | "email"
  | "emailHelp"
  | "choose"
  | "recordAsk"
  | "recordAskHelp"
  | "recordOn"
  | "recordOnHelp"
  | "recordAlways"
  | "recordAlwaysHelp"
  | "recordFailed"
  | "whatIsSent"
  | "sentPage"
  | "sentDevice"
  | "sentVersion"
  | "sentUser"
  | "sentInclude"
  | "sentConsole"
  | "sentNetwork"
  | "sentActivity"
  | "sentErrors"
  | "sentContext"
  | "sentRaw"
  | "send"
  | "sending"
  | "retry"
  | "sentTitle"
  | "sentAnother"
  | "needMessage"
  | "needEmail"
  | "badEmail"
  | "needField"
  | "offline"
  | "online"
  | "failed"
  | "failedTooLarge"
  | "failedRateLimited"
  | "failedRejected",
  string
>;

/** Texts of the screenshot editor. */
export type EditorStrings = Record<
  | "editorTitle"
  | "editorTools"
  | "toolArrow"
  | "toolBox"
  | "toolPen"
  | "toolText"
  | "toolRedact"
  | "toolCrop"
  | "colors"
  | "red"
  | "yellow"
  | "blue"
  | "black"
  | "white"
  | "undo"
  | "redo"
  | "editorCancel"
  | "editorDone"
  | "editorCanvas"
  | "textInput"
  | "editorFailed",
  string
>;
