import type { FailureReason } from "@helix/contracts";
import type { AgentKey, PersonKey } from "./people.ts";

/** What the agent did, in order. `run` is a command with its exit code and what it printed. */
export type Step =
  | [kind: "say" | "read" | "search" | "edit", text: string]
  | [kind: "run", command: string, exitCode: number, output?: string];

export interface FileChange {
  path: string;
  status: "added" | "modified";
  /** First line in the old file, and unified diff lines without the header. */
  hunks: [line: number, body: string][];
}
export const edit = (path: string, ...hunks: FileChange["hunks"]): FileChange => ({ path, status: "modified", hunks });
export const create = (path: string, content: string): FileChange => ({
  path,
  status: "added",
  hunks: [
    [
      0,
      content
        .split("\n")
        .map((line) => `+${line}`)
        .join("\n"),
    ],
  ],
});

export type Outcome =
  /** Approved and merged in time for the issue's resolution. */
  | { end: "merged"; by: PersonKey; note?: string; deployed?: true; confirmedBy?: PersonKey }
  /** Approved, with a pull request that still waits. */
  | { end: "approved"; by: PersonKey; hours: number; note?: string; draft?: true }
  | { end: "rejected" | "changes_requested"; by: PersonKey; hours: number; note: string }
  | { end: "failed"; reason: FailureReason; detail: string }
  | { end: "ready" | "canceled" | "paused" | "queued" | "preparing" | "running" | "verifying" };

export interface RunSeed {
  issue: string;
  agent: AgentKey;
  cloud?: true;
  by: PersonKey;
  /** Days before now when it was dispatched. */
  age: number;
  /** How long the agent worked. */
  minutes: number;
  instructions?: string;
  /** Only allowed to look. */
  investigate?: true;
  /** Continues from the commits of the previous run on this issue. */
  follows?: true;
  steps: Step[];
  files?: FileChange[];
  summary?: string;
  /** What the agent said about its own work. True unless noted. */
  solved?: false;
  /** What the tests printed when HELIX ran them and they failed. */
  testsFailed?: string;
  /** The runner disappeared before the checks in a clean checkout were done. */
  notVerified?: true;
  outcome: Outcome;
}
