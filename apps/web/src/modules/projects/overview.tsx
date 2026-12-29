import { type Application, type Issue, isActiveExecution, isOpenStatus, type Project } from "@helix/contracts";
import { ArchiveRestore, Check, Circle } from "lucide-react";
import type { ReactNode } from "react";
import { openCreateIssue } from "@/app/dialogs.ts";
import { peopleOptions } from "@/commands/core.tsx";
import { ExecutionRow, IssueRow } from "@/components/rows.tsx";
import { Avatar, Badge, Button, LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRelated, useRow } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";
import { type AgentRecord, recordsByAgent } from "../executions/agent-record.ts";
import { archiveProject, updateProject } from "./actions.ts";
import {
  Box,
  HealthWord,
  ObjectRow,
  Quiet,
  Section,
  TextLink,
  useApplications,
  useHealth,
  useProjectFacts,
} from "./parts.tsx";

const PRIORITY_ORDER = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const isUrgent = (issue: Issue) =>
  isOpenStatus(issue.status) && (issue.severity === "critical" || issue.priority === "urgent");
const URGENT = 6;
const RECENT = 5;

export function OverviewTab({ project }: { project: Project }) {
  const base = `/projects/${project.key}`;
  const urgent = useDerived(
    ["issues"],
    () =>
      store
        .by("issues", "projectId", project.id)
        .filter(isUrgent)
        .sort(
          (a, b) =>
            Number(b.severity === "critical") - Number(a.severity === "critical") ||
            PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
            b.updatedAt.localeCompare(a.updatedAt),
        ),
    [project.id],
  );
  const runs = useDerived(
    ["executions"],
    () =>
      store
        .by("executions", "projectId", project.id)
        .filter((run) => run.state === "ready" || isActiveExecution(run.state))
        .sort(
          (a, b) => Number(b.state === "ready") - Number(a.state === "ready") || b.updatedAt.localeCompare(a.updatedAt),
        ),
    [project.id],
  );
  const agents = useDerived(["executions"], () => recordsByAgent(store.by("executions", "projectId", project.id)), [
    project.id,
  ]);
  const resolved = useDerived(
    ["issues"],
    () =>
      store
        .by("issues", "projectId", project.id)
        .filter((issue) => issue.status === "resolved" && issue.resolvedAt !== null)
        .sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""))
        .slice(0, RECENT),
    [project.id],
  );
  const isNew = useDerived(["issues"], () => store.by("issues", "projectId", project.id).length === 0, [project.id]);
  return (
    <div className="@container w-full max-w-6xl px-5 py-5">
      {project.archivedAt && <ArchivedNotice project={project} />}
      <div className="grid gap-x-10 gap-y-8 @4xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-8">
          <Setup project={project} />
          {/* A project without any issue has no health, no urgent work and no results worth a heading. */}
          {!isNew && (
            <>
              {project.archivedAt === null && <Health project={project} />}
              <Section
                title="Urgent"
                action={
                  urgent.length > URGENT && <TextLink href={`${base}?tab=issues`}>Show all {urgent.length}</TextLink>
                }
              >
                {urgent.length === 0 ? (
                  <Quiet>Nothing is critical or urgent.</Quiet>
                ) : (
                  <Box>
                    <ul>
                      {urgent.slice(0, URGENT).map((issue) => (
                        <ObjectRow key={issue.id} target={{ type: "issue", id: issue.id }}>
                          <IssueRow issue={issue} columns={URGENT_COLUMNS} />
                        </ObjectRow>
                      ))}
                    </ul>
                  </Box>
                )}
              </Section>
              <Section
                title="Runs"
                action={agents.length > 0 && <TextLink href={`${base}?tab=runs`}>All runs</TextLink>}
              >
                {runs.length === 0 ? (
                  <Quiet>No run is active, and none waits for a review.</Quiet>
                ) : (
                  <Box>
                    <ul>
                      {runs.slice(0, URGENT).map((run) => (
                        <ObjectRow key={run.id} target={{ type: "execution", id: run.id }}>
                          <ExecutionRow run={run} />
                        </ObjectRow>
                      ))}
                    </ul>
                  </Box>
                )}
              </Section>
              {agents.length > 0 && (
                <Section title="Agents" note="that have worked here">
                  <Box>
                    <ul>
                      {agents.map(({ agentId, record }) => (
                        <AgentHere key={agentId} agentId={agentId} record={record} />
                      ))}
                    </ul>
                  </Box>
                </Section>
              )}
              <Section
                title="Resolved lately"
                action={
                  resolved.length > 0 && (
                    <TextLink href={`${base}?tab=issues&q=${encodeURIComponent("is:closed")}`}>
                      All closed issues
                    </TextLink>
                  )
                }
              >
                {resolved.length === 0 ? (
                  <Quiet>No issue has been resolved yet.</Quiet>
                ) : (
                  <Box>
                    <ul>
                      {resolved.map((issue) => (
                        <ObjectRow key={issue.id} target={{ type: "issue", id: issue.id }}>
                          <IssueRow issue={issue} columns={RESOLVED_COLUMNS} />
                          <Time
                            iso={issue.resolvedAt}
                            className="relative z-[1] w-10 shrink-0 text-right text-xs text-subtle"
                          />
                        </ObjectRow>
                      ))}
                    </ul>
                  </Box>
                )}
              </Section>
            </>
          )}
        </div>
        <Facts project={project} />
      </div>
    </div>
  );
}
function AgentHere({ agentId, record }: { agentId: string; record: AgentRecord }) {
  const agent = useRow("agents", agentId);
  if (!agent) return null;
  return (
    <ObjectRow target={{ type: "agent", id: agentId }}>
      <AgentMark kind={agent.kind} />
      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
      <span className="shrink-0 text-xs tabular-nums text-muted">{plural(record.runs.length, "run")}</span>
      <span className="w-28 shrink-0 text-right text-xs tabular-nums text-muted">
        {record.decided > 0 ? `${record.counts.approved} of ${record.decided} approved` : "No results yet"}
      </span>
      <Time
        iso={record.runs[0]?.createdAt ?? null}
        className="relative z-[1] hidden w-10 shrink-0 text-right text-xs text-subtle @lg:block"
      />
    </ObjectRow>
  );
}
const URGENT_COLUMNS = ["priority", "identifier", "status", "execution", "severity", "assignee", "updated"] as const;
const RESOLVED_COLUMNS = ["identifier", "status", "execution", "assignee"] as const;

