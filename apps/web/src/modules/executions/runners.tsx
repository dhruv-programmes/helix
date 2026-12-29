import { AGENT_KIND_LABEL, type ExecutionEnvironment, isWorkingExecution, type Runner } from "@helix/contracts";
import { ChevronRight, Circle, CircleCheck, Plus, ServerOff, Trash2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, EmptyState, Field, IconButton, Input, Kbd } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { confirmAction, Dialog } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRelated, useRow, useTable } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, dateTime, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { localFolders, type Shell, startCommands } from "./start-commands.ts";

/** The machines agents work on. One that sits on a desk and one in a cloud run the same program. */
export function Runners({ onAdd }: { onAdd: () => void }) {
  const runners = useDerived(["runners"], () =>
    [...store.all("runners")].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
  );
  const canManage = useCan("agents.manage");
  if (runners.length === 0)
    return (
      <EmptyState
        icon={<ServerOff />}
        title="No runner is connected"
        action={
          canManage && (
            <Button variant="primary" onClick={onAdd}>
              <Plus /> Add a runner
            </Button>
          )
        }
      >
        A runner is a small program on a machine you control: your own computer, a server or a container. Agents work
        there, and only there.{!canManage && " Ask an admin to add one."}
      </EmptyState>
    );
  return (
    <div className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto">
      <ul>
        {runners.map((runner) => (
          <RunnerRow key={runner.id} runner={runner} canManage={canManage} />
        ))}
      </ul>
      <p className="max-w-[80ch] px-5 py-4 text-xs text-pretty text-subtle">
        A runner only calls out, so no port has to be open. Agents and the commands of your repositories run there with
        the rights of the person who started it.
      </p>
    </div>
  );
}

function RunnerRow({ runner, canManage }: { runner: Runner; canManage: boolean }) {
  const now = useNow();
  const [help, setHelp] = useState(false);
  const runs = useRelated("executions", "runnerId", runner.id);
  const working = runs.filter((run) => isWorkingExecution(run.state)).length;
  const holding = runs.filter(
    (run) => run.state === "ready" || run.state === "paused" || run.state === "queued",
  ).length;
  const remove = () =>
    confirmAction({
      title: `Remove ${runner.name}?`,
      description: [
        "Its token stops working at once.",
        working > 0 &&
          `${plural(working, "run")} at work there ${working === 1 ? "is" : "are"} stopped, and what ${working === 1 ? "it has" : "they have"} not delivered is lost.`,
        holding > 0 &&
          `${plural(holding, "run")} that ${holding === 1 ? "waits" : "wait"} here can no longer be verified, pushed or resumed, because ${holding === 1 ? "its" : "their"} commits exist only on that machine.`,
        working + holding === 0 && "What its runs recorded stays in HELIX.",
      ]
        .filter(Boolean)
        .join(" "),
      confirmLabel: "Remove runner",
      tone: "danger",
      onConfirm: () =>
        change(
          "runners.delete",
          { params: { id: runner.id } },
          { failure: `remove ${runner.name}`, onSuccess: () => toast({ message: `${runner.name} was removed` }) },
        ),
    });
  return (
    <li className="border-b border-line px-5 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", runner.online ? "bg-good" : "bg-line-strong")}
        />
        <h3 className="min-w-0 truncate text-sm font-medium">{runner.name}</h3>
        <span className={cn("text-xs", runner.online ? "text-good" : "text-muted")}>
          {runner.online ? (
            "Online"
          ) : runner.lastSeenAt ? (
            <time dateTime={runner.lastSeenAt} data-tip={dateTime(runner.lastSeenAt)}>
              Offline, last seen {agoLong(runner.lastSeenAt, now)}
            </time>
          ) : (
            "Has not connected yet"
          )}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {!runner.online && canManage && (
            <Button variant="ghost" aria-expanded={help} onClick={() => setHelp(!help)}>
              How to start it
            </Button>
          )}
          {canManage && (
            <IconButton label={`Remove ${runner.name}`} onClick={remove}>
              <Trash2 className="size-3.5!" />
            </IconButton>
          )}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 pl-5 text-xs text-muted">
        <span>{ENVIRONMENT[runner.environment].label}</span>
        {runner.platform && <span>{runner.platform}</span>}
        {runner.version && <span className="tabular-nums">Version {runner.version}</span>}
        {runner.online && (
          <span className="tabular-nums">
            {runner.activeCount} of {plural(runner.maxConcurrency, "run")} at a time
          </span>
        )}
      </div>
      <Capabilities runner={runner} />
      {help && !runner.online && (
        <div className="mt-3 max-w-2xl pl-5">
          <p className="mb-2 text-sm text-muted">
            On that machine, in a checkout of HELIX. The token was shown when the runner was added. If it is lost,
            remove this runner and add a new one.
          </p>
          <StartCommands token={null} />
        </div>
      )}
    </li>
  );
}

