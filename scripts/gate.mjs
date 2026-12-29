#!/usr/bin/env node
// Limits how many memory-heavy commands (builds, type checks, browsers) run at once on one machine.
// Usage: node scripts/gate.mjs [--slots 2] -- <command> [args...]
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const flags = split >= 0 ? argv.slice(0, split) : [];
const command = split >= 0 ? argv.slice(split + 1) : argv;
const slotFlag = flags.indexOf("--slots");
const slots = Number(slotFlag >= 0 ? flags[slotFlag + 1] : (process.env.HELIX_GATE_SLOTS ?? 2));
if (command.length === 0) {
  console.error("Usage: node scripts/gate.mjs [--slots N] -- <command> [args...]");
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..", ".gate");
mkdirSync(root, { recursive: true });

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

function tryAcquire() {
  for (let i = 0; i < slots; i++) {
    const dir = join(root, `slot-${i}`);
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, "pid"), String(process.pid));
      return dir;
    } catch {
      try {
        const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
        if (pid && !alive(pid)) rmSync(dir, { recursive: true, force: true });
      } catch {
        // The holder is between mkdir and writing its pid.
      }
    }
  }
  return null;
}

let slot = tryAcquire();
while (!slot) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  slot = tryAcquire();
}
const release = () => rmSync(slot, { recursive: true, force: true });

// pnpm is a .cmd file on Windows, which only a shell can start, and a shell splits arguments at spaces.
const windows = process.platform === "win32";
const quoted = (arg) => (windows && /[\s"&|<>^()]/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg);
const child = spawn(command[0], command.slice(1).map(quoted), { stdio: "inherit", shell: windows });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  release();
  process.exit(code ?? 1);
});
child.on("error", (error) => {
  release();
  console.error(error.message);
  process.exit(1);
});
