import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UsageError } from "./config.ts";

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Two runners in one work folder would delete each other's working copies. Returns the function that lets go. */
export async function lockWorkDir(workDir: string): Promise<() => Promise<void>> {
  const path = join(workDir, "runner.pid");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, String(process.pid), { flag: "wx" });
      return () => rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(await readFile(path, "utf8").catch(() => ""));
      if (pid && pid !== process.pid && isAlive(pid)) break;
      // Left behind by a runner that crashed, or by an earlier process with the same id.
      await rm(path, { force: true });
    }
  }
  throw new UsageError(
    `Another runner is already using ${workDir}. Stop it, or choose another folder with --work-dir.`,
  );
}