function Capabilities({ runner }: { runner: Runner }) {
  const [why, setWhy] = useState(false);
  const able = runner.capabilities.filter((capability) => capability.available);
  const missing = runner.capabilities.filter((capability) => !capability.available);
  const caveats = foundAgents(runner).filter((capability) => capability.note);
  if (runner.capabilities.length === 0) return null;
  return (
    <div className="mt-2 pl-5 text-xs">
      <ul aria-label="Agents found there" className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        {able.map((capability) => (
          <li key={capability.kind} className="flex items-center gap-1.5">
            <AgentMark kind={capability.kind} />
            {AGENT_KIND_LABEL[capability.kind]}
            {capability.version && <span className="text-subtle tabular-nums">{capability.version}</span>}
          </li>
        ))}
        {missing.length > 0 && (
          <li>
            <button
              type="button"
              aria-expanded={why}
              onClick={() => setWhy(!why)}
              className="flex items-center gap-1 text-subtle hover:text-ink"
            >
              {able.length > 0 ? `${plural(missing.length, "agent")} not available` : "No agent is available"}
              <ChevronRight className={cn("size-3 transition-transform", why && "rotate-90")} />
            </button>
          </li>
        )}
      </ul>
      {caveats.length > 0 && (
        <ul className="mt-1.5 flex max-w-[90ch] flex-col gap-1">
          {caveats.map((capability) => (
            <li key={capability.kind} className="text-pretty text-warn">
              {AGENT_KIND_LABEL[capability.kind]}: {capability.note}
            </li>
          ))}
        </ul>
      )}
      {why && (
        <dl className="mt-2 flex max-w-[90ch] flex-col gap-1.5">
          {missing.map((capability) => (
            <div key={capability.kind} className="flex items-start gap-3">
              <dt className="w-28 shrink-0">{AGENT_KIND_LABEL[capability.kind]}</dt>
              <dd className="min-w-0 text-pretty text-muted">{capability.note ?? "The runner did not say why."}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Programs that were found there. A custom command is always possible, and its note only says what it is. */
const foundAgents = (runner: Runner) =>
  runner.capabilities.filter((capability) => capability.available && capability.kind !== "command");

const ENVIRONMENT: Record<ExecutionEnvironment, { label: string; help: string }> = {
  local: { label: "Local", help: "A computer someone sits at. It works on repositories in its folders." },
  cloud: { label: "Cloud", help: "A server, container or CI machine you control. It is the same program." },
};

/* ── Adding one ── */

export function AddRunnerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [created, setCreated] = useState<{ id: string; name: string; secret: string } | null>(null);
  const close = () => {
    // The token goes with the dialog. It is kept nowhere else.
    setCreated(null);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={created ? `Start ${created.name}` : "Add a runner"}
      className="max-w-2xl"
    >
      {created ? <Start {...created} onDone={close} /> : <NameRunner onCreated={setCreated} />}
    </Dialog>
  );
}

function NameRunner({ onCreated }: { onCreated: (created: { id: string; name: string; secret: string }) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState<ExecutionEnvironment>("local");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!name.trim()) return setError("Give it a name people recognise, such as the name of the machine.");
    setSaving(true);
    try {
      const { runner, secret } = await mutate(
        "runners.create",
        { body: { name: name.trim(), environment } },
        { failure: null },
      );
      onCreated({ id: runner.id, name: runner.name, secret });
    } catch (reason) {
      setError((reason as Error).message);
      setSaving(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-4 px-4 pb-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="Name" htmlFor={id} error={error}>
        <Input
          id={id}
          autoFocus
          value={name}
          maxLength={80}
          placeholder="Workshop Mac mini"
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setName(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium">Where it runs</span>
        <Parts className="w-max">
          <Segmented
            label="Where it runs"
            value={environment}
            options={[
              { id: "local", label: "Local" },
              { id: "cloud", label: "Cloud" },
            ]}
            onChange={setEnvironment}
          />
        </Parts>
        <p className="text-xs text-subtle">{ENVIRONMENT[environment].help}</p>
      </div>
      <div>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "Adding" : "Add runner"} <Kbd keys="enter" className="text-inherit" />
        </Button>
      </div>
    </form>
  );
}

function Start({ id, name, secret, onDone }: { id: string; name: string; secret: string; onDone: () => void }) {
  const runner = useRow("runners", id);
  const online = runner?.online ?? false;
  const agents = runner ? foundAgents(runner) : [];
  const caveats = agents.filter((capability) => capability.note);
  return (
    <div className="flex flex-col gap-4 px-4 pb-4">
      <div>
        <h3 className="mb-1.5 text-xs font-medium">Token</h3>
        <div className="flex h-8 items-center gap-2 rounded-md bg-sunken pointer-coarse:h-11 pr-1 pl-2.5 shadow-[inset_0_0_0_1px_var(--hx-line)]">
          <code className="min-w-0 flex-1 truncate font-mono text-xs select-all">{secret}</code>
          <CopyButton text={secret} label="Copy the token" className="size-6" />
        </div>
        <p className="mt-1.5 text-xs text-warn">
          This is the only time it is shown. HELIX keeps only a fingerprint of it.
        </p>
      </div>
      <div>
        <h3 className="mb-1.5 text-xs font-medium">On that machine, in a checkout of HELIX</h3>
        <StartCommands token={secret} />
      </div>
      <div className="flex items-start justify-between gap-4 border-t border-line pt-3">
        <p role="status" className="flex min-w-0 items-start gap-2 text-sm">
          {online ? (
            <>
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
              <span>
                {name} is online.{" "}
                <span className="text-muted">
                  {agents.length > 0
                    ? `It found ${agents.map((capability) => AGENT_KIND_LABEL[capability.kind]).join(", ")}. An agent can only work once it is signed in on that machine.`
                    : "It found no coding agent. Install one on that machine and sign in to it there, or use a custom command."}
                </span>
                {caveats.map((capability) => (
                  <span key={capability.kind} className="mt-1 block text-pretty text-warn">
                    {AGENT_KIND_LABEL[capability.kind]}: {capability.note}
                  </span>
                ))}
              </span>
            </>
          ) : (
            <>
              <Circle className="hx-live mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
              <span className="text-muted">Waiting for {name} to connect. This changes by itself.</span>
            </>
          )}
        </p>
        <Button variant={online ? "primary" : "secondary"} onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function StartCommands({ token }: { token: string | null }) {
  const [shell, setShell] = useState<Shell>(() => (/Windows/.test(navigator.userAgent) ? "powershell" : "sh"));
  const folders = localFolders(shell, useTable("repositories"));
  const lines = startCommands(shell, window.location.origin, token ?? "hlx_run_...", folders);
  return (
    <div className="flex flex-col gap-2">
      <Parts className="w-max">
        <Segmented
          label="Shell"
          value={shell}
          options={[
            { id: "sh", label: "macOS and Linux" },
            { id: "powershell", label: "PowerShell" },
          ]}
          onChange={setShell}
        />
      </Parts>
      <div className="relative rounded-md bg-sunken shadow-[inset_0_0_0_1px_var(--hx-line)]">
        <pre className="hx-scroll overflow-x-auto py-2.5 pr-10 pl-3 font-mono text-xs leading-relaxed">
          {lines.join("\n")}
        </pre>
        <CopyButton text={lines.join("\n")} label="Copy the commands" className="absolute top-1 right-1 bg-sunken" />
      </div>
      <Notes allowed={folders.length} />
    </div>
  );
}
const Notes = ({ allowed }: { allowed: number }) => (
  <ul className="flex list-disc flex-col gap-0.5 pl-4 text-xs text-subtle">
    <li>
      <Code>doctor</Code> checks git, the agents, the work folder and the connection, and says what is missing.
    </li>
    <li>
      {allowed > 0 ? (
        <>
          <Code>--allow-path</Code> lets agents work on copies of the local repositories HELIX knows. Leave out a folder
          that is not on that machine.
        </>
      ) : (
        <>
          For repositories that are folders on that machine, add <Code>--allow-path</Code> and the folder to the last
          command.
        </>
      )}
    </li>
    <li>
      It needs Node.js 22 or later, git 2.31 or later, and at least one agent. Install the agent on that machine and
      sign in to it there, with the account the runner uses.
    </li>
  </ul>
);
const Code = ({ children }: { children: ReactNode }) => (
  <code className="rounded bg-sunken px-1 font-mono text-2xs text-muted">{children}</code>
);
