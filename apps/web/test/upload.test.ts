import { afterEach, expect, it, vi } from "vitest";
import { setShownWorkspace } from "@/lib/api.ts";
import { uploadFile } from "@/lib/upload.ts";

const requests: Request[] = [];
class Request {
  upload = {};
  status = 201;
  response = { id: "att_1" };
  headers: Record<string, string> = {};
  onload = () => {};
  onabort = (_: unknown) => {};
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send() {
    requests.push(this);
  }
  abort() {
    this.onabort(null);
  }
}
vi.stubGlobal("XMLHttpRequest", Request);
afterEach(() => void requests.splice(0));
const file = new File(["x"], "a.txt");
const later = () => new Promise((done) => setTimeout(done));

it("sends three files at a time, whoever they are for", async () => {
  const started = vi.fn();
  const stop = new AbortController();
  const all = [0, 1, 2, 3, 4].map((n) =>
    uploadFile("draft", file, { onStart: () => started(n), ...(n === 3 ? { signal: stop.signal } : {}) }).catch(
      (error: Error) => error.name,
    ),
  );
  await later();
  expect(started.mock.calls.flat()).toEqual([0, 1, 2]);
  // One that was given up while it waited is never sent.
  stop.abort();
  requests[1]?.onload();
  await later();
  expect(started.mock.calls.flat()).toEqual([0, 1, 2, 4]);
  for (const request of requests) request.onload();
  expect(await all[3]).toBe("AbortError");
  await Promise.all(all);
  // Every place is free again.
  const next = uploadFile("draft", file);
  await later();
  expect(requests).toHaveLength(5);
  requests.at(-1)?.onload();
  await next;
});

it("stores a file in the workspace it was added in", async () => {
  setShownWorkspace("wsp_one");
  const all = [1, 2, 3, 4].map(() => uploadFile("draft", file));
  setShownWorkspace("wsp_two");
  await later();
  requests[0]?.onload();
  await later();
  expect(requests.map(({ headers }) => Object.values(headers))).toEqual(Array(4).fill(["wsp_one"]));
  for (const request of requests) request.onload();
  await Promise.all(all);
});
