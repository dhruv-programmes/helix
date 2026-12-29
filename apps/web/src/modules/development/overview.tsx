import {
  type ChangedFile,
  type CheckResult,
  type Commit,
  EVIDENCE_LABEL,
  type EvidenceLevel,
  type EvidenceStatus,
  type Execution,
  type PullRequest,
  type Verification,
} from "@helix/contracts";
import { Circle, CircleCheck, CircleDashed, CircleX, Clock, ExternalLink } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Timeline } from "@/components/activity.tsx";
import { CopyButton } from "@/components/code.tsx";
import { Counts } from "@/components/diff/file-marks.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { CommandKeys, LoadError, Skeleton, Time } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { ExecutionState } from "@/components/ui/icons.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { evidenceWord, Strand } from "@/components/ui/strand.tsx";
import { useRow } from "@/data/hooks.ts";
import { hrefFor } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { duration, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { provenLine } from "@/preview/cards.tsx";
import { proofOf } from "../executions/proof.ts";
import { Commits } from "./commits.tsx";

export interface PullDetail {
  body: string;
  files: readonly ChangedFile[];
  commits: readonly Commit[];
}

export function Overview({
  pr,
  run,
  detail,
  error,
  retry,
  onOpenChanges,
}: {
  pr: PullRequest;
  run: Execution | undefined;
  detail: PullDetail | undefined;
  error: Error | null;
  retry: () => void;
  onOpenChanges: () => void;
}) {
  return (
    <div className="grid w-full grid-cols-1 content-start @3xl/pull:min-h-full @3xl/pull:grid-cols-[minmax(0,1fr)_300px]">
      <aside
        aria-label="Properties"
        className="px-5 pt-4 @3xl/pull:col-start-2 @3xl/pull:row-start-1 @3xl/pull:border-l @3xl/pull:border-line @3xl/pull:px-4 @3xl/pull:pt-5 @3xl/pull:pb-10"
      >
        <PullFacts pr={pr} run={run} />
      </aside>
      <div className="flex min-w-0 max-w-[860px] flex-col gap-7 px-5 pt-5 pb-10 @3xl/pull:col-start-1 @3xl/pull:row-start-1">
        {error && <LoadError what="the description and the commits" error={error} retry={retry} />}
        <section aria-label="Description">
          {detail ? (
            detail.body.trim() ? (
              <Markdown source={detail.body} />
            ) : (
              <p className="text-sm text-subtle">No description.</p>
            )
          ) : (
            !error && <Skeleton lines={6} />
          )}
        </section>
        <Discussions pr={pr} run={run} onOpenChanges={onOpenChanges} />
        <HelixChecks run={run} />
        {pr.provider === "github" && <GitHubChecks pr={pr} />}
        {detail && detail.commits.length > 0 && (
          <Section title="Commits" note={String(detail.commits.length)}>
            <div className="overflow-hidden rounded-[10px] bg-raised shadow-control [&_li]:border-b [&_li]:border-line [&_li:last-child]:border-0">
              <Commits pr={pr} commits={detail.commits} />
            </div>
          </Section>
        )}
        <Timeline subject={{ type: "pull_request", id: pr.id }} />
      </div>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <header className="mb-2 flex min-h-6 flex-wrap items-center gap-x-2">
        <h2 id={id} className="text-sm font-semibold">
          {title}
        </h2>
        {note && <span className="text-xs text-subtle">{note}</span>}
      </header>
      {children}
    </section>
  );
}

/** Comments on lines live beside the code. Here it only says that there are some, on the change or on its run. */
function Discussions({
  pr,
  run,
  onOpenChanges,
}: {
  pr: PullRequest;
  run: Execution | undefined;
  onOpenChanges: () => void;
}) {
  const here = useApi("comments.list", { query: { subjectType: "pull_request", subjectId: pr.id } });
  const there = useApi(
    "comments.list",
    { query: { subjectType: "execution", subjectId: run?.id ?? "" } },
    { enabled: run !== undefined },
  );
  const open = (list: typeof here.data) =>
    (list ?? []).filter((comment) => comment.anchor && comment.resolvedAt === null).length;
  const [own, ofRun] = [open(here.data), open(there.data)];
  if (own + ofRun === 0) return null;
  return (
    <Section title="Open comments on lines">
      <ul className="flex flex-col gap-1 text-sm">
        {own > 0 && (
          <li>
            <button
              type="button"
              onClick={onOpenChanges}
              className="underline decoration-line-strong underline-offset-3"
            >
              {plural(own, "comment")} on this pull request
            </button>
          </li>
        )}
        {run && ofRun > 0 && (
          <li>
            <Link
              href={`${hrefFor({ type: "execution", id: run.id })}?tab=changes`}
              className="underline decoration-line-strong underline-offset-3"
            >
              {plural(ofRun, "comment")} on run {run.number}, where this change was reviewed
            </Link>
          </li>
        )}
      </ul>
    </Section>
  );
}

/* ── What is shown to work ── */

const TONE: Record<EvidenceStatus, string> = {
  passed: "text-good",
  failed: "text-bad",
  pending: "text-warn",
  running: "text-warn",
  stale: "text-warn",
  skipped: "text-subtle",
};
const StatusMark = ({ status }: { status: EvidenceStatus | null }) => {
  const Icon =
    status === "passed"
      ? CircleCheck
      : status === "failed"
        ? CircleX
        : status === "stale"
          ? CircleDashed
          : status === "running" || status === "pending"
            ? Clock
            : Circle;
  return <Icon aria-hidden className={cn("size-4 shrink-0", status ? TONE[status] : "text-line-strong")} />;
};

const LEVELS = ["automated_tests", "independent"] as const satisfies EvidenceLevel[];

function HelixChecks({ run }: { run: Execution | undefined }) {
  const detail = useApi("executions.get", { params: { id: run?.id ?? "" } }, { enabled: run !== undefined });
  return (
    <Section title="HELIX's checks" note="Commands HELIX ran itself, with the exit codes it recorded">
      {!run ? (
        <p className="max-w-[70ch] text-sm text-muted">
          None. This pull request was not made by a HELIX run, so HELIX has not tested it.
        </p>
      ) : detail.error ? (
        <LoadError what="the checks" error={detail.error} retry={() => void detail.refetch()} />
      ) : (
        <div className="overflow-hidden rounded-[10px] bg-raised shadow-control">
          {LEVELS.map((level) => (
            <Level
              key={level}
              level={level}
              status={run.evidence[level] ?? null}
              record={latestOf(run, detail.data?.verifications ?? [], level)}
              headSha={run.headSha}
              isLoading={detail.isPending}
            />
          ))}
          <Link
            href={`${hrefFor({ type: "execution", id: run.id })}?tab=evidence`}
            className="flex h-9 items-center gap-2.5 px-3 text-xs text-muted hover:bg-hover hover:text-ink"
          >
            <Strand evidence={run.evidence} />
            <span className="min-w-0 flex-1 truncate">{provenLine(run)}</span>
            <span className="shrink-0">All evidence and output</span>
          </Link>
        </div>
      )}
    </Section>
  );
}
/** The record its status comes from, also when HELIX and GitHub disagree. */
const latestOf = (run: Execution, list: readonly Verification[], level: EvidenceLevel) =>
  proofOf(run, list).find((proof) => proof.level === level)?.latest ?? undefined;

function Level({
  level,
  status,
  record,
  headSha,
  isLoading,
}: {
  level: EvidenceLevel;
  status: EvidenceStatus | null;
  record: Verification | undefined;
  headSha: string | null;
  isLoading: boolean;
}) {
  return (
    <div className="border-b border-line px-3 py-2">
      <p className="flex items-center gap-2 text-sm">
        <StatusMark status={status} />
        <span className="min-w-0 flex-1 truncate">{EVIDENCE_LABEL[level]}</span>
        <span className={cn("text-xs", status ? TONE[status] : "text-subtle")}>{evidenceWord(level, status)}</span>
      </p>
      {record ? (
        <>
          {record.headSha !== null && record.headSha !== headSha && (
            <p className="mt-1 pl-6 text-xs text-warn">
              For commit <span className="font-mono">{record.headSha.slice(0, 7)}</span>, not the one proposed now.
            </p>
          )}
          {record.checks.length > 0 && (
            <ul className="mt-1 pl-6">
              {record.checks.map((check, i) => (
                <CheckLine key={`${check.kind}-${i}`} check={check} />
              ))}
            </ul>
          )}
        </>
      ) : (
        isLoading && status !== null && <Skeleton lines={2} className="mt-2 pl-6" />
      )}
    </div>
  );
}
const CheckLine = ({ check }: { check: CheckResult }) => (
  <li className="flex min-h-6 items-center gap-2 text-xs">
    <span className="shrink-0">{check.name}</span>
    {check.command && (
      <code className="min-w-0 flex-1 truncate font-mono text-2xs text-subtle" data-tip={check.command}>
        {check.command}
      </code>
    )}
    <span className="ml-auto flex shrink-0 items-center gap-2.5 tabular-nums">
      {check.status === "failed" && check.baseline === "failed" && (
        <span className="text-warn">Failed before the change too</span>
      )}
      <span className={TONE[check.status]}>
        {check.exitCode === null ? evidenceWord("automated_tests", check.status) : `Exit ${check.exitCode}`}
      </span>
      {check.durationMs !== null && (
        <span className="hidden w-10 text-right text-subtle @md/pull:inline">{duration(check.durationMs)}</span>
      )}
    </span>
  </li>
);

function GitHubChecks({ pr }: { pr: PullRequest }) {
  return (
    <Section title="Checks on GitHub" note="As GitHub reports them. HELIX did not run these">
      <div className="flex items-center gap-2 rounded-[10px] bg-raised px-3 py-2 text-sm shadow-control">
        <StatusMark status={pr.checks} />
        <span className="min-w-0 flex-1">
          {pr.checks
            ? {
                passed: "All checks passed",
                failed: "At least one check failed",
                pending: "Checks are waiting to start",
                running: "Checks are running",
                skipped: "Checks were skipped",
                stale: "The checks are about an older commit",
              }[pr.checks]
            : "GitHub has not reported any"}
        </span>
        {pr.url && (
          <a
            href={`${pr.url}/checks`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-xs text-muted hover:text-ink"
          >
            Details <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
      </div>
    </Section>
  );
}

/* ── Facts ── */

const REVIEW: Record<NonNullable<PullRequest["review"]>, { label: string; tone: string }> = {
  approved: { label: "Approved", tone: "text-good" },
  changes_requested: { label: "Changes requested", tone: "text-warn" },
  rejected: { label: "Rejected", tone: "text-bad" },
};
function PullFacts({ pr, run }: { pr: PullRequest; run: Execution | undefined }) {
  const repository = useRow("repositories", pr.repositoryId);
  const agent = useRow("agents", run?.agentId);
  const issue = useRow("issues", pr.issueId);
  const review = pr.review && REVIEW[pr.review];
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 @md/pull:grid-cols-2 @3xl/pull:grid-cols-1">
      <Fact label="Issue">
        {issue ? (
          <>
            <ObjectLink target={{ type: "issue", id: issue.id }} />
            <FactKeys id="pull.issue" />
          </>
        ) : (
          <span className="text-subtle">None</span>
        )}
      </Fact>
      <Fact label="Run">
        {run ? (
          <>
            <ObjectLink target={{ type: "execution", id: run.id }} mark={false} className="shrink-0">
              Run {run.number}
            </ObjectLink>
            <ExecutionState run={run} className="ml-2 min-w-0 overflow-hidden" />
            <FactKeys id="pull.run" />
          </>
        ) : (
          <span className="text-subtle">{pr.executionId ? "Deleted" : "Not made by a run"}</span>
        )}
      </Fact>
      <Fact label="Author">
        {agent && <AgentMark kind={agent.kind} className="mr-1.5" />}
        <ActorName actor={pr.author} className="truncate font-normal" />
      </Fact>
      <Fact label="Review">
        {review ? (
          <span className={review.tone}>
            {review.label}
            {(pr.changesRequestedBy ?? []).length > 0 &&
              (pr.review === "approved"
                ? `, although ${pr.changesRequestedBy.join(", ")} asked for changes`
                : ` by ${pr.changesRequestedBy.join(", ")}`)}
          </span>
        ) : (
          <span className="text-subtle">None yet</span>
        )}
      </Fact>
      <Fact label="Repository">
        {repository ? (
          <ObjectLink target={{ type: "repository", id: repository.id }} mark={false} />
        ) : (
          <span className="text-subtle">Removed</span>
        )}
      </Fact>
      <Fact label="Changes">
        <Counts additions={pr.additions} deletions={pr.deletions} />
        <span className="ml-1.5 text-subtle">in {plural(pr.filesChanged, "file")}</span>
      </Fact>
      {pr.headSha && (
        <Fact label="Commit">
          <ObjectLink target={{ type: "commit", id: `${pr.id}/${pr.headSha}` }} mark={false}>
            <code className="font-mono text-xs">{pr.headSha.slice(0, 7)}</code>
          </ObjectLink>
          <CopyButton text={pr.headSha} label="Copy the full commit id" className="ml-0.5 size-5" />
        </Fact>
      )}
      <Fact label="Opened">
        <Time iso={pr.createdAt} />
      </Fact>
      {pr.mergedAt && (
        <Fact label="Merged">
          <Time iso={pr.mergedAt} />
        </Fact>
      )}
    </dl>
  );
}
const FactKeys = ({ id }: { id: string }) => (
  <span className="ml-auto hidden shrink-0 pl-2.5 @3xl/pull:inline-flex">
    <CommandKeys id={id} />
  </span>
);
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-5 min-w-0 items-center gap-2.5 text-sm">
    <dt className="w-[66px] shrink-0 text-xs text-subtle">{label}</dt>
    <dd className="flex min-w-0 flex-1 items-center tabular-nums">{children}</dd>
  </div>
);
