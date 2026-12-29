import type { Actor, Capability, Role } from "@helix/contracts";
import type { DatabaseHandle } from "@helix/db";
import type { Logger } from "pino";
import type { Config } from "./config.ts";
import type { Vault } from "./crypto.ts";
import { forbidden } from "./errors.ts";
import type { SyncHub } from "./hub.ts";
import type { JobQueue } from "./jobs.ts";
import type { Storage } from "./storage.ts";

/** Everything a service needs. Created once per process; tests create one per file. */
export interface AppContext {
  config: Config;
  handle: DatabaseHandle;
  db: DatabaseHandle["db"];
  storage: Storage;
  vault: Vault;
  hub: SyncHub;
  jobs: JobQueue;
  log: Logger;
  version: string;
  startedAt: number;
}

/** Who is asking. Built only by authentication, or by `systemCaller` for background work. */
export interface Caller {
  workspaceId: string;
  /** Null for tokens, automations and background work. */
  userId: string | null;
  role: Role | null;
  capabilities: ReadonlySet<Capability>;
  actor: Actor;
  tokenId: string | null;
  /** Set when the caller is the short-lived MCP token of one execution. */
  executionId: string | null;
  ip: string | null;
  mutationId: string | null;
  /** How many automation rules led to this write. Rules stop firing at MAX_AUTOMATION_DEPTH. */
  automationDepth: number;
}

export const MAX_AUTOMATION_DEPTH = 3;

export function requireCapability(caller: Caller, capability: Capability): void {
  if (!caller.capabilities.has(capability)) throw forbidden();
}

export function systemCaller(
  workspaceId: string,
  actor: Actor = { type: "system", id: null, name: "HELIX" },
  capabilities: Capability[] = ["workspace.read", "issues.write", "feedback.write"],
): Caller {
  return {
    workspaceId,
    userId: null,
    role: null,
    capabilities: new Set(capabilities),
    actor,
    tokenId: null,
    executionId: null,
    ip: null,
    mutationId: null,
    automationDepth: 0,
  };
}
