import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, onTestFinished, test } from "vitest";
import { keeperPid, startHeld, whyNoJobs } from "../src/windows-jobs.ts";

const WAIT = "setInterval(() => {}, 60000)";
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const start = (code: string): ChildProcess => {
  const child = spawn(process.execPath, ["-e", code], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  onTestFinished(() => void child.kill());
  return child;
};

describe.runIf(process.platform === "win32")("processes held together", () => {
  test("one helper serves every run, and each run ends only its own programs", async () => {
    expect(await whyNoJobs()).toBeNull();
    const helper = keeperPid();
    const first = (await startHeld(() => start(WAIT)))!;
    const second = (await startHeld(() => start(WAIT)))!;
    const gone = once(first.child, "exit");
    expect(await first.held.end()).toBe(true);
    await gone;
    expect(isAlive(second.child.pid!)).toBe(true);
    expect(await second.held.end()).toBe(true);
    // Asking twice is harmless.
    expect(await second.held.end()).toBe(true);
    // An agent that ended by itself, as most do. What it left is ended although it is gone.
    const left = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(WAIT)}], { detached: true, stdio: "ignore" }); console.log(c.pid); process.stdout.write("", () => process.exit(0))`;
    const third = (await startHeld(() => start(left)))!;
    const [[pid]] = await Promise.all([once(third.child.stdout!, "data"), once(third.child, "exit")]);
    onTestFinished(() => {
      if (isAlive(Number(pid))) process.kill(Number(pid));
    });
    expect(isAlive(Number(pid))).toBe(true);
    expect(await third.held.end()).toBe(true);
    expect(isAlive(Number(pid))).toBe(false);
    expect(keeperPid()).toBe(helper);
  });

  test("a process that began at another time is not touched", async () => {
    // What a pid that was given out again looks like.
    const old = start(WAIT);
    await new Promise((done) => setTimeout(done, 1500));
    const { held } = (await startHeld(() => old))!;
    expect(await held.end()).toBe(false);
    expect(isAlive(old.pid!)).toBe(true);
  });

  test("nothing is started when the run was stopped meanwhile", async () => {
    expect(await startHeld(() => null)).toBeNull();
  });
});
