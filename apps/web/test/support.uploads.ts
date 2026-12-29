import { type Attachment, createId } from "@helix/contracts";
import { act } from "@testing-library/react";

/** Uploads that end when the test says so. Use as `vi.mock("@/lib/upload.ts", …)` with `uploadFile: fakeUpload`. */
export interface Job {
  file: File;
  store: () => Promise<Attachment>;
  fail: (reason: string) => Promise<void>;
}
export const jobs: Job[] = [];
export const fakeUpload = (_: unknown, file: File, { signal }: { signal: AbortSignal }) =>
  new Promise<Attachment>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    const base = { id: createId("attachment"), filename: file.name, mime: file.type, size: file.size };
    const stored = { ...base, width: null, height: null } as Attachment;
    jobs.push({
      file,
      store: async () => {
        await act(async () => resolve(stored));
        return stored;
      },
      fail: (reason) => act(async () => reject(new Error(reason))),
    });
  });
export const pdf = (name: string) => new File(["%PDF"], name, { type: "application/pdf" });
export const settle = (ms = 5) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
