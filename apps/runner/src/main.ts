import { explainFailure } from "./api.ts";
import { HELP, readCommand, UsageError } from "./config.ts";
import { doctor } from "./doctor.ts";
import { killAllNow } from "./process.ts";
import { runRunner } from "./runner.ts";
import { VERSION } from "./version.ts";

async function main(): Promise<number> {
  const command = readCommand(process.argv.slice(2), process.env);
  if (command.command === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (command.command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (command.command === "doctor")
    return (await doctor(command.config, process.env, (line) => void process.stdout.write(line))) ? 0 : 1;

  for (const warning of command.warnings) process.stderr.write(`warning: ${warning}\n`);
  const stopping = new AbortController();
  const stop = () => {
    if (stopping.signal.aborted) process.exit(130);
    process.stderr.write("Stopping. Runs in progress are paused. Press Ctrl+C again to stop at once.\n");
    stopping.abort();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
  await runRunner({ config: command.config, env: process.env }, stopping.signal);
  return 0;
}

// Whatever ends this process, no agent keeps working without anyone watching.
process.on("exit", killAllNow);
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${error instanceof UsageError ? error.message : explainFailure(error)}\n`);
    process.exit(1);
  },
);
