import { defineConfig } from "vitest/config";

// These tests start real processes and real git, so they get time, and few of them run at once.
export default defineConfig({ test: { testTimeout: 90_000, hookTimeout: 60_000, maxWorkers: 2 } });
