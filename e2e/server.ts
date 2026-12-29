import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** On a computer the installed Edge is used, so nothing has to be downloaded. CI installs Playwright's Chromium. */
export const browser = process.env.CI ? {} : { channel: process.env.E2E_BROWSER ?? "msedge" };

/** The built app and API with a new demo company. Everything is thrown away at the next start. */
export const appServer = (port: number, data: string, issues = "0") => ({
  command: `node scripts/demo.mjs --fresh --port ${port} --data ${data} --issues ${issues}`,
  cwd: join(fileURLToPath(new URL(".", import.meta.url)), ".."),
  url: `http://localhost:${port}/api/v1/system/health`,
  timeout: 120_000,
  reuseExistingServer: false,
  stdout: "ignore" as const,
  stderr: "pipe" as const,
});
