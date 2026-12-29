import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type TestServer, testServer } from "./helpers.ts";

const INLINE = "document.documentElement.classList.add('dark')";
let server: TestServer;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "helix-web-"));
  await mkdir(join(dir, "_next", "static"), { recursive: true });
  await writeFile(join(dir, "index.html"), `<!doctype html><script>${INLINE}</script><title>HELIX</title>`);
  await writeFile(join(dir, "_next", "static", "app-1a2b.js"), "export {}");
  server = await testServer({ WEB_DIR: dir });
}, 60_000);
afterAll(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});
const get = (url: string, accept = "text/html") => server.app.inject({ method: "GET", url, headers: { accept } });

it("answers every address of the interface with the page, and nothing else", async () => {
  for (const url of ["/", "/issues/SHOP-1", "/settings/members?x=1"]) {
    const response = await get(url);
    expect(response.statusCode, url).toBe(200);
    expect(response.body).toContain("<title>HELIX</title>");
    expect(response.headers["cache-control"]).toBe("no-cache");
  }
  for (const url of ["/api/v1/nothing", "/_next/static/gone.js", "/widget/gone.js"])
    expect((await get(url)).statusCode, url).toBe(404);
  expect((await get("/gone.png", "image/*")).statusCode).toBe(404);
});

it("lets only the page's own scripts run", async () => {
  const policy = String((await get("/")).headers["content-security-policy"]);
  const hash = createHash("sha256").update(INLINE).digest("base64");
  expect(policy).toContain(`script-src 'self' 'sha256-${hash}'`);
  expect(policy).not.toMatch(/script-src[^;]*unsafe/);
});

it("keeps files for good when their name changes with their content, and does not count them as requests", async () => {
  const file = await get("/_next/static/app-1a2b.js", "*/*");
  expect(file.headers["cache-control"]).toContain("immutable");
  expect(file.headers, "an office behind one address opens HELIX at nine").not.toHaveProperty("x-ratelimit-limit");
  expect((await get("/")).headers).not.toHaveProperty("x-ratelimit-limit");
  expect((await get("/api/v1/auth/status")).headers).toHaveProperty("x-ratelimit-limit");
});
