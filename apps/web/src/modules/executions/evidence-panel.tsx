import {
  type CheckResult,
  EVIDENCE_LABEL,
  type EvidenceLevel,
  type EvidenceStatus,
  type Execution,
  type ExecutionDetail,
  type Verification,
} from "@helix/contracts";
import { ChevronRight, Circle, CircleCheck, CircleDashed, CircleX, Clock, History, LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, Field, Kbd, Textarea, Time } from "@/components/ui/basics.tsx";
import { ActorName, ObjectLink } from "@/components/ui/object-link.tsx";
import { evidenceWord } from "@/components/ui/strand.tsx";
import { useCan } from "@/data/access.ts";
import { mutate } from "@/data/mutate.ts";
import { duration, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { MarkResolved } from "@/modules/issues/mark-resolved.tsx";
import { Output } from "./activity-panel.tsx";
import { type LevelProof, proofOf } from "./proof.ts";

/**
 * The six levels, weakest first, each with its own record. Nothing here is a summary: a level is proven by what is
 * listed under it or it says that nobody has shown it yet.
 */
export function EvidenceList({
  run,
  detail,
  verifications,
}: {
  run: Execution;
  detail: ExecutionDetail | undefined;
  verifications: readonly Verification[];
}) {
  return (
    <ol className="overflow-hidden rounded-[10px] bg-raised shadow-control">
      {proofOf(run, verifications).map((proof) => (
        <LevelRow key={proof.level} proof={proof} run={run} summary={detail?.agentSummary ?? null} />
      ))}
    </ol>
  );
}

function LevelRow({ proof, run, summary }: { proof: LevelProof; run: Execution; summary: string | null }) {
  const { level, status, latest, beside, earlier } = proof;
  const [history, setHistory] = useState(false);
  const missing = status === null;
  const claim = level === "agent_report";
  return (
    <li className="border-b border-line px-3.5 py-3 last:border-0">
      <div className="flex items-start gap-2.5">
        <StatusMark level={level} status={status} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 leading-5">
            <h3 className={cn("text-sm font-medium", missing && "font-normal text-muted")}>{EVIDENCE_LABEL[level]}</h3>
            <span className={cn("text-xs", TONE(level, status))}>{wordFor(level, status, run)}</span>
            {latest && <Origin record={latest} headSha={run.headSha} />}
          </div>
          {missing && <p className="mt-0.5 text-xs text-subtle">{WHAT_IS_MISSING(level, run)}</p>}
          {claim && summary ? (
            <Claim text={summary} />
          ) : (
            latest?.summary && <p className="mt-1 max-w-[80ch] text-sm text-muted">{latest.summary}</p>
          )}
          {status === "stale" && (
            <p className="mt-1 text-xs text-warn">
              This says nothing about the commit now proposed. Verify the run again to check that one.
            </p>
          )}
          {latest && latest.checks.length > 0 && <Checks checks={latest.checks} />}
          {beside.length > 0 && (
            <ul className="mt-2.5 flex flex-col gap-3 border-t border-line pt-2.5">
              {beside.map((record) => (
                <OtherRecord key={record.id} record={record} run={run} />
              ))}
            </ul>
          )}
          {earlier.length > 0 && (
            <>
              <button
                type="button"
                aria-expanded={history}
                onClick={() => setHistory(!history)}
                className="mt-2 inline-flex items-center gap-1 text-xs text-subtle hover:text-ink pointer-coarse:min-h-10"
              >
                <History className="size-3" /> {plural(earlier.length, "earlier result")}
                <ChevronRight className={cn("size-3 transition-transform", history && "rotate-90")} />
              </button>
              {history && (
                <ul className="mt-1.5 flex flex-col gap-3 border-t border-line pt-2.5">
                  {earlier.map((record) => (
                    <OtherRecord key={record.id} record={record} run={run} />
                  ))}
                </ul>
              )}
            </>
          )}
          {(level === "deployment" || level === "confirmed_resolution") && (
            <div className="flex flex-wrap items-center gap-x-4">
              {level === "confirmed_resolution" && status === "passed" && (
                <MarkResolved issueId={run.issueId} className="mt-2" />
              )}
              <Record key={`${level}-${latest?.id}`} level={level} run={run} again={latest !== null} />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** A record that is not the one its level is judged by. */
function OtherRecord({ record, run }: { record: Verification; run: Execution }) {
  const { level, status, summary, checks } = record;
  return (
    <li>
      <p className="flex flex-wrap items-baseline gap-x-2.5 text-xs">
        <span className={TONE(level, status)}>{wordFor(level, status, run)}</span>
        <Origin record={record} headSha={run.headSha} />
      </p>
      {summary && <p className="mt-0.5 text-xs text-muted">{summary}</p>}
      {checks.length > 0 && <Checks checks={checks} />}
    </li>
  );
}

/** What a person recorded is said the way that person would. */
const wordFor = (level: EvidenceLevel, status: EvidenceStatus | null, run: Execution): string => {
  if (status === "passed" || status === "failed") {
    const passed = status === "passed";
    if (level === "human_approval")
      return passed ? "Approved" : run.review === "changes_requested" ? "Changes requested" : "Rejected";
    if (level === "deployment") return passed ? "Deployed" : "Did not work";
    if (level === "confirmed_resolution") return passed ? "The problem is gone" : "It still happens";
  }
  return evidenceWord(level, status);
};

const TONE = (level: EvidenceLevel, status: EvidenceStatus | null): string => {
  if (status === "failed") return level === "agent_report" ? "text-warn" : "text-bad";
  if (level === "agent_report" && status) return "text-agent";
  if (status === "passed") return "text-good";
  if (status === "stale" || status === "running" || status === "pending") return "text-warn";
  return "text-subtle";
};

/** Only HELIX's exit codes, a person or a signed message get a solid mark. */
function StatusMark({ level, status }: { level: EvidenceLevel; status: EvidenceStatus | null }) {
  const Icon =
    status === null || status === "skipped"
      ? Circle
      : status === "failed"
        ? CircleX
        : level === "agent_report" || status === "stale"
          ? CircleDashed
          : status === "passed"
            ? CircleCheck
            : status === "running"
              ? LoaderCircle
              : Clock;
  return (
    <Icon
      aria-hidden
      className={cn(
        "mt-0.5 size-4 shrink-0",
        status === null ? "text-line-strong" : TONE(level, status),
        status === "running" && "hx-live",
      )}
    />
  );
}

const WHAT_IS_MISSING = (level: EvidenceLevel, run: Execution): string => {
  if ((level === "automated_tests" || level === "independent") && run.filesChanged === 0 && run.state === "ready")
    return "Nothing was changed, so there is nothing to check.";
  return NOT_YET[level];
};
/** Said as an absence. "The change was reported as deployed" under an empty mark reads as if it had been. */
const NOT_YET: Record<EvidenceLevel, string> = {
  agent_report: "The agent has not said what it did.",
  automated_tests: "The repository's checks have not run on the agent's work.",
  independent: "The checks have not run in a clean checkout.",
  human_approval: "Nobody has approved this exact commit.",
  deployment: "Nobody has reported this change as deployed.",
  confirmed_resolution: "Nobody has confirmed that the original problem is gone.",
};

function Origin({ record, headSha }: { record: Verification; headSha: string | null }) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-subtle">
      <span>
        {record.source === "agent" ? "Said by" : record.source === "user" ? "By" : "Recorded by"}{" "}
        <ActorName actor={record.actor} className="font-normal text-muted" />
      </span>
      <Time iso={record.finishedAt ?? record.createdAt} />
      {record.headSha && (
        <span
          className="font-mono text-2xs"
          data-tip={record.headSha === headSha ? "The commit now proposed" : "Another commit than the one now proposed"}
        >
          {record.headSha.slice(0, 7)}
        </span>
      )}
    </span>
  );
}

/** The agent's closing message, set as a quotation. */
const LONG_CLAIM = 420;
export function Claim({ text, className }: { text: string; className?: string }) {
  const long = text.length > LONG_CLAIM || text.split("\n").length > 8;
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5">
      <p className="mb-1 text-xs text-subtle">In the agent's own words. HELIX has not checked them.</p>
      <blockquote
        className={cn(
          "max-w-[80ch] text-sm text-muted",
          long && !open && "max-h-28 overflow-hidden [mask-image:linear-gradient(#000_60%,transparent)]",
          className,
        )}
      >
        <Markdown source={text} />
      </blockquote>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 text-xs text-subtle hover:text-ink pointer-coarse:min-h-10"
        >
          {open ? "Show less" : "Show the whole message"}
        </button>
      )}
    </div>
  );
}

