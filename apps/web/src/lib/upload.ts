import { type Attachment, FILE_ROUTES, type ObjectRef } from "@helix/contracts";
import { ApiError, refusal, workspaceHeader } from "./api.ts";

/** More at once would not be faster, and would hold up everything else HELIX asks the server. */
const AT_ONCE = 3;
let running = 0;
const queue: (() => void)[] = [];
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // Whoever is done hands the place on, so nobody can slip in between.
  if (running >= AT_ONCE) await new Promise<void>((go) => queue.push(go));
  else running++;
  try {
    return await run();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (event) => {
    if (running > 0) event.preventDefault();
  });

export const fileUrl = (id: string) => FILE_ROUTES.download.replace(":id", encodeURIComponent(id));

/**
 * Stores a file with an object, or as a "draft" for a text that is still being written: saving a text that names the
 * file makes it part of that object. Reports progress from 0 to 1.
 */
export function uploadFile(
  subject: ObjectRef | "draft",
  file: File,
  {
    kind = "file",
    onStart,
    onProgress,
    signal,
  }: {
    kind?: Attachment["kind"];
    /** Others may have to finish first. */
    onStart?: () => void;
    onProgress?: (part: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<Attachment> {
  // The workspace somebody is in now. They may have gone to another one when it is this file's turn.
  const headers = workspaceHeader();
  const send = () =>
    new Promise<Attachment>((resolve, reject) => {
      const request = new XMLHttpRequest();
      const query = new URLSearchParams({ subjectType: subject === "draft" ? subject : subject.type, kind });
      if (subject !== "draft") query.set("subjectId", subject.id);
      request.open("POST", `${FILE_ROUTES.upload}?${query}`);
      request.responseType = "json";
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.upload.onprogress = (event) => event.lengthComputable && onProgress?.(event.loaded / event.total);
      request.onload = () => {
        if (request.status < 300) return resolve(request.response as Attachment);
        reject(refusal(request.status, request.response, "The file could not be stored."));
      };
      request.onerror = () => reject(new ApiError(0, "offline", "HELIX cannot be reached. Check your connection."));
      request.onabort = () => reject(new DOMException("The upload was stopped", "AbortError"));
      signal?.addEventListener("abort", () => request.abort(), { once: true });
      if (signal?.aborted) return request.onabort(new ProgressEvent("abort"));
      onStart?.();
      const body = new FormData();
      body.append("file", file);
      request.send(body);
    });
  return inTurn(send);
}
