import {
  AGENT_KIND_LABEL,
  type Agent,
  type AgentKind,
  type AgentPermissions,
  type Execution,
  type ExecutionEnvironment,
  type ExecutionLimits,
  isActiveExecution,
  type Runner,
} from "@helix/contracts";
import { money, plural } from "@/lib/format.ts";

/** Where a run may start: any machine of one sort, or one machine. */
export type Place = { environment: ExecutionEnvironment; runnerId: string | null };

export const canRun = (runner: Runner, kind: AgentKind): boolean =>
  runner.capabilities.some((capability) => capability.kind === kind && capability.available);
const ready = (runner: Runner, kind: AgentKind) => runner.online && canRun(runner, kind);

export const anyRunner = (environment: ExecutionEnvironment) =>
  environment === "local" ? "Any local runner" : "Any cloud runner";

/** The agent that needs the least thought: the one used last, if it is still on, else one that can start right away. */
export function usualAgent(
  agents: readonly Agent[],
  runs: readonly Execution[],
  runners: readonly Runner[],
  userId: string | null,
): Agent | undefined {
  const on = agents.filter((agent) => agent.enabled);
  const mine = runs
    .filter((run) => run.createdBy.type === "user" && run.createdBy.id === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const last = mine.map((run) => on.find((agent) => agent.id === run.agentId)).find(Boolean);
  return last ?? on.find((agent) => runners.some((runner) => ready(runner, agent.kind))) ?? on[0];
}

/** Where it can start soonest. A person's own machine first, because that is where the code usually is. */
export function usualPlace(runners: readonly Runner[], kind: AgentKind): Place {
  const now = runners.filter((runner) => ready(runner, kind));
  const best = now.length > 0 ? now : runners;
  const environment = best.some((runner) => runner.environment === "local") || best.length === 0 ? "local" : "cloud";
  return { environment, runnerId: null };
}

/** Why a run would not start now, or null when a runner can take it. Queueing it is allowed all the same. */
export function whyItWaits(runners: readonly Runner[], kind: AgentKind, place: Place): string | null {
  const label = AGENT_KIND_LABEL[kind];
  if (runners.length === 0) return "No runner is connected yet. The run waits until you start one.";
  const chosen = runners.find((runner) => runner.id === place.runnerId);
  if (chosen) {
    if (!chosen.online) return `${chosen.name} is offline. The run waits until it connects.`;
    if (!canRun(chosen, kind)) return `${chosen.name} does not have ${label}. The run waits until it does.`;
    return chosen.activeCount >= chosen.maxConcurrency
      ? `${chosen.name} is busy. The run starts when it has finished something.`
      : null;
  }
  const near = runners.filter((runner) => runner.environment === place.environment);
  const able = near.filter((runner) => ready(runner, kind));
  if (able.length === 0) {
    const elsewhere = runners.find((runner) => ready(runner, kind));
    return `No ${place.environment} runner with ${label} is online. ${
      elsewhere ? `${elsewhere.name} could start now.` : "The run waits until one connects."
    }`;
  }
  return able.every((runner) => runner.activeCount >= runner.maxConcurrency)
    ? "Every runner that could take this is busy. The run starts when one is free."
    : null;
}

/** An agent works on an issue once at a time. */
export const alreadyOnIt = (runs: readonly Execution[], agentId: string | undefined) =>
  runs.find((run) => run.agentId === agentId && isActiveExecution(run.state));

export const timeLimit = (minutes: number): string =>
  minutes % 60 === 0
    ? plural(minutes / 60, "hour")
    : minutes < 60
      ? plural(minutes, "minute")
      : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

/** What an agent may do and when it stops, as one sentence each. */
export function describeRules(permissions: AgentPermissions, limits: ExecutionLimits): string {
  const may = [
    permissions.editFiles && "change files",
    permissions.runCommands && "run commands",
    permissions.network && "use the network",
  ].filter(Boolean) as string[];
  const mayNot = [
    !permissions.editFiles && "change files",
    !permissions.runCommands && "run commands",
    !permissions.network && "use the network",
  ].filter(Boolean) as string[];
  const first = `May ${may.length > 0 ? list(may) : "only read"}${may.length > 0 && mayNot.length > 0 ? `, but not ${list(mayNot, "or")}` : ""}`;
  const after = permissions.pushBranch
    ? permissions.openPullRequest
      ? "After approval HELIX pushes the branch and opens a pull request"
      : "After approval HELIX pushes the branch"
    : // Without changed files there is no branch to speak of.
      permissions.editFiles
      ? "After approval the branch stays on the runner until a reviewer pushes it"
      : null;
  const stops = [
    timeLimit(limits.maxMinutes),
    limits.maxCostUsd !== null && money(limits.maxCostUsd),
    limits.maxTurns !== null && plural(limits.maxTurns, "turn"),
  ].filter(Boolean) as string[];
  return [
    first,
    permissions.allowedPaths.length > 0 && `Only in ${permissions.allowedPaths.join(", ")}`,
    after,
    `Stops after ${list(stops, "or")}`,
  ]
    .filter(Boolean)
    .map((sentence) => `${sentence}.`)
    .join(" ");
}
const list = (items: readonly string[], word = "and"): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;

/** A pull request needs a pushed branch, so the two are switched together. */
export function permit(
  permissions: AgentPermissions,
  key: Exclude<keyof AgentPermissions, "allowedPaths">,
  allowed: boolean,
): AgentPermissions {
  const next = { ...permissions, [key]: allowed };
  if (key === "openPullRequest" && allowed) next.pushBranch = true;
  if (key === "pushBranch" && !allowed) next.openPullRequest = false;
  return next;
}

/** One path or pattern per line or between commas. */
export const parsePaths = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\n,]/)
      .map((path) => path.trim().replace(/^\.?\//, ""))
      .filter(Boolean),
  ),
];

/**
 * Splits a command the way people type it: spaces separate, quotes keep together. HELIX starts it directly, without a
 * shell, so pipes and variables would arrive as plain text.
 */
export function splitCommand(text: string): string[] {
  const parts: string[] = [];
  // Null between two parts, so that "" counts as an empty argument.
  let part: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    let char = text.charAt(i);
    if (quote === null && /\s/.test(char)) {
      if (part !== null) parts.push(part);
      part = null;
      continue;
    }
    part ??= "";
    if (char === quote) quote = null;
    else if (quote === null && (char === '"' || char === "'")) quote = char;
    else {
      if (char === "\\" && quote === '"' && /["\\]/.test(text.charAt(i + 1))) char = text.charAt(++i);
      part += char;
    }
  }
  if (part !== null) parts.push(part);
  return parts;
}
export const joinCommand = (parts: readonly string[]): string =>
  parts.map((part) => (part === "" || /[\s"']/.test(part) ? `"${part.replace(/(["\\])/g, "\\$1")}"` : part)).join(" ");