function ArchivedNotice({ project }: { project: Project }) {
  const canManage = useCan("projects.manage");
  const sends = useApplications(project.id).length > 0;
  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[10px] bg-sunken px-4 py-3 text-sm">
      <p className="min-w-0 flex-1 basis-64">
        This project is archived. Everything in it can be read, but no issue, repository or application can be added.
        {sends && " Connected applications keep sending."}
      </p>
      {canManage && (
        <Button onClick={() => archiveProject(project.id, false)}>
          <ArchiveRestore /> Restore
        </Button>
      )}
    </div>
  );
}

function Health({ project }: { project: Project }) {
  const { metrics, isPending, error, retry } = useHealth(project.id);
  return (
    <Section title="Health" note="over the last 30 days">
      {error && !metrics ? (
        <LoadError what="the health of this project" error={error} retry={retry} />
      ) : isPending || !metrics ? (
        <Skeleton lines={2} className="max-w-md py-1" />
      ) : (
        <div className="flex flex-col gap-1.5 text-sm">
          <p>
            <HealthWord health={metrics.health} />
          </p>
          <ul className="flex flex-col gap-0.5">
            {metrics.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <p className="text-muted">
            {plural(metrics.opened, "issue was", "issues were")} opened and {metrics.resolved} resolved
            {metrics.reopened > 0 && `, ${metrics.reopened} reopened`}.
          </p>
        </div>
      )}
    </Section>
  );
}

/* ── First steps ── */

interface Step {
  title: string;
  text: string;
  done: boolean;
  label: string;
  /** Where it is done, or what starts it. */
  to: string | (() => void);
}
/** Leads a new project to its first result. Each step is ticked off by what exists, and all of it goes away at the end. */
function Setup({ project }: { project: Project }) {
  const canManage = useCan("projects.manage");
  const canManageAgents = useCan("agents.manage");
  const has = useDerived(
    ["repositories", "applications", "issues", "runners"],
    () => ({
      repository: store.by("repositories", "projectId", project.id).length > 0,
      application: store.by("applications", "projectId", project.id).length > 0,
      event: store.by("applications", "projectId", project.id).some((app) => app.lastEventAt !== null),
      issue: store.by("issues", "projectId", project.id).length > 0,
      runner: store.all("runners").length > 0,
    }),
    [project.id],
  );
  const base = `/projects/${project.key}`;
  const steps: Step[] = [
    {
      title: "Link the code",
      text: "Agents need a repository to work in, and the commands that test and build it.",
      done: has.repository,
      label: "Link a repository",
      to: `${base}?tab=code&link=1`,
    },
    {
      title: "Connect an application",
      text: "One line in your site adds a feedback button and reports errors.",
      done: has.application,
      label: "Connect an application",
      to: `${base}?tab=applications&connect=1`,
    },
    ...(has.application
      ? [
          {
            title: "See the first report arrive",
            text: "Add the snippet to your site, open it, and send a message with the new button.",
            done: has.event,
            label: "Show the snippet",
            to: `${base}?tab=applications`,
          },
        ]
      : []),
    {
      title: "Write down the first issue",
      text: "A bug, a feature or a task. An agent can work on it from there.",
      done: has.issue,
      label: "New issue",
      to: () => openCreateIssue({ projectId: project.id }),
    },
    ...(canManageAgents
      ? [
          {
            title: "Start a runner",
            text: "Agents run on a machine you control. One runner serves the whole workspace.",
            done: has.runner,
            label: "Show runners",
            to: "/agents?tab=runners",
          },
        ]
      : []),
  ];
  // Issues without code or an application are a fine way to use a project. Only empty ones are led by the hand.
  const isStarted = has.issue && (has.repository || has.application);
  if (project.archivedAt !== null || isStarted) return null;
  if (!canManage)
    return has.issue ? null : (
      <Section title="This project is new">
        <Quiet>Issues, feedback and agent runs appear here as soon as there are some.</Quiet>
      </Section>
    );
  const next = steps.find((step) => !step.done);
  return (
    <Section
      title={`Set up ${project.name}`}
      note={`${steps.filter((step) => step.done).length} of ${steps.length} done`}
    >
      <Box>
        <ol>
          {steps.map((step) => (
            <li key={step.title} className="flex items-start gap-3 border-b border-line px-3 py-3 last:border-0">
              {step.done ? (
                <Check className="mt-0.5 size-4 shrink-0 text-good" aria-label="Done" />
              ) : (
                <Circle className="mt-0.5 size-4 shrink-0 text-faint" aria-label="To do" />
              )}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-56">
                  <p className={step.done ? "text-sm text-muted" : "text-sm font-medium"}>{step.title}</p>
                  {!step.done && <p className="text-sm text-muted">{step.text}</p>}
                </div>
                {!step.done && <StepButton step={step} isNext={step === next} />}
              </div>
            </li>
          ))}
        </ol>
      </Box>
    </Section>
  );
}
function StepButton({ step: { label, to }, isNext }: { step: Step; isNext: boolean }) {
  const variant = isNext ? "primary" : "secondary";
  if (typeof to === "function")
    return (
      <Button variant={variant} onClick={to}>
        {label}
      </Button>
    );
  return (
    <Button variant={variant} asChild>
      <Link href={to}>{label}</Link>
    </Button>
  );
}

/* ── Beside it ── */

const Fact = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="border-t border-line py-3 first:border-0 first:pt-0">
    <header className="mb-1.5 flex items-center justify-between gap-2">
      <h2 className="text-xs font-medium text-subtle">{title}</h2>
      {action}
    </header>
    {children}
  </section>
);
function Facts({ project }: { project: Project }) {
  const canManage = useCan("projects.manage");
  const lead = useRow("users", project.leadId);
  const facts = useProjectFacts(project.id);
  const repositories = useRelated("repositories", "projectId", project.id);
  const applications = useApplications(project.id);
  const documents = useDerived(
    ["documents"],
    () =>
      store
        .by("documents", "projectId", project.id)
        .filter((document) => document.archivedAt === null)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [project.id],
  );
  const base = `/projects/${project.key}`;
  return (
    <aside aria-label="About this project" className="min-w-0 text-sm">
      {(project.description || canManage) && (
        <Fact title="About">
          {canManage ? (
            <InlineText
              multiline
              label="What the project is about"
              placeholder="Say what this project is about"
              value={project.description}
              onSave={(description) => updateProject(project.id, { description })}
            />
          ) : (
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{project.description}</p>
          )}
        </Fact>
      )}
      <Fact title="Lead">
        {canManage ? (
          <Picker
            label="Change the lead"
            options={() => peopleOptions((leadId) => void updateProject(project.id, { leadId }), project.leadId)}
            className="-mx-1"
          >
            <Avatar user={lead} size={16} />
            {lead?.name ?? <span className="text-subtle">Nobody yet</span>}
          </Picker>
        ) : lead ? (
          <ObjectLink target={{ type: "user", id: lead.id }} />
        ) : (
          <span className="text-subtle">Nobody yet</span>
        )}
      </Fact>
      <Fact
        title="Code"
        action={
          facts.openPullRequests > 0 && (
            <TextLink href={`${base}?tab=code`}>{plural(facts.openPullRequests, "open pull request")}</TextLink>
          )
        }
      >
        {repositories.length === 0 ? (
          <span className="text-subtle">No repository is linked.</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {repositories.map((repository) => (
              <li key={repository.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <ObjectLink target={{ type: "repository", id: repository.id }} className="pointer-coarse:min-h-10" />
                </span>
                <span className="max-w-24 truncate font-mono text-2xs text-subtle">{repository.defaultBranch}</span>
              </li>
            ))}
          </ul>
        )}
      </Fact>
      <Fact title="Applications">
        {applications.length === 0 ? (
          <span className="text-subtle">None is connected.</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {applications.map((application) => (
              <AppFact key={application.id} application={application} href={base} />
            ))}
          </ul>
        )}
      </Fact>
      <Fact
        title="Documents"
        action={
          documents.length > RECENT && <TextLink href={`${base}?tab=documents`}>Show all {documents.length}</TextLink>
        }
      >
        {documents.length === 0 ? (
          <span className="text-subtle">Nothing is written down yet.</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {documents.slice(0, RECENT).map((document) => (
              <li key={document.id} className="flex min-w-0">
                <ObjectLink target={{ type: "document", id: document.id }} className="pointer-coarse:min-h-10" />
              </li>
            ))}
          </ul>
        )}
      </Fact>
    </aside>
  );
}
function AppFact({ application, href }: { application: Application; href: string }) {
  return (
    <li className="flex items-center gap-2">
      <span className="min-w-0 flex-1">
        <Link
          href={`${href}?tab=applications&application=${application.id}`}
          data-obj={`application:${application.id}`}
          className="block truncate pointer-coarse:py-[11px] hover:underline hover:decoration-line-strong hover:underline-offset-3"
        >
          {application.name}
        </Link>
      </span>
      {application.environment !== "production" && <Badge>{application.environment}</Badge>}
      {application.lastEventAt ? (
        <Time iso={application.lastEventAt} className="text-xs text-subtle" />
      ) : (
        <span className="text-xs text-subtle">No events yet</span>
      )}
    </li>
  );
}
