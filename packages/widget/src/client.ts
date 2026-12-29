import type { CapturedException, FeedbackSubmission } from "@helix/contracts";
import { INGEST_KEY_HEADER, INGEST_PREFIX } from "./constants.ts";
import type { PublicConfig } from "./types.ts";

export type FailureReason = "offline" | "network" | "too_large" | "rate_limited" | "rejected" | "server";

/** A request that did not succeed, and why, in terms the panel has a text for. */
export interface RequestError extends Error {
  reason: FailureReason;
}

export const requestError = (reason: FailureReason, message: string): RequestError =>
  Object.assign(new Error(message), { reason });

export interface FeedbackParts {
  payload: FeedbackSubmission;
  screenshot: Blob | null;
  files: readonly File[];
  recording: Blob | null;
}

function reasonFor(status: number): FailureReason {
  if (status === 413) return "too_large";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "server" : "rejected";
}

const extension = (type: string) => type.split("/")[1] ?? "bin";

export function createClient(host: string, key: string) {
  const base = host.replace(/\/+$/, "");

  async function request<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${base}${INGEST_PREFIX}${path}`, {
        ...init,
        headers: { ...init.headers, [INGEST_KEY_HEADER]: key },
        credentials: "omit",
        referrerPolicy: "strict-origin",
        signal: controller.signal,
      });
      if (response.ok) return (await response.json()) as T;
      const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw requestError(reasonFor(response.status), body?.error?.message ?? `HTTP ${response.status}`);
    } catch (error) {
      const { reason, message } = error as RequestError;
      throw reason ? error : requestError(navigator.onLine ? "network" : "offline", message);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    isOwnRequest: (url: string) => url.startsWith(`${base}${INGEST_PREFIX}/`) || url.startsWith(`${base}/widget/`),

    getConfig: () => request<{ application: string; config: PublicConfig }>("/config", { method: "GET" }, 10_000),

    sendFeedback({ payload, screenshot, files, recording }: FeedbackParts) {
      const form = new FormData();
      form.append("payload", JSON.stringify(payload));
      if (screenshot) form.append("screenshot", screenshot, `screenshot.${extension(screenshot.type)}`);
      for (const file of files) form.append("file", file, file.name);
      if (recording) form.append("recording", recording, "recording.json.gz");
      return request<{ id: string }>("/feedback", { method: "POST", body: form }, 120_000);
    },

    /** keepalive lets the last batch leave while the page is closing. The browser allows 64 KB for that. */
    sendErrors: (exceptions: readonly CapturedException[], leaving: boolean) =>
      request<{ accepted: number }>(
        "/errors",
        {
          method: "POST",
          body: JSON.stringify({ exceptions }),
          headers: { "content-type": "application/json" },
          keepalive: leaving,
        },
        15_000,
      ),
  };
}
export type Client = ReturnType<typeof createClient>;
