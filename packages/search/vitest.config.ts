import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Vitest wraps every import in a getter. That costs more than the code measured in a benchmark, so those run
    // on plain Node modules instead.
    experimental: { viteModuleRunner: !process.argv.includes("bench") },
  },
});
