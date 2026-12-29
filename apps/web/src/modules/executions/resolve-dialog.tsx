import {
  AGENT_KIND_LABEL,
  type Agent,
  type AgentPermissions,
  createId,
  type ExecutionDetail,
  type ExecutionLimits,
  type Issue,
  isActiveExecution,
  type Repository,
} from "@helix/contracts";
import { ChevronDown, ChevronRight, Clock, TriangleAlert } from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { useOverlays } from "@/app/dialogs.ts";
import type { CommandOption } from "@/commands/registry.ts";
import { CopyButton } from "@/components/code.tsx";
import { Button, Input, Kbd, Skeleton, Textarea } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError, type ApiInput } from "@/lib/api.ts";
import { ago } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import {
  alreadyOnIt,
  anyRunner,
  canRun,
  describeRules,
  type Place,
  usualAgent,
  usualPlace,
  whyItWaits,
} from "./dispatch.ts";
import { RulesFields } from "./rules.tsx";

const close = () => useOverlays.setState({ resolve: null });
/** What someone wrote for an issue and did not send yet. Closing the dialog by accident costs nothing. */
const drafts = new Map<string, string>();

/** Sends an agent to work on an issue. Everything has a sensible answer already, so mod+enter is usually enough. */
export function ResolveDialog() {
  const request = useOverlays((state) => state.resolve);
  const issue = useRow("issues", request?.issueId);
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => !open && close()}
      title={request?.previousExecutionId ? "Send an agent in again" : "Resolve now"}
      {...(issue ? { description: `${issue.identifier} ${issue.title}` } : {})}
      className="max-w-2xl"
    >
      {request &&
        (issue ? (
          <Prepare
            key={`${request.issueId}:${request.previousExecutionId ?? ""}`}
            issue={issue}
            previousId={request.previousExecutionId ?? null}
            startOver={request.startOver ?? false}
            given={request.instructions ?? ""}
          />
        ) : (
          <p className="px-4 pb-4 text-muted">This issue is not available. It was closed long ago or deleted.</p>
        ))}
    </Dialog>
  );
}

/** Finds out what is known before the form starts, so that nothing in it changes under someone's hands. */
function Prepare({
  issue,
  previousId,
  startOver,
  given,
}: {
  issue: Issue;
  previousId: string | null;
  startOver: boolean;
  given: string;
}) {
  const previous = useApi("executions.get", { params: { id: previousId ?? "" } }, { enabled: previousId !== null });
  const repositories = useDerived(["repositories"], () => store.by("repositories", "projectId", issue.projectId), [
    issue.projectId,
  ]);
  const agents = useTable("agents");
  const enabled = agents.filter((agent) => agent.enabled);
  if (repositories.length === 0) return <NoRepository projectId={issue.projectId} />;
  if (enabled.length === 0) return <NoAgent some={agents.length > 0} />;
  if (previousId && previous.isPending) return <Skeleton lines={7} className="px-4 pb-5" />;
  return (
    <Form
      issue={issue}
      repositories={repositories}
      agents={enabled}
      previous={previous.data?.execution ?? null}
      previousId={previousId}
      startOver={startOver}
      given={given}
    />
  );
}

