import { type Commit, type Execution, hasUnfinishedWork, isActiveExecution, type ObjectRef } from "@helix/contracts";
import { ChevronRight, GitCommitHorizontal } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { ChangedFiles } from "@/components/diff.tsx";
import { EmptyState, LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { hrefFor, refKey } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { useQueryParam } from "@/nav/router.ts";

const intoView = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/** What the run proposes, or left unfinished, exactly as committed. */
export function ChangesPanel({ run, commits }: { run: Execution; commits: readonly Commit[] }) {
  const files = useApi("executions.files", { params: { id: run.id } }, { enabled: run.filesChanged > 0 });
  const wanted = useQueryParam("commit");
  const finished = run.state === "ready" || run.state === "completed";
  if (run.filesChanged === 0)
    return (
      <EmptyState
        title={
          isActiveExecution(run.state)
            ? "No changes yet"
            : finished || run.failureReason === "no_changes"
              ? "This run changed nothing"
              : "No changes to show"
        }
      >
        {isActiveExecution(run.state)
          ? "The changed files appear here when the agent has finished and its work is committed."
          : finished
            ? "The agent only looked into the issue. What it found is in its report."
            : run.failureReason === "no_changes"
              ? "The agent finished without changing any code."
              : "No change of this run reached HELIX. What the agent did until it ended is in the work log."}
      </EmptyState>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hasUnfinishedWork(run) && (
        <p className="shrink-0 border-b border-line px-5 py-2.5 text-sm text-pretty">
          <span className="font-medium text-warn">Unfinished work.</span>{" "}
          <span className="text-muted">
            The run ended before the agent was done. This is no proposal, and no check ran on it.
          </span>
        </p>
      )}
      {commits.length > 0 && <Commits key={wanted} run={run} commits={commits} wanted={wanted} />}
      {files.error ? (
        <LoadError what="the changed files" error={files.error} retry={() => void files.refetch()} />
      ) : files.data ? (
        <ChangedFiles files={files.data} subject={{ type: "execution", id: run.id }} />
      ) : (
        <Skeleton lines={10} className="p-5" />
      )}
    </div>
  );
}

/** A link to one commit opens the list and marks it. */
function Commits({ run, commits, wanted }: { run: Execution; commits: readonly Commit[]; wanted: string | null }) {
  const [open, setOpen] = useState(wanted !== null);
  const newest = commits.at(-1);
  return (
    <section aria-label="Commits" className="shrink-0 border-b border-line text-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-full items-center gap-2 px-5 text-left hover:bg-hover"
      >
        <ChevronRight className={cn("size-3 shrink-0 text-faint transition-transform", open && "rotate-90")} />
        <span className="shrink-0">{plural(commits.length, "commit")}</span>
        {!open && newest && <span className="min-w-0 truncate text-subtle">{newest.message.split("\n")[0]}</span>}
      </button>
      {open && (
        <ol className="pb-2">
          {commits.map((commit) => {
            const [subject, ...rest] = commit.message.split("\n");
            const body = rest.join("\n").trim();
            const target: ObjectRef = { type: "commit", id: `${run.id}/${commit.sha}` };
            const isWanted = wanted !== null && commit.sha.startsWith(wanted);
            return (
              <li
                key={commit.sha}
                ref={isWanted ? intoView : undefined}
                data-obj={refKey(target)}
                aria-current={isWanted || undefined}
                className="flex items-start gap-2.5 px-5 py-1.5 aria-[current]:bg-selected"
              >
                <GitCommitHorizontal className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="[overflow-wrap:anywhere]">{subject}</p>
                  {body && (
                    <p className="mt-0.5 max-w-[80ch] whitespace-pre-wrap text-xs text-muted [overflow-wrap:anywhere]">
                      {body}
                    </p>
                  )}
                </div>
                <span className="hidden shrink-0 text-xs leading-5 text-subtle @xl/run:inline">{commit.author}</span>
                <Time iso={commit.committedAt} className="shrink-0 text-xs leading-5 text-subtle" />
                <span className="flex shrink-0 items-center gap-0.5">
                  <Link href={hrefFor(target)} className="font-mono text-xs hover:underline">
                    {commit.sha.slice(0, 7)}
                  </Link>
                  <CopyButton text={commit.sha} label="Copy the whole commit id" className="size-5" />
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
