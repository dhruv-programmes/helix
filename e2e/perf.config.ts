import { defineConfig } from "@playwright/test";
import { appServer, browser } from "./server.ts";

const PORT = 4011;

/** How fast the built app answers, in a workspace with ten thousand issues. One at a time, so nothing else is measured. */
export default defineConfig({
  testDir: "perf",
  outputDir: "test-results/perf",
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: "list",
  globalSetup: "./sign-in.ts",
  use: {
    ...browser,
    baseURL: `http://localhost:${PORT}`,
    storageState: ".auth/perf.json",
    viewport: { width: 1440, height: 900 },
  },
  webServer: appServer(PORT, ".helix/perf", "10000"),
});
