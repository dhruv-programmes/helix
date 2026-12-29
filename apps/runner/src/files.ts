import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Deletes a folder. On Windows a virus scanner, an indexer or a process that is still closing can hold a file for
 * a moment, so this tries for a while before it gives up. False when something is still in the way.
 */
export async function removeFolder(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return true;
    } catch (error) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY", "EACCES", "EMFILE"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      await delay(200 * 2 ** attempt);
    }
  }
  return false;
}

/** Runs tasks that share a name one after the other. Different names do not wait for each other. */
export class Queues {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(name: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(name) ?? Promise.resolve();
    const result = previous.then(task, task);
    this.tails.set(name, result);
    const forget = () => {
      if (this.tails.get(name) === result) this.tails.delete(name);
    };
    result.then(forget, forget);
    return result;
  }
}
