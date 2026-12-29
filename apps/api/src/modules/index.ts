import type { FastifyInstance } from "fastify";
import type { AppContext } from "../kernel/context.ts";
import { registerAnalytics } from "./analytics.ts";
import { registerAssistant } from "./assistant.ts";
import { registerAuth } from "./auth.ts";
import { registerAutomations } from "./automations.ts";
import { registerCollaboration } from "./collaboration.ts";
import { registerDiagnostics } from "./diagnostics.ts";
import { registerDocuments } from "./documents.ts";
import { registerExecutions } from "./executions.ts";
import { registerFeedback } from "./feedback.ts";
import { registerFiles } from "./files.ts";
import { registerIngest } from "./ingest.ts";
import { registerIntegrations } from "./integrations.ts";
import { registerIssues } from "./issues.ts";
import { registerMcp } from "./mcp.ts";
import { registerProjects } from "./projects.ts";
import { registerPullRequests } from "./pull-requests.ts";
import { registerRunnerProtocol } from "./runner-protocol.ts";
import { registerSearch } from "./search.ts";
import { registerSync } from "./sync.ts";
import { registerSystem } from "./system.ts";
import { registerWebhooks } from "./webhooks.ts";
import { registerWorkspace } from "./workspace.ts";

/** Each module registers its endpoints, job handlers and recurring tasks. */
export const modules: ((app: FastifyInstance, ctx: AppContext) => void | Promise<void>)[] = [
  registerAuth,
  registerSync,
  registerSystem,
  registerWorkspace,
  registerProjects,
  registerIssues,
  registerCollaboration,
  registerDocuments,
  registerFeedback,
  registerIngest,
  registerDiagnostics,
  registerFiles,
  registerExecutions,
  registerRunnerProtocol,
  registerPullRequests,
  registerIntegrations,
  registerWebhooks,
  registerAutomations,
  registerAnalytics,
  registerSearch,
  registerAssistant,
  registerMcp,
];