const Missing = ({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) => (
  <div className="flex flex-col items-start gap-1.5 px-4 pb-5">
    <p className="font-medium">{title}</p>
    <p className="max-w-[60ch] text-muted">{children}</p>
    <div ref={focusAction} className="mt-2">
      {action}
    </div>
  </div>
);
/** Otherwise the dialog puts the focus on its close button, one Enter away from nothing. */
const focusAction = (element: HTMLElement | null) => element?.querySelector("a")?.focus();
function NoRepository({ projectId }: { projectId: string }) {
  const project = useRow("projects", projectId);
  const can = useCan("projects.manage");
  return (
    <Missing
      title={`${project?.name ?? "This project"} has no repository`}
      action={
        can &&
        project && (
          <Button asChild variant="primary">
            <Link href={`/projects/${project.key}?tab=code`} onClick={close}>
              Connect a repository
            </Link>
          </Button>
        )
      }
    >
      An agent needs the code it should change.{" "}
      {can ? "Connect one, then come back to this issue." : "Ask an admin to connect one."}
    </Missing>
  );
}
function NoAgent({ some }: { some: boolean }) {
  const can = useCan("agents.manage");
  return (
    <Missing
      title={some ? "Every agent is turned off" : "There is no agent yet"}
      action={
        <Button asChild variant="primary">
          <Link href="/agents" onClick={close}>
            {can ? (some ? "Turn one on" : "Add an agent") : "Show agents"}
          </Link>
        </Button>
      }
    >
      {can
        ? "Claude Code, Codex, Cursor or a command of your own can do the work, on a machine you control."
        : "Ask an admin to set one up."}
    </Missing>
  );
}

function Form({
  issue,
  repositories,
  agents,
  previous,
  previousId,
  startOver,
  given,
}: {
  issue: Issue;
  repositories: readonly Repository[];
  agents: readonly Agent[];
  previous: ExecutionDetail | null;
  previousId: string | null;
  startOver: boolean;
  given: string;
}) {
  const me = useMyId();
  const runners = useTable("runners");
  const runs = useDerived(["executions"], () => store.by("executions", "issueId", issue.id), [issue.id]);
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  // Chosen once, when the dialog opens. What someone did not touch follows the agent.
  const [first] = useState(() => {
    const agent =
      agents.find((each) => each.id === previous?.agentId) ??
      usualAgent(agents, store.all("executions"), store.all("runners"), me) ??
      (agents[0] as Agent);
    const last = [...runs].sort((a, b) => b.number - a.number)[0];
    const repository =
      repositories.find((each) => each.id === (previous ?? last)?.repositoryId) ?? (repositories[0] as Repository);
    const home = previous && store.get("runners", previous.runnerId);
    const place: Place =
      home && canRun(home, agent.kind)
        ? { environment: home.environment, runnerId: null }
        : usualPlace(store.all("runners"), agent.kind);
    return { agent, repository, place };
  });
  const [agentId, setAgentId] = useState(first.agent.id);
  const [repositoryId, setRepositoryId] = useState(first.repository.id);
  const [place, setPlace] = useState(first.place);
  const [branch, setBranch] = useState<string | null>(
    previous && previous.repositoryId === first.repository.id && previous.baseBranch !== first.repository.defaultBranch
      ? previous.baseBranch
      : null,
  );
  const [ownPermissions, setPermissions] = useState<AgentPermissions | null>(previous?.permissions ?? null);
  const [ownLimits, setLimits] = useState<ExecutionLimits | null>(previous?.limits ?? null);
  // Instructions that come with the request are a text of their own. An unsent draft must not take their place.
  const draft = given ? `${issue.id} ${given}` : issue.id;
  const [instructions, setInstructions] = useState(drafts.get(draft) ?? (given || (previous?.instructions ?? "")));
  const [rules, setRules] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ text: string; fields: Record<string, string> } | null>(null);

  const agent = agents.find((each) => each.id === agentId) ?? first.agent;
  const repository = repositories.find((each) => each.id === repositoryId) ?? first.repository;
  const permissions = ownPermissions ?? agent.permissions;
  const limits = ownLimits ?? agent.limits;
  const busy = alreadyOnIt(runs, agent.id);
  const other = busy ? undefined : runs.find((run) => run.agentId !== agent.id && isActiveExecution(run.state));
  const otherAgent = useRow("agents", other?.agentId);
  const waits = whyItWaits(runners, agent.kind, place);
  const chosenRunner = runners.find((runner) => runner.id === place.runnerId);

  useEffect(() => {
    // The caret goes to the end, after instructions that came along.
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const input = {
    issueId: issue.id,
    repositoryId: repository.id,
    agentId: agent.id,
    environment: place.environment,
    runnerId: place.runnerId,
    instructions,
    ...(branch?.trim() ? { baseBranch: branch.trim() } : {}),
    permissions,
    limits,
    previousExecutionId: previousId,
    startOver,
  };

  const send = async () => {
    if (sending || busy) return;
    setSending(true);
    setError(null);
    const executionId = createId("execution");
    try {
      await mutate("executions.dispatch", { body: { id: executionId, ...input } }, { failure: null });
      drafts.delete(draft);
      close();
      toast({
        message: waits
          ? `${agent.name} is queued for ${issue.identifier}`
          : `${agent.name} was sent to ${issue.identifier}`,
        action: { label: "Watch", run: () => navigate(`/executions/${executionId}`) },
      });
    } catch (reason) {
      const { message } = reason as Error;
      const fields = reason instanceof ApiError ? (reason.fields ?? {}) : {};
      setError({ text: message, fields });
      if (Object.keys(fields).some((key) => key.startsWith("limits") || key.startsWith("permissions"))) setRules(true);
      setSending(false);
    }
  };

  return (
    <form
      className="@container/rules flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void send();
        }
      }}
    >
      <div className="flex flex-col gap-4 px-4 pt-0.5 pb-4">
        {previous && (
          <p className="-mb-1 text-sm text-muted">
            It follows run {previous.number} by {store.get("agents", previous.agentId)?.name ?? "a removed agent"} and
            is told how that one ended.{startOver && " It starts over, without the work that one left."}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Choice
            label="Agent"
            options={() =>
              agents.map(
                (each): CommandOption => ({
                  id: each.id,
                  title: each.name,
                  icon: () => <AgentMark kind={each.kind} />,
                  hint: each.name === AGENT_KIND_LABEL[each.kind] ? (each.model ?? "") : AGENT_KIND_LABEL[each.kind],
                  selected: each.id === agent.id,
                  run: () => {
                    setAgentId(each.id);
                    if (place.runnerId === null) setPlace(usualPlace(store.all("runners"), each.kind));
                  },
                }),
              )
            }
          >
            <AgentMark kind={agent.kind} /> {agent.name}
          </Choice>
          <span className="text-muted">works on</span>
          <Choice
            label="Repository"
            options={() =>
              repositories.map((each) => ({
                id: each.id,
                title: each.name,
                selected: each.id === repository.id,
                run: () => {
                  setRepositoryId(each.id);
                  setBranch(null);
                },
              }))
            }
          >
            {repository.name}
          </Choice>
          <span className="text-muted">from</span>
          <Input
            aria-label="Branch to start from"
            className="h-7 w-28 font-mono text-xs"
            placeholder={repository.defaultBranch}
            value={branch ?? ""}
            aria-invalid={Boolean(error?.fields.baseBranch)}
            onChange={(event) => setBranch(event.target.value)}
          />
          <span className="text-muted">on</span>
          <Choice
            label="Where it runs"
            width={300}
            options={() => {
              const list = store.all("runners");
              const now = Date.now();
              return [
                ...(["local", "cloud"] as const).map(
                  (environment): CommandOption => ({
                    id: environment,
                    title: anyRunner(environment),
                    hint: `${list.filter((runner) => runner.environment === environment && runner.online && canRun(runner, agent.kind)).length} ready`,
                    selected: place.runnerId === null && place.environment === environment,
                    run: () => setPlace({ environment, runnerId: null }),
                  }),
                ),
                ...list.map(
                  (runner): CommandOption => ({
                    id: runner.id,
                    title: runner.name,
                    hint: !runner.online
                      ? runner.lastSeenAt
                        ? `Offline, seen ${ago(runner.lastSeenAt, now)}`
                        : "Never connected"
                      : canRun(runner, agent.kind)
                        ? "Online"
                        : `No ${AGENT_KIND_LABEL[agent.kind]}`,
                    selected: place.runnerId === runner.id,
                    run: () => setPlace({ environment: runner.environment, runnerId: runner.id }),
                  }),
                ),
              ];
            }}
          >
            {chosenRunner?.name ?? anyRunner(place.environment)}
          </Choice>
        </div>
        {error?.fields.baseBranch && <p className="-mt-2 text-xs text-bad">{error.fields.baseBranch}</p>}

        {other && (
          <p className="text-sm text-muted">
            {otherAgent?.name ?? "Another agent"} is on this issue too.{" "}
            <Link
              href={`/executions/${other.id}`}
              onClick={close}
              className="font-medium text-ink underline decoration-line-strong underline-offset-3"
            >
              Watch run {other.number}
            </Link>{" "}
            or send a second one, which proposes its own change.
          </p>
        )}
        <Textarea
          ref={field}
          aria-label="Instructions for the agent"
          className="min-h-20"
          placeholder="Anything the agent should know that is not in the issue"
          value={instructions}
          maxLength={20_000}
          onChange={(event) => {
            setInstructions(event.target.value);
            drafts.set(draft, event.target.value);
          }}
        />

        <div>
          <button
            type="button"
            aria-expanded={rules}
            aria-controls={`${id}-rules`}
            onClick={() => setRules(!rules)}
            className="flex w-full items-start gap-1.5 rounded-md text-left text-sm text-muted hover:text-ink"
          >
            <ChevronRight className={cn("mt-1 size-3 shrink-0 transition-transform", rules && "rotate-90")} />
            <span className="text-pretty">{describeRules(permissions, limits)}</span>
          </button>
          {rules && (
            <div id={`${id}-rules`} className="mt-3 pl-[18px]">
              <RulesFields
                key={agent.id}
                kind={agent.kind}
                permissions={permissions}
                limits={limits}
                onPermissions={setPermissions}
                onLimits={setLimits}
                errors={error?.fields ?? {}}
              />
              {(ownPermissions || ownLimits) && (
                <Button
                  variant="ghost"
                  className="mt-2 -ml-2.5"
                  onClick={() => {
                    setPermissions(null);
                    setLimits(null);
                    setRules(false);
                  }}
                >
                  Use what is set for {agent.name}
                </Button>
              )}
            </div>
          )}
        </div>
        <Brief input={input} wait={waits} />
      </div>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-raised px-4 py-2.5">
        <div className={cn("min-w-0 flex-1 text-sm", (error || busy || waits) && "basis-56")} aria-live="polite">
          {error ? (
            <p className="text-bad">{error.text}</p>
          ) : busy ? (
            <p>
              {agent.name} is already on this issue.{" "}
              <Link
                href={`/executions/${busy.id}`}
                onClick={close}
                className="font-medium underline decoration-line-strong underline-offset-3"
              >
                Watch run {busy.number}
              </Link>{" "}
              <span className="text-muted">or choose another agent.</span>
            </p>
          ) : waits ? (
            <p className="flex items-start gap-1.5 text-muted">
              <Clock className="mt-[3px] size-3.5 shrink-0 text-warn" aria-hidden />
              <span className="text-pretty">
                {waits}{" "}
                {runners.length === 0 && (
                  <Link
                    href="/agents?tab=runners"
                    onClick={close}
                    className="font-medium text-ink underline decoration-line-strong underline-offset-3"
                  >
                    How to start one
                  </Link>
                )}
              </span>
            </p>
          ) : null}
        </div>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="agent" disabled={sending || Boolean(busy)}>
          {sending ? "Sending" : waits ? `Queue ${agent.name}` : `Send ${agent.name}`}
          <Kbd keys="mod+enter" className="text-inherit" />
        </Button>
      </div>
    </form>
  );
}

function Choice({
  label,
  children,
  width = 240,
  options,
}: {
  label: string;
  children: ReactNode;
  width?: number;
  options: () => CommandOption[];
}) {
  return (
    <Picker
      label={label}
      width={width}
      options={options}
      className="h-7 max-w-full bg-raised px-2 font-medium shadow-control"
    >
      <span className="flex min-w-0 items-center gap-1.5 truncate">{children}</span>
      <ChevronDown className="size-3 shrink-0 text-faint" />
    </Picker>
  );
}

type BriefInput = ApiInput<"executions.preview">["body"];
/** What is worth knowing before the agent starts, and word for word what it will read. */
function Brief({ input, wait }: { input: BriefInput; wait: string | null }) {
  const [open, setOpen] = useState(false);
  // Follows the typing at a distance, so that a request is not sent for every letter.
  const settled = useSettled(input);
  // The issue may have changed since the last look, and nothing announces that for this entry.
  const brief = useApi("executions.preview", { body: settled }, { keepPrevious: true, staleTime: 0 });
  // Until the answer for these choices arrives, the last one is dimmed rather than passed off as current.
  const old = brief.isPlaceholderData || JSON.stringify(settled) !== JSON.stringify(input);
  const text = useDeferredValue(brief.data?.prompt ?? "");
  // The footer already says when no runner is online.
  const warnings = (brief.data?.warnings ?? []).filter(
    (warning) => !(wait && /^No (local |cloud )?runner with /.test(warning)),
  );
  return (
    <div aria-busy={old} className={cn("flex flex-col gap-3 transition-opacity", old && "opacity-50")}>
      {warnings.length > 0 && (
        <ul aria-label="Good to know" className="flex flex-col gap-1 text-xs text-muted">
          {warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-1.5">
              <TriangleAlert className="mt-0.5 size-3 shrink-0 text-warn" aria-hidden />
              <span className="text-pretty">{warning}</span>
            </li>
          ))}
        </ul>
      )}
      {brief.error && <p className="text-xs text-bad">The brief cannot be shown. {brief.error.message}</p>}
      <div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-1.5 text-sm text-muted hover:text-ink"
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
          The brief it gets
        </button>
        {open &&
          (text ? (
            <div className="group relative mt-2">
              <pre className="hx-scroll max-h-72 overflow-auto rounded-md bg-sunken px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--hx-line)] [overflow-wrap:anywhere]">
                {text}
              </pre>
              <CopyButton text={text} label="Copy the brief" className="absolute top-1 right-1 bg-sunken" />
            </div>
          ) : (
            !brief.error && <Skeleton lines={6} className="mt-3 pl-[18px]" />
          ))}
      </div>
    </div>
  );
}
function useSettled<T>(value: T, delay = 350): T {
  const key = JSON.stringify(value);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(key), delay);
    return () => clearTimeout(timer);
  }, [key, delay]);
  return JSON.parse(settled) as T;
}
