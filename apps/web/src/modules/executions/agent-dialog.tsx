import {
  AGENT_KIND_LABEL,
  AGENT_KINDS,
  type AgentKind,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
} from "@helix/contracts";
import { useId, useState } from "react";
import { Button, Field, Input, Kbd } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useTable } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { ApiError } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { navigate } from "@/nav/router.ts";
import { describeRules, splitCommand } from "./dispatch.ts";

export const KIND_HELP: Record<AgentKind, string> = {
  claude_code: "Anthropic's agent. Editing and commands are enforced. It reports what it cost.",
  codex: "OpenAI's agent. Editing, commands and network are enforced. It does not report what it cost.",
  cursor: "Cursor's agent. Editing is enforced, commands and network are not. It does not report what it cost.",
  command: "Any program that reads a task and changes files. HELIX checks its work, but holds it to little.",
};
export const MODEL_PLACEHOLDER = "The agent's own default";

export function AddAgentDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()} title="Add an agent">
      <Form onClose={onClose} />
    </Dialog>
  );
}

function Form({ onClose }: { onClose: () => void }) {
  const id = useId();
  const agents = useTable("agents");
  const [kind, setKind] = useState<AgentKind>(
    () => AGENT_KINDS.find((each) => !agents.some((agent) => agent.kind === each)) ?? "claude_code",
  );
  const [typed, setName] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [command, setCommand] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const name = typed ?? AGENT_KIND_LABEL[kind];
  const parts = splitCommand(command);

  const save = async () => {
    if (saving) return;
    const wrong: Record<string, string> = {
      ...(name.trim() ? {} : { name: "Give it a name" }),
      ...(kind === "command" && parts.length === 0 ? { command: "Enter the command this agent runs" } : {}),
    };
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    setSaving(true);
    try {
      const agent = await mutate(
        "agents.create",
        {
          body: {
            name: name.trim(),
            kind,
            model: kind === "command" ? null : model.trim() || null,
            command: kind === "command" ? parts : [],
            instructions: "",
            permissions: DEFAULT_AGENT_PERMISSIONS,
            limits: DEFAULT_EXECUTION_LIMITS,
            enabled: true,
          },
        },
        { failure: null },
      );
      onClose();
      navigate(`/agents/${agent.id}`);
    } catch (reason) {
      const fields = reason instanceof ApiError ? (reason.fields ?? {}) : {};
      setErrors(Object.keys(fields).length > 0 ? fields : { form: (reason as Error).message });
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
      <fieldset>
        <legend className="sr-only">Kind of agent</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {AGENT_KINDS.map((each) => (
            <label
              key={each}
              className={cn(
                "flex h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 text-sm shadow-control transition-colors hover:bg-hover has-focus-visible:shadow-[0_0_0_1.5px_var(--hx-agent)]",
                each === kind && "bg-active font-medium",
              )}
            >
              <input
                type="radio"
                name={`${id}-kind`}
                className="sr-only"
                checked={each === kind}
                onChange={() => setKind(each)}
              />
              <AgentMark kind={each} />
              {AGENT_KIND_LABEL[each]}
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-pretty text-subtle">{KIND_HELP[kind]}</p>
        <p className="mt-1 text-xs text-pretty text-subtle">
          {kind === "command"
            ? "Install the program on the runner's machine. If it needs an account, sign in to it there."
            : `Install ${AGENT_KIND_LABEL[kind]} on the runner's machine and sign in to it there. HELIX does not do that for you.`}
        </p>
      </fieldset>
      <Field label="Name" htmlFor={`${id}-name`} error={errors.name}>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={80}
          aria-invalid={Boolean(errors.name)}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      {kind === "command" ? (
        <Field label="Command" htmlFor={`${id}-command`} error={errors.command} help={<CommandHelp />}>
          <Input
            id={`${id}-command`}
            className="font-mono text-xs"
            value={command}
            spellCheck={false}
            placeholder="my-agent --task {prompt_file}"
            aria-invalid={Boolean(errors.command)}
            onChange={(event) => setCommand(event.target.value)}
          />
        </Field>
      ) : (
        <Field label="Model" htmlFor={`${id}-model`} optional error={errors.model}>
          <Input
            id={`${id}-model`}
            value={model}
            maxLength={120}
            placeholder={MODEL_PLACEHOLDER}
            onChange={(event) => setModel(event.target.value)}
          />
        </Field>
      )}
      <p className="text-xs text-pretty text-subtle">
        It starts with these rules: {describeRules(DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS)} You can change
        them next.
      </p>
      {errors.form && (
        <p role="alert" className="text-sm text-bad">
          {errors.form}
        </p>
      )}
      <div>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "Adding" : "Add agent"} <Kbd keys="enter" className="text-inherit" />
        </Button>
      </div>
    </form>
  );
}

export const CommandHelp = () => (
  <>
    Started directly, without a shell. <code className="font-mono text-2xs">{"{prompt_file}"}</code> becomes the file
    with the task and <code className="font-mono text-2xs">{"{workdir}"}</code> the working copy. Without the first, the
    task arrives on standard input.
  </>
);
