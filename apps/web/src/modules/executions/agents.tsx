import { AGENT_KIND_LABEL, type Agent, type Execution, type ExecutionLimits, type ObjectRef } from "@helix/contracts";
import { Bot, MoreHorizontal, Plus, Power, Star, Trash2 } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { ObjectList } from "@/components/list.tsx";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Page } from "@/components/page.tsx";
import { ExecutionRow } from "@/components/rows.tsx";
import {
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Skeleton,
  Switch,
  Textarea,
  Time,
} from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { change } from "@/data/mutate.ts";
import { refKey } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { duration, money, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Part } from "@/modules/issues/issue.tsx";
import { Link } from "@/nav/link.tsx";
import { navigate, setQuery, useQueryParam } from "@/nav/router.ts";
import { AddAgentDialog, CommandHelp, KIND_HELP, MODEL_PLACEHOLDER } from "./agent-dialog.tsx";
import { type AgentRecord, OUTCOME_LABEL, type Outcome, outcomeOf, recordOf } from "./agent-record.ts";
import { canRun, describeRules, joinCommand, splitCommand } from "./dispatch.ts";
import { PERMISSIONS, RulesFields } from "./rules.tsx";
import { RunnerNotice } from "./runner-notice.tsx";
import { AddRunnerDialog, Runners } from "./runners.tsx";

const renderAgent = (agent: Agent) => <AgentRow agent={agent} />;

export function AgentsPage(_props: { params: Record<string, string> }) {
  const tab = useQueryParam("tab") === "runners" ? "runners" : "agents";
  const agents = useDerived(["agents"], () =>
    [...store.all("agents")].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name)),
  );
  const runners = useTable("runners");
  const canManage = useCan("agents.manage");
  const [adding, setAdding] = useState<"agent" | "runner" | null>(null);
  const commands = useMemo(
    (): Command[] =>
      canManage
        ? [
            { id: "agents.add", title: "Add an agent", group: "Create", icon: Bot, run: () => setAdding("agent") },
            { id: "runners.add", title: "Add a runner", group: "Create", icon: Plus, run: () => setAdding("runner") },
          ]
        : [],
    [canManage],
  );
  useCommands(commands);
  const groups = useMemo(() => [{ key: "agents", items: agents }], [agents]);
  return (
    <Page
      title={tab === "agents" ? "Agents" : "Runners"}
      label="Agents and runners"
      documentTitle="Agents and runners"
      tabs={[
        { value: "agents", label: "Agents", count: agents.length },
        { value: "runners", label: "Runners", count: runners.length },
      ]}
      tab={tab}
      onTabChange={(value) => setQuery({ tab: value === "runners" ? "runners" : null }, {})}
      headerActions={
        canManage && (
          <Button variant="primary" onClick={() => setAdding(tab === "agents" ? "agent" : "runner")}>
            <Plus /> {tab === "agents" ? "Add an agent" : "Add a runner"}
          </Button>
        )
      }
      scroll={false}
    >
      {tab === "agents" ? (
        <>
          {agents.length > 0 && <RunnerNotice />}
          <ObjectList
            id="agents"
            type="agent"
            label="Agents"
            groups={groups}
            renderRow={renderAgent}
            selectable={false}
            lines={2}
            empty={
              <EmptyState
                icon={<Bot />}
                title="No agent yet"
                action={
                  canManage && (
                    <Button variant="primary" onClick={() => setAdding("agent")}>
                      <Plus /> Add an agent
                    </Button>
                  )
                }
              >
                Add Claude Code, Codex, Cursor or a command of your own, and decide what it may do.
              </EmptyState>
            }
          />
        </>
      ) : (
        <Runners onAdd={() => setAdding("runner")} />
      )}
      <AddAgentDialog open={adding === "agent"} onClose={() => setAdding(null)} />
      <AddRunnerDialog open={adding === "runner"} onClose={() => setAdding(null)} />
    </Page>
  );
}

