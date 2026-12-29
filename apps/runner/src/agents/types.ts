import type { AgentPermissions, ExecutionLimits, FailureReason } from "@helix/contracts";
import type { Env } from "../env.ts";
import type { Program } from "../process.ts";

export interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  turns: number | null;
}

/** What an agent did, independent of which agent it was. */
export type AgentSignal =
  | { type: "session"; id: string }
  | { type: "message"; text: string }
  | {
      type: "tool_start";
      id: string;
      action: "command" | "edit" | "read" | "search" | "web" | "other";
      name: string;
      /** The command, path or query, for people. */
      target: string;
      /** Everything the tool was given, for telling repeated calls apart. */
      input: unknown;
    }
  | { type: "tool_end"; id: string; ok: boolean; output: string | null; exitCode: number | null; files?: string[] }
  | { type: "log"; text: string }
  | { type: "error"; text: string }
  /** The agent lost its model server and is trying again by itself. `giveUp` says why that cannot help. */
  | { type: "retry"; text: string; giveUp?: string }
  /** Totals for the run so far, as the agent reports them. Interim ones are counted, and told only now and then. */
  | ({ type: "usage"; interim?: true } & AgentUsage)
  | { type: "result"; summary: string | null; failure: { reason: FailureReason; detail: string } | null };

export interface AgentParser {
  /** Never throws: a line it does not understand is a log line. */
  parse(line: string): AgentSignal[];
}

export interface LaunchInput {
  program: Program;
  workdir: string;
  /** Private to this run and deleted afterwards. Outside the working copy, so nothing in it can be committed. */
  privateDir: string;
  prompt: string;
  model: string | null;
  command: readonly string[];
  permissions: AgentPermissions;
  limits: ExecutionLimits;
  /** Set only when the session was started on this machine. */
  sessionRef: string | null;
  mcp: { url: string; token: string } | null;
  env: Env;
}

export interface Launch {
  program: Program;
  args: string[];
  stdin: string;
  env: Env;
  /** What the agent's own tool prevents, and what the agent is only told. Shown to people as an event. */
  enforced: string[];
  advisory: string[];
  notes: string[];
}

export interface AgentAdapter {
  /** The program to look for. Null when the job names it. */
  program: string | null;
  install: string;
  find?(env: Env): Promise<Program | null>;
  /** What would keep an installed agent from working well here. Null when nothing is known to be wrong. */
  check?(program: Program, env: Env): Promise<string | null>;
  launch(input: LaunchInput): Promise<Launch>;
  parser(workdir: string): AgentParser;
  /** Whether it can go on in a session it had before. One that cannot is only told what is already in the working copy. */
  resumes: boolean;
  /** Whether a run that ends without a closing report counts as an error. */
  mustReport: boolean;
}
