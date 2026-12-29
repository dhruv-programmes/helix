import type { ObjectType } from "@helix/contracts";
import type { ComponentType } from "react";
import { EDITOR } from "@/components/rich-text.tsx";
import { type Loadable, lazy } from "@/lib/loadable.ts";

/**
 * Which screen belongs to an address. Screens load on demand, and all of them load in the background once HELIX is
 * idle, so a later visit renders at once.
 */
export type RouteParams = Record<string, string>;
type Screen = ComponentType<{ params: RouteParams }>;
/** Shows an object beside the current page. */
type Detail = ComponentType<{ id: string }>;

interface Route {
  pattern: string;
  /** Which sidebar item is active. */
  section: string;
  screen: Loadable<Screen>;
  /** Addresses with the same value are one screen, which stays in place when moving between them. */
  keep?: string;
}
const home = () => import("@/modules/home/home.tsx");
const inbox = () => import("@/modules/inbox/inbox.tsx");
const issues = () => import("@/modules/issues/issues.tsx");
const issue = () => import("@/modules/issues/issue.tsx");
const projects = () => import("@/modules/projects/projects.tsx");
const project = () => import("@/modules/projects/project.tsx");
const feedback = () => import("@/modules/feedback/feedback.tsx");
const customers = () => import("@/modules/feedback/customers.tsx");
const recording = () => import("@/modules/feedback/recording.tsx");
const errors = () => import("@/modules/feedback/errors.tsx");
const executions = () => import("@/modules/executions/executions.tsx");
const execution = () => import("@/modules/executions/execution.tsx");
const agents = () => import("@/modules/executions/agents.tsx");
const development = () => import("@/modules/development/development.tsx");
const pullRequest = () => import("@/modules/development/pull-request.tsx");
const knowledge = () => import("@/modules/knowledge/knowledge.tsx");
const automations = () => import("@/modules/automations/automations.tsx");
const analytics = () => import("@/modules/analytics/analytics.tsx");
const integrations = () => import("@/modules/integrations/integrations.tsx");
const settings = () => import("@/modules/settings/settings.tsx");

/** First match wins, so fixed paths come before the ones with parameters. */
export const ROUTES: Route[] = [
  { pattern: "/", section: "home", screen: lazy(home, (m) => m.HomePage) },
  { pattern: "/inbox", section: "inbox", screen: lazy(inbox, (m) => m.InboxPage) },
  { pattern: "/issues", section: "issues", keep: "issues", screen: lazy(issues, (m) => m.IssuesPage) },
  { pattern: "/issues/:key", section: "issues", screen: lazy(issue, (m) => m.IssuePage) },
  { pattern: "/views/:id", section: "issues", keep: "issues", screen: lazy(issues, (m) => m.ViewPage) },
  { pattern: "/projects", section: "projects", screen: lazy(projects, (m) => m.ProjectsPage) },
  { pattern: "/projects/:key", section: "projects", screen: lazy(project, (m) => m.ProjectPage) },
  { pattern: "/feedback", section: "feedback", keep: "feedback", screen: lazy(feedback, (m) => m.FeedbackPage) },
  { pattern: "/feedback/:id", section: "feedback", keep: "feedback", screen: lazy(feedback, (m) => m.FeedbackPage) },
  { pattern: "/customers", section: "customers", screen: lazy(customers, (m) => m.CustomersPage) },
  { pattern: "/customers/:id", section: "customers", screen: lazy(customers, (m) => m.CustomerPage) },
  { pattern: "/recordings/:id", section: "feedback", screen: lazy(recording, (m) => m.RecordingPage) },
  { pattern: "/errors/:id", section: "feedback", screen: lazy(errors, (m) => m.ErrorPage) },
  { pattern: "/executions", section: "executions", screen: lazy(executions, (m) => m.ExecutionsPage) },
  { pattern: "/executions/:id", section: "executions", screen: lazy(execution, (m) => m.ExecutionPage) },
  { pattern: "/agents", section: "executions", screen: lazy(agents, (m) => m.AgentsPage) },
  { pattern: "/agents/:id", section: "executions", screen: lazy(agents, (m) => m.AgentPage) },
  { pattern: "/development", section: "development", screen: lazy(development, (m) => m.DevelopmentPage) },
  { pattern: "/development/:id", section: "development", screen: lazy(pullRequest, (m) => m.PullRequestPage) },
  { pattern: "/knowledge", section: "knowledge", keep: "knowledge", screen: lazy(knowledge, (m) => m.KnowledgePage) },
  {
    pattern: "/knowledge/:id",
    section: "knowledge",
    keep: "knowledge",
    screen: lazy(knowledge, (m) => m.KnowledgePage),
  },
  { pattern: "/automations", section: "automations", screen: lazy(automations, (m) => m.AutomationsPage) },
  { pattern: "/automations/:id", section: "automations", screen: lazy(automations, (m) => m.AutomationPage) },
  { pattern: "/analytics", section: "analytics", screen: lazy(analytics, (m) => m.AnalyticsPage) },
  { pattern: "/integrations", section: "integrations", screen: lazy(integrations, (m) => m.IntegrationsPage) },
  { pattern: "/settings", section: "settings", keep: "settings", screen: lazy(settings, (m) => m.SettingsPage) },
  {
    pattern: "/settings/:section",
    section: "settings",
    keep: "settings",
    screen: lazy(settings, (m) => m.SettingsPage),
  },
];
export const DETAILS: Partial<Record<ObjectType, Loadable<Detail>>> = {
  issue: lazy(issue, (m) => m.IssueDetail),
  feedback: lazy(feedback, (m) => m.FeedbackDetail),
  customer: lazy(customers, (m) => m.CustomerDetail),
  execution: lazy(execution, (m) => m.ExecutionDetail),
  pull_request: lazy(pullRequest, (m) => m.PullRequestDetail),
  document: lazy(knowledge, (m) => m.DocumentDetail),
  automation: lazy(automations, (m) => m.AutomationDetail),
};
export const RESOLVE_DIALOG = lazy(
  () => import("@/modules/executions/resolve-dialog.tsx"),
  (m) => m.ResolveDialog,
);

const compiled = ROUTES.map((route) => ({ route, parts: route.pattern.split("/").filter(Boolean) }));
export function matchRoute(path: string): { route: Route; params: RouteParams } | null {
  const segments = path.split("/").filter(Boolean);
  for (const { route, parts } of compiled) {
    if (parts.length !== segments.length) continue;
    if (!parts.every((part, i) => part.startsWith(":") || part === segments[i])) continue;
    const named = parts.flatMap((part, i) => (part.startsWith(":") ? [[part.slice(1), segments[i] ?? ""]] : []));
    return { route, params: Object.fromEntries(named) };
  }
  return null;
}

/** Loads every screen while nothing else is happening, one at a time, so later navigation is instant. */
export function preloadScreens(): () => void {
  const queue = [
    ...new Set([
      ...ROUTES.map((route) => route.screen),
      ...Object.values(DETAILS),
      RESOLVE_DIALOG,
      EDITOR,
    ] as Loadable<unknown>[]),
  ];
  let stopped = false;
  const idle = (run: () => void) =>
    "requestIdleCallback" in window ? window.requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 200);
  const next = () => {
    const item = queue.shift();
    if (stopped || !item) return;
    void item
      .load()
      .catch(() => {})
      .then(() => idle(next));
  };
  idle(next);
  return () => {
    stopped = true;
  };
}