function AgentRow({ agent }: { agent: Agent }) {
  const record = useDerived(["executions"], () => recordOf(store.by("executions", "agentId", agent.id)), [agent.id]);
  const last = record.runs[0];
  return (
    <span className={cn("flex min-w-0 flex-1 items-center gap-3", !agent.enabled && "opacity-60")}>
      <AgentMark kind={agent.kind} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span className="truncate font-medium">{agent.name}</span>
          <span className="truncate text-xs text-subtle">
            {agent.enabled
              ? (agent.model ?? (agent.name === AGENT_KIND_LABEL[agent.kind] ? "" : AGENT_KIND_LABEL[agent.kind]))
              : "Turned off"}
          </span>
        </span>
        <span className="truncate text-xs text-muted">{describeRules(agent.permissions, agent.limits)}</span>
      </span>
      <span className="hidden shrink-0 gap-2 text-xs empty:hidden @xl/dashboard-shell:flex">
        {NOW.map(
          ({ outcome, word, tone }) =>
            record.counts[outcome] > 0 && (
              <span key={outcome} className={tone}>
                {record.counts[outcome]} {word}
              </span>
            ),
        )}
      </span>
      <Recent record={record} className="hidden @3xl/dashboard-shell:flex" />
      <span className="hidden w-32 shrink-0 text-right text-xs tabular-nums text-muted @2xl/dashboard-shell:block">
        {record.decided > 0 ? `${record.counts.approved} of ${record.decided} approved` : "No results yet"}
      </span>
      <Time
        iso={last?.createdAt ?? null}
        className="hidden w-10 shrink-0 text-right text-xs text-subtle @lg/dashboard-shell:block"
      />
    </span>
  );
}

const NOW = [
  { outcome: "working", word: "working", tone: "text-agent" },
  { outcome: "paused", word: "paused", tone: "text-warn" },
  { outcome: "queued", word: "waiting", tone: "text-subtle" },
] as const satisfies readonly { outcome: Outcome; word: string; tone: string }[];
const OUTCOME_TONE: Record<Outcome, string> = {
  approved: "bg-good",
  sent_back: "bg-warn",
  rejected: "bg-bad",
  failed: "shadow-[inset_0_0_0_1.5px_var(--hx-bad)]",
  canceled: "bg-line-strong",
  waiting: "bg-review",
  working: "bg-agent",
  paused: "shadow-[inset_0_0_0_1.5px_var(--hx-warn)]",
  queued: "shadow-[inset_0_0_0_1.5px_var(--hx-line-strong)]",
};
const SHOWN = 12;
/** The latest runs, oldest first, one mark each. */
function Recent({ record, className }: { record: AgentRecord; className?: string }) {
  const runs = record.runs.slice(0, SHOWN).reverse();
  if (runs.length === 0) return null;
  const words = runs.map((run) => `run ${run.number} ${OUTCOME_LABEL[outcomeOf(run)].toLowerCase()}`).join(", ");
  return (
    <span role="img" aria-label={`Latest runs: ${words}`} className={cn("shrink-0 items-center gap-[3px]", className)}>
      {runs.map((run) => (
        <span
          key={run.id}
          data-tip={`Run ${run.number}: ${OUTCOME_LABEL[outcomeOf(run)]}`}
          className={cn("h-3.5 w-1.5 rounded-[2px]", OUTCOME_TONE[outcomeOf(run)])}
        />
      ))}
    </span>
  );
}

/* ── One agent ── */

export function AgentPage({ params }: { params: Record<string, string> }) {
  const agent = useRow("agents", params.id);
  const loaded = useTable("agents").length > 0;
  if (agent) return <Found key={agent.id} agent={agent} />;
  return (
    <Page title="Agent">
      {loaded ? (
        <EmptyState
          title="This agent does not exist"
          action={
            <Button asChild>
              <Link href="/agents">Show agents</Link>
            </Button>
          }
        >
          It was removed, or the address is wrong.
        </EmptyState>
      ) : (
        <Skeleton lines={8} className="p-5" />
      )}
    </Page>
  );
}

type Settings = Partial<Omit<Agent, "id" | "kind" | "createdAt" | "updatedAt">>;
function updateAgent(agent: Agent, patch: Settings): Promise<boolean> {
  return change(
    "agents.update",
    { params: { id: agent.id }, body: patch },
    { optimistic: [{ collection: "agents", id: agent.id, change: patch }], failure: `change ${agent.name}` },
  );
}

