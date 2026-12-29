#!/usr/bin/env node
// Serves the built web app with an invented company's data, apart from your own workspace.
//
//   pnpm demo              start, on http://localhost:4001 (fills an empty database first)
//   pnpm demo --fresh      throw the demo database away and start again
//   pnpm demo --port 4002 --data .helix/demo-dev --web http://localhost:3000
//                          a second one, behind a development server (HELIX_API_URL=http://127.0.0.1:4002)
//
//   pnpm demo --data .helix/large --issues 10000
//                          with ten thousand more issues in it
//
// Browser tests, performance measurements and screenshots run against this.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, watchFile } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    fresh: { type: "boolean", default: false },
    port: { type: "string", default: "4001" },
    data: { type: "string", default: join(".helix", "demo") },
    web: { type: "string" },
    issues: { type: "string", default: "0" },
  },
});
const { port, web } = values;
const data = resolve(root, values.data);
const [, email, password] = /email: "([^"]+)",\s*password: "([^"]+)"/.exec(
  readFileSync(join(root, "e2e", "demo.ts"), "utf8"),
);
const env = {
  ...process.env,
  // The .env in the root is for your own HELIX. An empty value here keeps the demo from using it.
  ...Object.fromEntries(
    ["HELIX_SECRET_KEY", "SETUP_TOKEN", "TRUST_PROXY", "STORAGE_URL", "OTEL_EXPORTER_OTLP_ENDPOINT"].map((name) => [
      name,
      "",
    ]),
  ),
  HOST: "127.0.0.1",
  PORT: port,
  PUBLIC_URL: web ?? `http://localhost:${port}`,
  HELIX_DATA_DIR: data,
  DATABASE_URL: `embedded:${join(data, "db")}`,
  WEB_DIR: join(root, "apps", "web", "out"),
  WIDGET_DIR: join(root, "packages", "widget", "dist"),
};
const tsx = join(root, "apps", "api", "node_modules", "tsx", "dist", "cli.mjs");
const run = (...args) =>
  spawn(process.execPath, [tsx, ...args], { cwd: join(root, "apps", "api"), env, stdio: "inherit" });

if (values.fresh) rmSync(data, { recursive: true, force: true });
if (!existsSync(env.WEB_DIR)) console.error("The web app is not built yet. Run: pnpm --filter @helix/web build");
if (!existsSync(join(data, "db"))) {
  const code = await new Promise((done) => {
    run("src/cli/seed.ts", "--email", email, "--password", password, "--more-issues", values.issues).on("exit", done);
  });
  if (code !== 0) process.exit(code ?? 1);
}
let server = null;
let restarting = false;
const start = () => {
  restarting = false;
  server = run("src/main.ts");
  server.on("exit", (code) => (restarting ? start() : process.exit(code ?? 0)));
};
start();
// The server reads the built page once, so a new build needs a new server.
watchFile(join(env.WEB_DIR, "index.html"), { interval: 400 }, (now) => {
  if (now.size === 0 || restarting) return;
  restarting = true;
  server.kill();
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    restarting = false;
    server.kill(signal);
  });
