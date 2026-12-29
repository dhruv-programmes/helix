import type { CapturedDiagnostic } from "@helix/contracts";
import type { Report } from "../guard.ts";
import { patch } from "../patch.ts";
import { stripUrl } from "../redact.ts";
import type { Ring } from "./ring.ts";

interface NetworkOptions {
  ring: Ring<CapturedDiagnostic>;
  /** Requests to HELIX itself are never recorded. */
  isOwnRequest: (url: string) => boolean;
  keepQueryParams: readonly string[];
  report: Report;
}

type Finish = (status: number | null, size: number | null, problem?: "failed" | "aborted") => void;

/** Records method, address, status, duration and size. Headers and bodies are never read or stored. */
export function startNetwork({ ring, isOwnRequest, keepQueryParams, report }: NetworkOptions): () => void {
  /** The entry is stored at the start, so a request that never finishes still shows up as pending. */
  function begin(method: string, rawUrl: string): Finish | null {
    if (isOwnRequest(new URL(rawUrl, location.href).href)) return null;
    const started = performance.now();
    const url = stripUrl(rawUrl, keepQueryParams);
    const verb = method.toUpperCase();
    const entry = ring.push({
      kind: "network",
      level: "info",
      message: `${verb} ${url} (no answer yet)`,
      data: { method: verb, url, status: null, durationMs: null, size: null },
      at: Date.now(),
    });
    return (status, size, problem) => {
      const durationMs = Math.round(performance.now() - started);
      entry.data = { method: verb, url, status, durationMs, size };
      entry.message = `${verb} ${url} ${problem ?? status ?? "answered"} in ${durationMs} ms`;
      entry.level = problem === "failed" || (status ?? 0) >= 500 ? "error" : (status ?? 0) >= 400 ? "warn" : "info";
    };
  }

  /** Our bookkeeping must not break the request it observes. */
  function safely<T>(step: () => T): T | null {
    try {
      return step();
    } catch (error) {
      report(error);
      return null;
    }
  }

  const undoFetch = patch(window, "fetch", (call, _self, args) => {
    const [input, init] = args as Parameters<typeof fetch>;
    const request = input instanceof Request ? input : null;
    const finish = safely(() => begin(init?.method ?? request?.method ?? "GET", request ? request.url : String(input)));
    const result = call();
    if (!finish || !(result instanceof Promise)) return result;
    // Returning the derived promise, not the original, keeps "unhandledrejection" exactly as it was:
    // it fires once if the page does not handle a failure, and never if it does.
    return result.then(
      (response: Response) => {
        safely(() => finish(response.status || null, Number(response.headers.get("content-length")) || null));
        return response;
      },
      (error: unknown) => {
        safely(() => {
          const signal = init?.signal ?? request?.signal;
          const timedOut = (error as Error | null)?.name === "TimeoutError";
          finish(null, null, signal?.aborted && !timedOut ? "aborted" : "failed");
        });
        throw error;
      },
    );
  });

  interface Tracked {
    method: string;
    url: string;
    aborted: boolean;
    finish: Finish | null;
  }
  const tracked = new WeakMap<XMLHttpRequest, Tracked>();

  /** One set of listeners per object, because pages that poll reuse the same XMLHttpRequest for hours. */
  function track(xhr: XMLHttpRequest): Tracked {
    const state: Tracked = { method: "GET", url: "", aborted: false, finish: null };
    tracked.set(xhr, state);
    xhr.addEventListener("abort", () => {
      state.aborted = true;
    });
    xhr.addEventListener("loadend", (event) => {
      safely(() =>
        state.finish?.(
          xhr.status || null,
          event.loaded || null,
          xhr.status ? undefined : state.aborted ? "aborted" : "failed",
        ),
      );
      state.finish = null;
    });
    return state;
  }

  const undoOpen = patch(XMLHttpRequest.prototype, "open", (call, self, args) => {
    safely(() => {
      const xhr = self as XMLHttpRequest;
      const state = tracked.get(xhr) ?? track(xhr);
      Object.assign(state, { method: String(args[0]), url: String(args[1]), aborted: false, finish: null });
    });
    return call();
  });
  const undoSend = patch(XMLHttpRequest.prototype, "send", (call, self) => {
    safely(() => {
      const state = tracked.get(self as XMLHttpRequest);
      if (state) state.finish = begin(state.method, state.url);
    });
    return call();
  });

  return () => {
    undoSend();
    undoOpen();
    undoFetch();
  };
}