function Found({ agent }: { agent: Agent }) {
  const target: ObjectRef = { type: "agent", id: agent.id };
  const canManage = useCan("agents.manage");
  const starred = isFavorite(usePreference("favorites"), target);
  const record = useDerived(["executions"], () => recordOf(store.by("executions", "agentId", agent.id)), [agent.id]);
  const used = record.runs.length > 0;
  const commands = useMemo((): Command[] => {
    if (!canManage) return [];
    return [
      {
        id: "agent.toggle",
        title: agent.enabled ? `Turn ${agent.name} off` : `Turn ${agent.name} on`,
        group: "Execution",
        icon: Power,
        run: () => updateAgent(agent, { enabled: !agent.enabled }),
      },
      {
        id: "agent.remove",
        title: `Remove ${agent.name}`,
        group: "Execution",
        icon: Trash2,
        danger: true,
        run: () => removeAgent(agent, used),
      },
    ];
  }, [agent, canManage, used]);
  useCommands(commands);
  return (
    <Page
      target={target}
      documentTitle={agent.name}
      label={agent.name}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          <Link href="/agents" className="text-muted hover:text-ink">
            Agents
          </Link>
          <span className="text-faint">/</span>
          <span className="truncate font-semibold">{agent.name}</span>
        </span>
      }
      headerActions={
        <>
          <IconButton
            label={starred ? "Remove from favorites" : "Add to favorites"}
            shortcut="shift+f"
            onClick={() => toggleFavorite(target)}
          >
            <Star className={cn(starred && "fill-current")} />
          </IconButton>
          {canManage && (
            <DashboardMenu>
              <DashboardMenuTrigger asChild>
                <IconButton label="More actions">
                  <MoreHorizontal />
                </IconButton>
              </DashboardMenuTrigger>
              <DashboardMenuContent align="end">
                <DashboardMenuItem onSelect={() => removeAgent(agent, used)}>
                  <Trash2 className="size-3.5" /> Remove
                </DashboardMenuItem>
              </DashboardMenuContent>
            </DashboardMenu>
          )}
        </>
      }
    >
      <div className="@container/run flex min-h-full flex-col">
        <div className="grid flex-1 grid-cols-1 content-start @3xl/run:grid-cols-[minmax(0,1fr)_280px] @3xl/run:content-stretch">
          <div className="flex min-w-0 max-w-[880px] flex-col gap-7 px-5 pt-5 pb-12">
            <div>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <InlineText
                    value={agent.name}
                    label="Name"
                    disabled={!canManage}
                    className="text-lg leading-snug font-semibold tracking-[-0.01em]"
                    onSave={(name) => updateAgent(agent, { name })}
                  />
                </div>
                <span className="flex h-7 shrink-0 items-center gap-2 text-sm">
                  <span className={agent.enabled ? "" : "text-muted"}>{agent.enabled ? "On" : "Turned off"}</span>
                  <Switch
                    label={`${agent.name} may be sent to work`}
                    checked={agent.enabled}
                    disabled={!canManage}
                    onChange={(enabled) => updateAgent(agent, { enabled })}
                  />
                </span>
              </div>
              <p className="mt-1 flex items-start gap-2 text-sm text-muted">
                <AgentMark kind={agent.kind} />
                <span className="text-pretty">{KIND_HELP[agent.kind]}</span>
              </p>
            </div>
            <Setup agent={agent} canManage={canManage} />
            <Rules agent={agent} canManage={canManage} />
            <LatestRuns agent={agent} runs={record.runs} />
          </div>
          <aside aria-label="Results" className="border-line px-5 pt-5 pb-10 @3xl/run:border-l">
            <Results record={record} />
            <WhereItRuns agent={agent} />
          </aside>
        </div>
      </div>
    </Page>
  );
}

