import type { AgentKind, AgentPermissions, ExecutionLimits } from "@helix/contracts";
import { type ReactNode, useId, useState } from "react";
import { Input, Switch, Textarea } from "@/components/ui/basics.tsx";
import { cn } from "@/lib/utils.ts";
import { parsePaths, permit } from "./dispatch.ts";

export const PERMISSION_LABEL = {
  editFiles: "Change files",
  runCommands: "Run commands",
  network: "Use the network",
  pushBranch: "Push the branch after approval",
  openPullRequest: "Open a pull request after approval",
} as const;
export const PERMISSIONS = ["editFiles", "runCommands", "network", "pushBranch", "openPullRequest"] as const;

const TOLD = "The agent is told, but nothing stops it";
/** What really holds an agent to a permission that is off. The same list as in apps/runner/README.md. */
const HELD: Record<AgentKind, Record<"editFiles" | "runCommands" | "network", string>> = {
  claude_code: {
    editFiles: "Enforced by Claude Code",
    runCommands: "Enforced by Claude Code",
    network: "Web tools are blocked. Commands are cut off only on macOS, and on Linux with bwrap and socat",
  },
  codex: { editFiles: "Enforced by Codex", runCommands: "Enforced by Codex", network: "Enforced by Codex" },
  cursor: { editFiles: "Enforced by Cursor", runCommands: TOLD, network: TOLD },
  command: { editFiles: "Checked afterwards: the run fails if files changed", runCommands: TOLD, network: TOLD },
};
const COST_NOTE: Record<AgentKind, string | null> = {
  claude_code: null,
  codex: "Codex does not report its cost, so this limit has no effect",
  cursor: "Cursor does not report its cost, so this limit has no effect",
  command: "Works only if the command reports its cost",
};

/** Permissions and limits, with what each one really does for this kind of agent. */
export function RulesFields({
  kind,
  permissions,
  limits,
  onPermissions,
  onLimits,
  errors = {},
  disabled = false,
}: {
  kind: AgentKind;
  permissions: AgentPermissions;
  limits: ExecutionLimits;
  onPermissions: (next: AgentPermissions) => void;
  onLimits: (next: ExecutionLimits) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
}) {
  const id = useId();
  const [paths, setPaths] = useState(permissions.allowedPaths.join("\n"));
  return (
    <div className="grid gap-x-8 gap-y-5 @xl/rules:grid-cols-2">
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-1.5 text-xs font-medium">What it may do</legend>
        <ul className="flex flex-col">
          {PERMISSIONS.map((key) => {
            const note = !permissions[key] && key in HELD.command ? HELD[kind][key as "network"] : null;
            return (
              <li key={key} className="flex items-start gap-3 py-1.5 text-sm pointer-coarse:py-[11px]">
                <span className="min-w-0 flex-1">
                  <span className="block leading-[18px]">{PERMISSION_LABEL[key]}</span>
                  {note && <span className="mt-0.5 block text-xs text-pretty text-subtle">{note}</span>}
                </span>
                <Switch
                  label={PERMISSION_LABEL[key]}
                  checked={permissions[key]}
                  disabled={disabled}
                  onChange={(allowed) => onPermissions(permit(permissions, key, allowed))}
                />
              </li>
            );
          })}
        </ul>
        {!(permissions.runCommands && permissions.network) && (
          <p className="mt-1.5 text-xs text-pretty text-subtle">
            {permissions.runCommands
              ? "Afterwards the runner runs the repository's checks on the changed code, with the network."
              : "HELIX does not run the repository's checks by itself either, because they run the changed code."}
          </p>
        )}
      </fieldset>
      <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3">
        <legend className="mb-1.5 text-xs font-medium">How far it may go</legend>
        <NumberLine
          id={`${id}-minutes`}
          label="Time"
          unit="minutes"
          min={1}
          max={480}
          value={limits.maxMinutes}
          error={errors["limits.maxMinutes"]}
          onChange={(value) => value !== null && onLimits({ ...limits, maxMinutes: value })}
        />
        <NumberLine
          id={`${id}-cost`}
          label="Cost"
          unit="US dollars"
          min={0}
          max={1000}
          step={0.5}
          empty="No limit"
          value={limits.maxCostUsd}
          note={limits.maxCostUsd !== null ? COST_NOTE[kind] : null}
          error={errors["limits.maxCostUsd"]}
          onChange={(value) => onLimits({ ...limits, maxCostUsd: value })}
        />
        <NumberLine
          id={`${id}-turns`}
          label="Turns"
          unit="turns"
          min={1}
          max={1000}
          empty="No limit"
          value={limits.maxTurns}
          error={errors["limits.maxTurns"]}
          onChange={(value) => onLimits({ ...limits, maxTurns: value })}
        />
        <div>
          <label htmlFor={`${id}-paths`} className="text-sm">
            Only in these files or folders
          </label>
          <Textarea
            id={`${id}-paths`}
            className="mt-1 min-h-8 font-mono text-xs"
            placeholder={"src/checkout/**\ntests/**"}
            value={paths}
            onChange={(event) => {
              setPaths(event.target.value);
              onPermissions({ ...permissions, allowedPaths: parsePaths(event.target.value) });
            }}
          />
          <p className="mt-1 text-xs text-subtle">
            One per line. Leave it empty for any file that is not protected. Changes elsewhere are flagged for review.
          </p>
        </div>
      </fieldset>
    </div>
  );
}

function NumberLine({
  id,
  label,
  unit,
  value,
  onChange,
  empty,
  note,
  error,
  min,
  max,
  step = 1,
}: {
  id: string;
  label: string;
  unit: string;
  value: number | null;
  onChange: (value: number | null) => void;
  empty?: string;
  note?: ReactNode;
  error?: string | undefined;
  min: number;
  max: number;
  step?: number;
}) {
  // Kept as typed, so a field can be empty or half written for a moment.
  const [text, setText] = useState(value === null ? "" : String(value));
  const parsed = text.trim() === "" ? null : Number(text);
  const wrong =
    parsed === null
      ? !empty
      : !Number.isFinite(parsed) || parsed < min || parsed > max || (step === 1 && parsed % 1 !== 0);
  return (
    <div>
      <div className="flex items-center gap-2 text-sm">
        <label htmlFor={id} className="w-12 shrink-0">
          {label}
        </label>
        <Input
          id={id}
          inputMode="decimal"
          className="h-7 w-20 tabular-nums"
          placeholder={empty}
          value={text}
          aria-invalid={wrong || Boolean(error)}
          onChange={(event) => {
            setText(event.target.value);
            const next = event.target.value.trim() === "" ? null : Number(event.target.value);
            if (next === null ? empty : Number.isFinite(next) && next >= min && next <= max) onChange(next);
          }}
        />
        <span className="text-xs text-subtle">{unit}</span>
      </div>
      {(wrong || error || note) && (
        <p className={cn("mt-1 pl-14 text-xs text-pretty", wrong || error ? "text-bad" : "text-subtle")}>
          {error ??
            (wrong ? `Between ${min} and ${max}. ${value === null ? "" : `${value} applies until then.`}` : note)}
        </p>
      )}
    </div>
  );
}
