import { createHash } from "node:crypto";

/** Three in a row is worth a reviewer's attention even when it stays under the limit. */
const NOTABLE = 3;

/** Notices an agent that keeps doing the same thing: one call over and over, or two calls taking turns. */
export class LoopDetector {
  private readonly recent: string[] = [];
  repeated = false;

  constructor(private readonly limit: number) {}

  /** Records a tool call. Returns what is repeating once it happened `limit` times. */
  record(name: string, input: unknown): "same" | "alternating" | null {
    this.recent.push(
      createHash("sha1")
        .update(name)
        .update("\0")
        .update(JSON.stringify(input) ?? "")
        .digest("base64"),
    );
    if (this.recent.length > this.limit * 2) this.recent.shift();
    const same = this.matching(1) + 1;
    const rounds = same === 1 ? Math.floor((this.matching(2) + 2) / 2) : 0;
    if (Math.max(same, rounds) >= NOTABLE) this.repeated = true;
    if (same >= this.limit) return "same";
    return rounds >= this.limit ? "alternating" : null;
  }

  /** How many of the latest calls equal the call `distance` places before them. */
  private matching(distance: number): number {
    let count = 0;
    for (let i = this.recent.length - 1; i - distance >= 0 && this.recent[i] === this.recent[i - distance]; i--)
      count++;
    return count;
  }
}
