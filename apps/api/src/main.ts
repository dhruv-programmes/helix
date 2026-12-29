import { loadConfig, loadEnvFile } from "./kernel/config.ts";
import { buildServer, createContext, shutdown, startBackground } from "./server.ts";
import { startTelemetry } from "./telemetry.ts";

loadEnvFile();
const config = loadConfig();
const stopTelemetry = await startTelemetry(config);
const ctx = await createContext(config);
// Node would print the error as it is, and a database error holds everything the statement was given.
process.on("uncaughtException", (error) => {
  ctx.log.fatal({ err: error }, "HELIX stops because of an unexpected error");
  process.exit(1);
});
const app = await buildServer(ctx);
await startBackground(ctx);
await app.listen({ host: config.host, port: config.port });
ctx.log.info({ url: config.publicUrl, database: ctx.handle.kind }, `HELIX is ready at ${config.publicUrl}`);
if (!config.setupToken && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.publicUrl).hostname))
  ctx.log.warn("SETUP_TOKEN is not set. If nobody has set up this HELIX yet, whoever opens it first will own it.");
void ctx.storage.check().catch((error) => {
  ctx.log.error(
    { err: error, storage: config.storageUrl },
    "files cannot be stored: check STORAGE_URL and the S3 settings",
  );
});

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    const force = setTimeout(() => process.exit(1), 15_000);
    void shutdown(app, ctx)
      .then(stopTelemetry)
      .finally(() => {
        clearTimeout(force);
        process.exit(0);
      });
  });
}