/* ── What was run ── */

function Checks({ checks }: { checks: readonly CheckResult[] }) {
  return (
    <ul className="mt-2 border-t border-line">
      {checks.map((check, i) => (
        <CheckLine key={`${check.kind}-${i}`} check={check} />
      ))}
    </ul>
  );
}
const CHECK_WORD: Record<EvidenceStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  pending: "Waiting",
  running: "Running",
  skipped: "Skipped",
  stale: "Outdated",
};
function CheckLine({ check }: { check: CheckResult }) {
  const output = check.output?.trimEnd() ?? "";
  const failed = check.status === "failed";
  const [open, setOpen] = useState(failed);
  const [whole, setWhole] = useState(false);
  const row = (
    <>
      <ChevronRight
        aria-hidden
        className={cn("size-3 shrink-0 text-faint transition-transform", open && "rotate-90", !output && "invisible")}
      />
      <span className="shrink-0">{check.name}</span>
      {check.command && (
        <code className="min-w-0 flex-1 truncate font-mono text-2xs text-subtle" title={check.command}>
          {check.command}
        </code>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2.5 tabular-nums">
        <span className={TONE("automated_tests", check.status)}>
          {check.exitCode === null ? CHECK_WORD[check.status] : `Exit ${check.exitCode}`}
        </span>
        {check.durationMs !== null && (
          <span className="hidden w-10 text-right text-subtle @md/run:inline">{duration(check.durationMs)}</span>
        )}
      </span>
    </>
  );
  return (
    <li className="border-b border-line py-0.5 text-xs last:border-0 last:pb-0">
      {output ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-mx-1 flex h-7 w-[calc(100%+0.5rem)] items-center gap-2 rounded px-1 text-left hover:bg-hover pointer-coarse:h-10"
        >
          {row}
        </button>
      ) : (
        <div className="flex h-7 items-center gap-2">{row}</div>
      )}
      {failed && check.baseline === "failed" && (
        <p className="mb-1.5 pl-5 text-warn">
          This also failed before the change, so the agent may not have caused it.
        </p>
      )}
      {failed && check.baseline === "passed" && <p className="mb-1.5 pl-5 text-bad">This passed before the change.</p>}
      {open && output && (
        <div className="mb-2 pl-5">
          <Output text={output} open={whole} onToggle={() => setWhole(!whole)} lines={14} />
        </div>
      )}
    </li>
  );
}

/* ── What a person can add ── */

const RECORD = {
  deployment: {
    start: "Record a deployment",
    again: "Record another deployment",
    good: "Deployed",
    bad: "Deployment failed",
    label: "Where and how",
    placeholder: "Version 2.14 is live on production",
  },
  confirmed_resolution: {
    start: "Confirm the resolution",
    again: "Record another result",
    good: "The problem is gone",
    bad: "It still happens",
    label: "How you know",
    placeholder: "Asked the customer, who can check out again",
  },
} as const;

function Record({
  level,
  run,
  again,
}: {
  level: "deployment" | "confirmed_resolution";
  run: Execution;
  again: boolean;
}) {
  const words = RECORD[level];
  const id = useId();
  const can = useCan("executions.review");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<"passed" | "failed">("passed");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // Only an approved change can be deployed or confirmed.
  if (!can || run.review !== "approved") return null;
  if (!open)
    return (
      <Button
        variant={again ? "ghost" : "secondary"}
        className={cn("mt-2", again && "-ml-2.5")}
        onClick={() => setOpen(true)}
      >
        {again ? words.again : words.start}
      </Button>
    );
  const save = async () => {
    if (!summary.trim()) return setError("Say how this is known. It is kept as the evidence.");
    setSaving(true);
    try {
      await mutate(
        "executions.evidence",
        { params: { id: run.id }, body: { level, status, summary } },
        { failure: null },
      );
      setOpen(false);
    } catch (reason) {
      setError((reason as Error).message);
      setSaving(false);
    }
  };
  return (
    <form
      ref={intoView}
      className="mt-2.5 flex w-full max-w-lg scroll-mb-4 flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          void save();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <Parts className="w-max">
        <Segmented
          label="Result"
          value={status}
          options={[
            { id: "passed", label: words.good },
            { id: "failed", label: words.bad },
          ]}
          onChange={setStatus}
        />
      </Parts>
      <Field label={words.label} htmlFor={id} error={error}>
        <Textarea
          id={id}
          autoFocus
          value={summary}
          placeholder={words.placeholder}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setSummary(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={saving}>
          Record <Kbd keys="mod+enter" />
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The last levels are at the end of the page, where the form would open out of sight. */
const intoView = (form: HTMLFormElement | null) => form?.scrollIntoView({ block: "nearest" });

export const Sha = ({ run, sha }: { run: Execution; sha: string }) => (
  <span className="inline-flex items-center gap-0.5">
    <ObjectLink target={{ type: "commit", id: `${run.id}/${sha}` }} mark={false}>
      <code className="font-mono text-xs">{sha.slice(0, 10)}</code>
    </ObjectLink>
    <CopyButton text={sha} label="Copy the whole commit id" className="size-5" />
  </span>
);
