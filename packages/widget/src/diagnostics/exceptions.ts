import type { CapturedDiagnostic, CapturedException, EnvironmentInfo } from "@helix/contracts";
import { cleanups, guard, listen, type Report } from "../guard.ts";
import { asText, clip, redactText, toPlain } from "../redact.ts";
import type { Ring } from "./ring.ts";

export const MAX_PER_PAGE = 20;
const BATCH_DELAY_MS = 2_000;
const BATCH_SIZE = 10;
/** Browsers refuse a request that must outlive its page above 64 KB, so the last batch stays below that. */
const LEAVING_BYTES = 60_000;

/** Harmless browser notices, and errors from other origins that arrive without any detail. */
const NOISE = /^(?:Script error\.?|ResizeObserver loop .*)$/;

interface ExceptionOptions {
  ring: Ring<CapturedDiagnostic>;
  environment: () => EnvironmentInfo;
  context: () => Record<string, unknown>;
  send: (exceptions: readonly CapturedException[], leaving: boolean) => Promise<unknown>;
  /** False keeps errors in the report but does not send them on their own. */
  sampled: boolean;
  report: Report;
}

function readError(value: unknown): { type: string; message: string; stack: string | null } {
  const error = value as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined;
  if (typeof value === "object" && typeof error?.message === "string") {
    return {
      type: clip(typeof error.name === "string" && error.name ? error.name : "Error", 200),
      message: redactText(error.message, 4_000),
      stack: typeof error.stack === "string" ? redactText(error.stack, 20_000) : null,
    };
  }
  return { type: "Error", message: redactText(asText(value), 4_000), stack: null };
}

export function startExceptions({ ring, environment, context, send, sampled, report }: ExceptionOptions) {
  const stop = cleanups(report);
  const seen = new Set<string>();
  let queue: CapturedException[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** After one failed delivery this page view stops sending, so an outage can never turn into a request loop. */
  let open = sampled;

  const flush = (leaving: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    const batch = queue;
    queue = [];
    if (leaving) while (JSON.stringify(batch).length > LEAVING_BYTES) batch.pop();
    if (!open || batch.length === 0) return;
    send(batch, leaving).catch((error: unknown) => {
      open = false;
      queue = [];
      report(error);
    });
  };

  const capture = (value: unknown, handled: boolean, extra: Record<string, unknown> = {}) => {
    const error = readError(value);
    if (NOISE.test(error.message)) return;
    // The same failure in a render loop is one error, not hundreds.
    const fingerprint = `${error.type}|${error.message}|${error.stack?.split("\n").slice(0, 4).join("|")}`;
    if (seen.has(fingerprint) || seen.size >= MAX_PER_PAGE) return;
    seen.add(fingerprint);
    const at = Date.now();
    ring.push({
      kind: "exception",
      level: "error",
      message: clip(`${error.type}: ${error.message}`, 4_000),
      data: { stack: error.stack && clip(error.stack, 6_000), handled },
      at,
    });
    if (!open) return;
    queue.push({
      ...error,
      at,
      handled,
      environment: environment(),
      extra: toPlain({ ...context(), ...extra }) as Record<string, unknown>,
    });
    if (queue.length >= BATCH_SIZE) flush(false);
    else
      timer ??= setTimeout(
        guard(report, () => flush(false)),
        BATCH_DELAY_MS,
      );
  };

  stop.add(
    listen(window, "error", report, (event: ErrorEvent) => {
      // A failed image or script also fires "error", but without a message.
      if (event.message || event.error) capture(event.error ?? { message: event.message }, false);
    }),
  );
  stop.add(
    listen(window, "unhandledrejection", report, (event: PromiseRejectionEvent) => capture(event.reason, false)),
  );
  // Mobile browsers often skip pagehide when they discard a tab in the background.
  stop.add(
    listen(document, "visibilitychange", report, () => {
      if (document.visibilityState === "hidden") flush(true);
    }),
  );
  stop.add(listen(window, "pagehide", report, () => flush(true)));
  stop.add(() => clearTimeout(timer));

  return { capture, stop: stop.run };
}
