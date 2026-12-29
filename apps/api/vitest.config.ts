import { defineConfig } from "vitest/config";

// Every file starts a real server on its own in-memory Postgres. On a busy machine that takes a while, and a test that
// only waited its turn has not failed.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 60_000 } });
