import type { Commit, ObjectRef, PullRequest } from "@helix/contracts";
import { ChevronRight, GitCommitHorizontal } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Time } from "@/components/ui/basics.tsx";
import { hrefFor, refKey } from "@/data/objects.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";

const intoView = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/** Oldest first, as they were made. */
export function Commits({
  pr,
  commits,
  wanted = null,
}: {
  pr: PullRequest;
  commits: readonly Commit[];
  wanted?: string | null;
}) {
  return (
    <ol className="text-sm">
      {commits.map((commit) => {
        const [subject = "", ...rest] = commit.message.split("\n");
        const body = rest.join("\n").trim();
        const target: ObjectRef = { type: "commit", id: `${pr.id}/${commit.sha}` };
        const isWanted = wanted !== null && commit.sha.startsWith(wanted);
        return (
          <li
            key={commit.sha}
            ref={isWanted ? intoView : undefined}
            data-obj={refKey(target)}
            aria-current={isWanted || undefined}
            className="group/commit flex items-start gap-2.5 px-3 py-2 aria-[current]:bg-selected"
          >
            <GitCommitHorizontal className="mt-px size-4 shrink-0 text-subtle" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="[overflow-wrap:anywhere]">{subject}</p>
              {body && (
                <p className="mt-0.5 max-w-[80ch] whitespace-pre-wrap text-xs text-muted [overflow-wrap:anywhere]">
                  {body}
                </p>
              )}
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-subtle">
                {commit.author}
                <Time iso={commit.committedAt} />
              </p>
            </div>
            <span className="flex h-[18px] shrink-0 items-center gap-0.5 font-mono text-xs text-muted">
              <Link href={hrefFor(target)} className="hover:underline">
                {commit.sha.slice(0, 7)}
              </Link>
              <CopyButton text={commit.sha} label="Copy the full commit id" className="size-6" />
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The same list above the differences, closed unless a link asked for one of the commits. */
export function CommitBar({
  pr,
  commits,
  wanted,
}: {
  pr: PullRequest;
  commits: readonly Commit[];
  wanted: string | null;
}) {
  const [open, setOpen] = useState(wanted !== null);
  if (commits.length === 0) return null;
  return (
    <section aria-label="Commits" className="shrink-0 border-b border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-full items-center gap-2 px-3 text-left text-xs -outline-offset-2 hover:bg-hover"
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3 shrink-0 text-faint transition-transform", open && "rotate-90")}
        />
        <span className="shrink-0">{plural(commits.length, "commit")}</span>
        <span className="min-w-0 truncate text-subtle">
          {open
            ? commits.length > 1 && "The differences below show all of them together"
            : commits.at(-1)?.message.split("\n")[0]}
        </span>
      </button>
      {open && (
        <div className="hx-scroll max-h-56 overflow-y-auto border-t border-line">
          <Commits pr={pr} commits={commits} wanted={wanted} />
        </div>
      )}
    </section>
  );
}
