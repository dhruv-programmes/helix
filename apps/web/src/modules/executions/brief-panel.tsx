import type { AgentPermissions, Execution, ExecutionDetail } from "@helix/contracts";
import { Check, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Button, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { useApi } from "@/data/queries.ts";
import { compactNumber, money, plural } from "@/lib/format.ts";
import { Part } from "@/modules/issues/issue.tsx";
import { timeLimit } from "./dispatch.ts";
import { PERMISSION_LABEL, PERMISSIONS } from "./rules.tsx";
import { useRunTime } from "./use-run-time.ts";

/** What the agent was asked to do, what it was allowed to do, and how far it could go. */
export function BriefPanel({ run, detail }: { run: Execution; detail: ExecutionDetail | undefined }) {
  if (!detail) return <Skeleton lines={8} className="p-5" />;
  return (
    <div className="flex w-full max-w-[880px] flex-col gap-7 px-5 pt-5 pb-10">
      <Part title="What it was asked">
        <p className="max-w-[80ch] text-sm text-muted">
          To {detail.permissions.editFiles ? "resolve" : "look into"}{" "}
          <ObjectLink target={{ type: "issue", id: run.issueId }} className="text-ink" />, with the evidence that was
          captured for it.
        </p>
        {detail.instructions.trim() ? (
          <div className="mt-3 max-w-[80ch] rounded-md bg-sunken px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--hx-line)]">
            <Markdown source={detail.instructions} />
          </div>
        ) : (
          <p className="mt-1 text-sm text-subtle">Nobody added instructions of their own.</p>
        )}
      </Part>
      <div className="grid gap-7 @2xl/run:grid-cols-2">
        <Part title="What it may do">
          <PermissionList permissions={detail.permissions} />
        </Part>
        <Part title="How far it may go">
          <Limits run={run} detail={detail} />
        </Part>
      </div>
      <FullBrief run={run} />
    </div>
  );
}

export function PermissionList({ permissions }: { permissions: AgentPermissions }) {
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {PERMISSIONS.map((key) => (
        <li key={key} className="flex items-center gap-2">
          {permissions[key] ? (
            <Check className="size-3.5 shrink-0 text-ink" aria-label="Allowed" />
          ) : (
            <X className="size-3.5 shrink-0 text-faint" aria-label="Not allowed" />
          )}
          <span className={permissions[key] ? "" : "text-subtle"}>{PERMISSION_LABEL[key]}</span>
        </li>
      ))}
      <li className="mt-1 text-xs text-muted">
        {permissions.allowedPaths.length === 0 ? (
          "In any file that is not protected"
        ) : (
          <>
            Only in{" "}
            {permissions.allowedPaths.map((path, i) => (
              <span key={path}>
                {i > 0 && ", "}
                <code className="font-mono text-2xs [overflow-wrap:anywhere]">{path}</code>
              </span>
            ))}
          </>
        )}
      </li>
    </ul>
  );
}

function Limits({ run, detail }: { run: Execution; detail: ExecutionDetail }) {
  const { limits } = detail;
  const { usage } = run;
  const took = useRunTime(run);
  const rows: { label: string; limit: string; used: ReactNode }[] = [
    {
      label: "Time",
      limit: timeLimit(limits.maxMinutes),
      used: took ?? "Not started",
    },
    {
      label: "Cost",
      limit: limits.maxCostUsd === null ? "No limit" : money(limits.maxCostUsd),
      used: usage.costUsd === null ? "Not reported" : money(usage.costUsd),
    },
    {
      label: "Turns",
      limit: limits.maxTurns === null ? "No limit" : compactNumber(limits.maxTurns),
      used: usage.turns === null ? "Not reported" : compactNumber(usage.turns),
    },
  ];
  return (
    <>
      <table className="w-full max-w-sm text-sm">
        <thead className="text-left text-xs text-subtle">
          <tr>
            <th className="pb-1.5 font-normal">
              <span className="sr-only">What</span>
            </th>
            <th className="pb-1.5 font-normal">Used</th>
            <th className="pb-1.5 font-normal">Limit</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-line">
              <th scope="row" className="py-1.5 text-left font-normal text-muted">
                {row.label}
              </th>
              <td className="py-1.5">{row.used}</td>
              <td className="py-1.5 text-muted">{row.limit}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-subtle">
        HELIX stops the run when a limit is reached, or when the agent does the same thing{" "}
        {plural(limits.maxRepeats, "time")} in a row.
      </p>
    </>
  );
}

/** Kept with the run, so it is what the agent read even when the issue has changed since. */
function FullBrief({ run }: { run: Execution }) {
  const [open, setOpen] = useState(false);
  const brief = useApi("executions.brief", { params: { id: run.id } }, { enabled: open, staleTime: Infinity });
  return (
    <Part title="The whole brief" action={brief.data && <CopyButton text={brief.data.prompt} label="Copy the brief" />}>
      {!open ? (
        <Button onClick={() => setOpen(true)}>Show the brief</Button>
      ) : brief.error ? (
        <LoadError what="the brief" error={brief.error} retry={() => void brief.refetch()} />
      ) : brief.data ? (
        <pre className="hx-scroll max-h-[70vh] overflow-auto rounded-md bg-sunken px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--hx-line)] [overflow-wrap:anywhere]">
          {brief.data.prompt || "This run was recorded without its brief."}
        </pre>
      ) : (
        <Skeleton lines={6} />
      )}
    </Part>
  );
}
