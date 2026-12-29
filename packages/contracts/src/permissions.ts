import { z } from "zod";
import type { Role } from "./enums.ts";

/** What an agent may do in one execution. Chosen before dispatch and frozen with the execution. */
export const agentPermissionsSchema = z.object({
  /** Change files in the working copy. Off means investigate only. */
  editFiles: z.boolean(),
  /** Run shell commands in the working copy. */
  runCommands: z.boolean(),
  /** Reach the network from commands. Enforced where the agent CLI supports it; otherwise shown as advisory. */
  network: z.boolean(),
  /** HELIX may push the branch after the agent finishes. The agent never pushes. */
  pushBranch: z.boolean(),
  /** HELIX may open a pull request. Requires pushBranch. */
  openPullRequest: z.boolean(),
  /** Globs the agent may change. Empty means the whole repository. */
  allowedPaths: z.array(z.string().min(1).max(200)).max(50),
});
export type AgentPermissions = z.infer<typeof agentPermissionsSchema>;
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = {
  editFiles: true,
  runCommands: true,
  network: false,
  pushBranch: false,
  openPullRequest: false,
  allowedPaths: [],
};

export const executionLimitsSchema = z.object({
  maxMinutes: z.number().int().min(1).max(480),
  maxCostUsd: z.number().min(0).max(1000).nullable(),
  maxTurns: z.number().int().min(1).max(1000).nullable(),
  /** Identical consecutive tool calls before HELIX stops the run. */
  maxRepeats: z.number().int().min(3).max(50),
});
export type ExecutionLimits = z.infer<typeof executionLimitsSchema>;
export const DEFAULT_EXECUTION_LIMITS: ExecutionLimits = {
  maxMinutes: 45,
  maxCostUsd: null,
  maxTurns: null,
  maxRepeats: 6,
};

export const CAPABILITIES = [
  "workspace.read",
  "issues.write",
  "feedback.write",
  "documents.write",
  "executions.dispatch",
  "executions.review",
  "projects.manage",
  "integrations.manage",
  "automations.manage",
  "agents.manage",
  "members.manage",
  "workspace.manage",
  "audit.read",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const VIEWER: Capability[] = ["workspace.read"];
const MEMBER: Capability[] = [
  ...VIEWER,
  "issues.write",
  "feedback.write",
  "documents.write",
  "executions.dispatch",
  "executions.review",
];
const ADMIN: Capability[] = [
  ...MEMBER,
  "projects.manage",
  "integrations.manage",
  "automations.manage",
  "agents.manage",
  "members.manage",
  "audit.read",
];
export const ROLE_CAPABILITIES: Record<Role, readonly Capability[]> = {
  viewer: VIEWER,
  member: MEMBER,
  admin: ADMIN,
  owner: [...ADMIN, "workspace.manage"],
};
export const can = (role: Role | null | undefined, capability: Capability) =>
  role ? ROLE_CAPABILITIES[role].includes(capability) : false;

/** API token scopes are capabilities, so one rule set covers people and tokens. */
export const tokenScopeSchema = z.enum(CAPABILITIES);