function removeAgent(agent: Agent, used: boolean): void {
  // Its runs have to keep saying who did the work, so an agent with a history can only be turned off.
  if (used && !agent.enabled) {
    toast({
      message: `${agent.name} cannot be removed`,
      detail: "It has runs, and they keep saying who did the work. It is turned off already.",
    });
    return;
  }
  if (used) {
    confirmAction({
      title: `${agent.name} cannot be removed`,
      description: "It has runs, and they keep saying who did the work. Turned off, it can no longer be sent to work.",
      confirmLabel: "Turn it off",
      onConfirm: () => updateAgent(agent, { enabled: false }),
    });
    return;
  }
  confirmAction({
    title: `Remove ${agent.name}?`,
    description: "Its settings and instructions are deleted.",
    confirmLabel: "Remove agent",
    tone: "danger",
    onConfirm: () =>
      change(
        "agents.delete",
        { params: { id: agent.id } },
        {
          failure: `remove ${agent.name}`,
          onSuccess: () => {
            toast({ message: `${agent.name} was removed` });
            navigate("/agents", { replace: true });
          },
        },
      ),
  });
}

/** Text is saved when someone leaves the field. Until they write something, the field follows what is stored. */
function useDraft(saved: string, save: (text: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? saved,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: () => {
      if (draft !== null && draft !== saved) save(draft);
      setDraft(null);
    },
  };
}

function Setup({ agent, canManage }: { agent: Agent; canManage: boolean }) {
  const id = useId();
  const saved = joinCommand(agent.command);
  const command = useDraft(saved, (text) => {
    const parts = splitCommand(text);
    if (parts.length > 0) updateAgent(agent, { command: parts });
  });
  const model = useDraft(agent.model ?? "", (text) => updateAgent(agent, { model: text.trim() || null }));
  const instructions = useDraft(agent.instructions, (text) => updateAgent(agent, { instructions: text }));
  const missing = command.value.trim() === "";
  return (
    <div className="flex flex-col gap-4">
      {agent.kind === "command" ? (
        <Field
          label="Command"
          htmlFor={`${id}-command`}
          help={<CommandHelp />}
          error={missing ? "An agent of this kind needs a command. Leaving it empty keeps the last one." : undefined}
        >
          <Textarea
            id={`${id}-command`}
            className="min-h-8 font-mono text-xs [overflow-wrap:anywhere]"
            spellCheck={false}
            disabled={!canManage}
            aria-invalid={missing}
            {...command}
          />
        </Field>
      ) : (
        <Field label="Model" htmlFor={`${id}-model`} optional>
          <Input
            id={`${id}-model`}
            className="max-w-sm"
            disabled={!canManage}
            maxLength={120}
            placeholder={MODEL_PLACEHOLDER}
            {...model}
          />
        </Field>
      )}
      <Field
        label="Standing instructions"
        htmlFor={`${id}-instructions`}
        optional
        help="Part of every brief this agent gets, before what someone adds for one issue."
      >
        <Textarea
          id={`${id}-instructions`}
          disabled={!canManage}
          maxLength={20_000}
          placeholder="Write a test before the fix. Keep changes small."
          {...instructions}
        />
      </Field>
    </div>
  );
}

function Rules({ agent, canManage }: { agent: Agent; canManage: boolean }) {
  // Numbers and paths are written in steps. They are saved when the person moves on, a switch right away.
  const [limits, setLimits] = useState<ExecutionLimits | null>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const save = () => {
    if (limits) updateAgent(agent, { limits });
    if (paths) updateAgent(agent, { permissions: { ...agent.permissions, allowedPaths: paths } });
    setLimits(null);
    setPaths(null);
  };
  return (
    <Part title="Rules" note="Can be changed for a single run">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only listens for the focus leaving a field inside */}
      <div className="@container/rules" onBlur={save}>
        <RulesFields
          kind={agent.kind}
          permissions={paths ? { ...agent.permissions, allowedPaths: paths } : agent.permissions}
          limits={limits ?? agent.limits}
          disabled={!canManage}
          onLimits={setLimits}
          onPermissions={(next) => {
            const before = paths ?? agent.permissions.allowedPaths;
            if (next.allowedPaths.join("\n") !== before.join("\n")) setPaths(next.allowedPaths);
            else if (PERMISSIONS.some((key) => next[key] !== agent.permissions[key]))
              updateAgent(agent, { permissions: next });
          }}
        />
      </div>
    </Part>
  );
}

