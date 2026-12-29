import type { Execution } from "@helix/contracts";
import type { ReactNode } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Time } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { ExecutionState, PullRequestIcon } from "@/components/ui/icons.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { useDerived, useRow } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { compactNumber, money } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { Sha } from "./evidence-panel.tsx";
import { useRunTime } from "./use-run-time.ts";

/** Who, where, how long and at what price, and the other attempts at the same issue. */
export function RunFacts({ run }: { run: Execution }) {
  const agent = useRow("agents", run.agentId);
  const runner = useRow("runners", run.runnerId);
  const repository = useRow("repositories", run.repositoryId);
  const pr = useRow("pullRequests", run.pullRequestId);
  const { usage } = run;
  const took = useRunTime(run);
  const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return (
    <>
      <dl className="flex flex-col gap-2 pointer-coarse:gap-0 pointer-coarse:[&_a]:min-h-10">
        <Fact label="Agent">
          {agent ? (
            <Link
              href={`/agents/${agent.id}`}
              data-obj={`agent:${agent.id}`}
              className="flex min-w-0 items-center gap-1.5 hover:underline"
            >
              <AgentMark kind={agent.kind} />
              <span className="truncate">{agent.name}</span>
            </Link>
          ) : (
            "Removed"
          )}
        </Fact>
        <Fact label="Runner">
          {runner ? <ObjectLink target={{ type: "runner", id: runner.id }} /> : run.runnerId ? "Removed" : "None yet"}
        </Fact>
        <Fact label="Sent by">
          <ActorName actor={run.createdBy} className="truncate font-normal" />{" "}
          <Time iso={run.createdAt} className="ml-1 text-subtle" />
        </Fact>
        <Fact label="Time">{took === null ? "Not started" : took}</Fact>
        <Fact label="Cost">{usage.costUsd === null ? "Not reported" : money(usage.costUsd)}</Fact>
        {tokens > 0 && (
          <Fact label="Tokens">
            <span
              data-tip={`${compactNumber(usage.inputTokens ?? 0)} read, ${compactNumber(usage.outputTokens ?? 0)} written, as the agent reports`}
            >
              {compactNumber(tokens)}
            </span>
          </Fact>
        )}
        <Fact label="Repository">
          {repository ? <ObjectLink target={{ type: "repository", id: repository.id }} mark={false} /> : "Removed"}
        </Fact>
        {run.headBranch && (
          <Fact label="Branch">
            <span className="flex min-w-0 items-center gap-0.5">
              <code className="truncate font-mono text-xs" title={run.headBranch}>
                {run.headBranch}
              </code>
              <CopyButton text={run.headBranch} label="Copy the branch name" className="size-5" />
            </span>
          </Fact>
        )}
        <Fact label="Based on">
          <code className="font-mono text-xs">{run.baseBranch}</code>
        </Fact>
        {run.headSha && run.filesChanged > 0 && (
          <Fact label="Commit">
            <Sha run={run} sha={run.headSha} />
          </Fact>
        )}
        {pr && (
          <Fact label="Pull request">
            <ObjectLink target={{ type: "pull_request", id: pr.id }} mark={false}>
              <span className="flex items-center gap-1.5">
                <PullRequestIcon state={pr.state} /> #{pr.number}
              </span>
            </ObjectLink>
          </Fact>
        )}
      </dl>
      <Attempts run={run} />
    </>
  );
}
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-5 items-center gap-3 text-sm pointer-coarse:min-h-8">
    <dt className="w-[84px] shrink-0 text-xs text-subtle">{label}</dt>
    <dd className="flex min-w-0 flex-1 items-center tabular-nums">{children}</dd>
  </div>
);

function Attempts({ run }: { run: Execution }) {
  const runs = useDerived(
    ["executions"],
    () => [...store.by("executions", "issueId", run.issueId)].sort((a, b) => b.number - a.number),
    [run.issueId],
  );
  if (runs.length < 2) return null;
  return (
    <section className="mt-5 border-t border-line pt-4">
      <h2 className="mb-1.5 text-xs font-medium text-subtle">Attempts at this issue</h2>
      <ul className="-mx-2">
        {runs.map((each) => (
          <li key={each.id}>
            <Link
              href={`/executions/${each.id}`}
              data-obj={refKey({ type: "execution", id: each.id })}
              aria-current={each.id === run.id ? "page" : undefined}
              className={cn(
                "flex min-h-7 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-hover pointer-coarse:min-h-10",
                each.id === run.id && "bg-active",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block tabular-nums">Run {each.number}</span>
                {each.id === run.previousExecutionId && (
                  <span className="block text-xs text-subtle">Came before this one</span>
                )}
                {each.previousExecutionId === run.id && (
                  <span className="block text-xs text-subtle">Follows this one</span>
                )}
              </span>
              <ExecutionState run={each} className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
