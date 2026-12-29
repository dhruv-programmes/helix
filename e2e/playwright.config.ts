import { defineConfig } from "@playwright/test";
import { appServer, browser } from "./server.ts";

const PORT = 4010;

/** Flows a person goes through, in the built app, against the demo company in a database made for this run. */
export default defineConfig({
  testDir: "flows",
  outputDir: "test-results/flows",
  fullyParallel: true,
  // The tests share one workspace, so each works on things of its own.
  workers: process.env.CI ? 2 : 3,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./sign-in.ts",
  use: {
    ...browser,
    baseURL: `http://localhost:${PORT}`,
    storageState: ".auth/flows.json",
    viewport: { width: 1360, height: 860 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: appServer(PORT, ".helix/e2e"),
});