const LATEST = 8;
function LatestRuns({ agent, runs }: { agent: Agent; runs: readonly Execution[] }) {
  return (
    <Part
      title="Latest runs"
      action={
        runs.length > LATEST && (
          <Button asChild variant="ghost">
            <Link href={`/executions?q=${encodeURIComponent(`agent:"${agent.name}"`)}`}>Show all {runs.length}</Link>
          </Button>
        )
      }
    >
      {runs.length === 0 ? (
        <p className="text-sm text-muted">
          {agent.name} has not worked on anything yet. Open an issue and choose Resolve now.
        </p>
      ) : (
        <ul className="overflow-hidden rounded-[10px] bg-raised shadow-control">
          {runs.slice(0, LATEST).map((run) => (
            <li
              key={run.id}
              className="relative flex h-(--hx-row) items-center gap-2.5 border-b border-line px-3 text-sm transition-colors last:border-0 hover:bg-hover"
            >
              <Link
                href={`/executions/${run.id}`}
                aria-label={`Run ${run.number}`}
                data-obj={refKey({ type: "execution", id: run.id })}
                className="absolute inset-0"
              />
              <ExecutionRow run={run} />
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}

const ORDER: readonly Outcome[] = [
  "approved",
  "sent_back",
  "rejected",
  "failed",
  "canceled",
  "waiting",
  "working",
  "paused",
  "queued",
];
function Results({ record }: { record: AgentRecord }) {
  if (record.runs.length === 0)
    return (
      <SideTitle title="Results">
        <p className="text-sm text-muted">Nothing yet. What people decide about its runs is counted here.</p>
      </SideTitle>
    );
  return (
    <SideTitle title={`Results of ${plural(record.runs.length, "run")}`}>
      <Recent record={record} className="mb-3 flex" />
      <dl className="flex flex-col gap-1.5 text-sm">
        {ORDER.filter((outcome) => record.counts[outcome] > 0).map((outcome) => (
          <div key={outcome} className="flex items-center gap-2">
            <span className={cn("h-3 w-1.5 rounded-[2px]", OUTCOME_TONE[outcome])} aria-hidden />
            <dt className="flex-1 text-muted">{OUTCOME_LABEL[outcome]}</dt>
            <dd className="tabular-nums">{record.counts[outcome]}</dd>
          </div>
        ))}
      </dl>
      <dl className="mt-3 flex flex-col gap-1.5 border-t border-line pt-3 text-sm">
        <Row label="Typical time">{record.typicalMs === null ? "Not known" : duration(record.typicalMs)}</Row>
        <Row label="Cost in total">{record.costUsd === null ? "Not reported" : money(record.costUsd)}</Row>
      </dl>
    </SideTitle>
  );
}
const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center gap-2">
    <dt className="flex-1 text-muted">{label}</dt>
    <dd className="tabular-nums">{children}</dd>
  </div>
);
const SideTitle = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-6 first:mt-0">
    <h2 className="mb-2.5 text-xs font-medium text-subtle">{title}</h2>
    {children}
  </section>
);

function WhereItRuns({ agent }: { agent: Agent }) {
  const runners = useTable("runners").filter((runner) => canRun(runner, agent.kind));
  return (
    <SideTitle title="Runners that have it">
      {runners.length === 0 ? (
        <p className="text-sm text-muted">
          None.{" "}
          <Link href="/agents?tab=runners" className="text-ink underline decoration-line-strong underline-offset-3">
            Show runners
          </Link>
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm">
          {runners.map((runner) => (
            <li key={runner.id} className="flex items-center gap-2">
              <span
                className={cn("size-2 shrink-0 rounded-full", runner.online ? "bg-good" : "bg-line-strong")}
                aria-hidden
              />
              <Link
                href="/agents?tab=runners"
                className="min-w-0 flex-1 truncate hover:underline pointer-coarse:py-[11px]"
              >
                {runner.name}
              </Link>
              <span className="text-xs text-subtle">{runner.online ? "Online" : "Offline"}</span>
            </li>
          ))}
        </ul>
      )}
    </SideTitle>
  );
}
