import { type Execution, isActiveExecution, isOpenStatus } from "@helix/contracts";
import { CircleCheck } from "lucide-react";
import { updateIssues } from "@/actions/issues.ts";
import { Button } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";

/**
 * The step from a confirmed fix to a resolved issue. It is only offered: what a run achieved and what becomes of its
 * issue are separate on purpose, and a person decides the second.
 */
export function MarkResolved({ issueId, className }: { issueId: string; className?: string }) {
  const issue = useRow("issues", issueId);
  const canWrite = useCan("issues.write");
  if (!issue || !canWrite || !isOpenStatus(issue.status)) return null;
  return (
    <Button {...(className ? { className } : {})} onClick={() => updateIssues([issue.id], { status: "resolved" })}>
      <CircleCheck /> Mark {issue.identifier} as resolved
    </Button>
  );
}

/**
 * The run that was last confirmed to have removed the problem, when nothing has happened since that speaks against it.
 * `runs` are newest first. An issue that was reopened may have been reopened after the confirmation, so it has none.
 */
export function confirmedRun(runs: readonly Execution[], reopenedCount: number): Execution | undefined {
  if (reopenedCount > 0 || runs.some((run) => run.state === "ready" || isActiveExecution(run.state))) return undefined;
  const judged = runs.find((run) => run.evidence.confirmed_resolution !== null);
  return judged?.evidence.confirmed_resolution === "passed" ? judged : undefined;
}
