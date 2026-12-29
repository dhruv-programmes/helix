import type { AgentKind, RunnerBody } from "@helix/contracts";
import type { Api } from "../api.ts";
import type { JobControl } from "../control.ts";
import type { Env } from "../env.ts";
import type { EventStream } from "../events.ts";
import type { Logger } from "../log.ts";
import type { Redactor } from "../redact.ts";
import type { Workspaces } from "../workspaces.ts";

export type Outcome = Omit<RunnerBody<"finish">, "leaseToken">;

export const succeeded = (mergeSha: string | null = null): Outcome => ({
  outcome: "succeeded",
  failureReason: null,
  failureDetail: null,
  mergeSha,
});

/** Calls about one job, with its id and lease filled in and a lost lease turned into a halt. */
export interface JobApi {
  started(baseSha: string): Promise<void>;
  proposal(body: Omit<RunnerBody<"proposal">, "leaseToken">): Promise<void>;
  checks(body: Omit<RunnerBody<"checks">, "leaseToken">): Promise<void>;
  file(id: string): Promise<Buffer>;
}

const RETRY_MS = 10 * 60_000;

export function jobApi(api: Api, jobId: string, leaseToken: string, control: JobControl): JobApi {
  const options = { jobId, signal: control.signal, retryForMs: RETRY_MS };
  return {
    async started(baseSha) {
      await control.guard(api.call("started", { leaseToken, baseSha }, options));
    },
    async proposal(body) {
      await control.guard(api.call("proposal", { leaseToken, ...body }, { ...options, timeoutMs: 120_000 }));
    },
    async checks(body) {
      await control.guard(api.call("checks", { leaseToken, ...body }, options));
    },
    // Not worth holding up the agent for long: it can work without a file, and is told that one is missing.
    file: (id) =>
      control.guard(api.file(jobId, id, leaseToken, { signal: control.signal, retryForMs: 15_000, timeoutMs: 60_000 })),
  };
}

export interface JobContext {
  api: JobApi;
  control: JobControl;
  events: EventStream;
  workspaces: Workspaces;
  redactor: Redactor;
  log: Logger;
  env: Env;
  /** The agents this runner was started for. Null when any may work here. */
  allowedAgents: readonly AgentKind[] | null;
  /** Where this runner reaches HELIX. */
  url: string;
  minuteMs: number;
  /** What the agent has used so far. Null when no agent was started. */
  usage: Outcome["usage"];
  /** What a run that ends early had changed. Goes to HELIX with the outcome. */
  unfinished: Outcome["unfinished"];
  /** Whether HELIX knows how the job ended. It stays false when the runner is closed or loses the job. */
  isReported: boolean;
  /** Cleaning up happens after the outcome was reported, so nobody waits for a large folder to be deleted. */
  afterwards(task: () => Promise<void>): void;
}
