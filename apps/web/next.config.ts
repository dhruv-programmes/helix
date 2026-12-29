import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

const production = process.env.NODE_ENV === "production";
/** The API listens where the .env in the root says. */
function apiAddress(): string {
  const file = join(import.meta.dirname, "..", "..", ".env");
  const settings = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  return `http://127.0.0.1:${process.env.HELIX_PORT || settings.HELIX_PORT || 4000}`;
}
const api = process.env.HELIX_API_URL ?? apiAddress();

/**
 * HELIX ships as one static page. The API serves it, so self-hosting needs a single container and every
 * navigation happens in the browser. In development Next serves the page and forwards API calls.
 */
const config: NextConfig = {
  reactStrictMode: true,
  reactCompiler: true,
  poweredByHeader: false,
  // The rules for agents are in the AGENTS.md at the root of the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ["@helix/contracts", "@helix/search"],
  // Types are checked by `pnpm typecheck`, for every package at once.
  typescript: { ignoreBuildErrors: true },
  images: { unoptimized: true },
  ...(production
    ? { output: "export" as const }
    : {
        devIndicators: false,
        rewrites: async () => ({
          beforeFiles: [
            "/api/:path*",
            "/widget/:path*",
            "/ingest/:path*",
            "/hooks/:path*",
            "/runner/:path*",
            "/mcp",
          ].map((source) => ({ source, destination: `${api}${source}` })),
          afterFiles: [],
          fallback: [],
        }),
      }),
};

export default config;
