import { type Execution, isActiveExecution, type PullRequest } from "@helix/contracts";
import { ChevronDown, CircleCheck, CircleSlash, Clock, TriangleAlert } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { openResolve } from "@/app/dialogs.ts";
import { type Command, runCommand, useCommands } from "@/commands/registry.ts";
import { useActivity } from "@/components/activity.tsx";
import { CopyButton } from "@/components/code.tsx";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuRadioGroup,
  DashboardMenuRadioItem,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Button } from "@/components/ui/basics.tsx";
import { BrandMark } from "@/components/ui/brands.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { hrefFor } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, dateTime } from "@/lib/format.ts";
import { Link } from "@/nav/link.tsx";
import { afterConflict, type Failure, lastMergeFailure, mergeCommand } from "../executions/follow-through.ts";
import { basedSince, METHODS, type Method, mergedSince, mergeStep, readMethod, rememberMethod } from "./merging.ts";

const sentence = (parts: readonly string[]) => {
  const text = parts.join(", and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

/** True for every local merge. HELIX learns only from the runner where the branch is, and only while it merges. */
const untested = (base: string) =>
  `If ${base} has changed since the commit this run is based on, HELIX has not tested the two together.`;

const markReady = ({ id, number }: PullRequest) =>
  change(
    "pullRequests.ready",
    { params: { id } },
    {
      optimistic: [{ collection: "pullRequests", id, change: { state: "open" } }],
      failure: `mark pull request #${number} as ready`,
    },
  );

/** What stands between this pull request and its base branch, always in reach while reading the change. */
export function MergeBar({ pr, run }: { pr: PullRequest; run: Execution | undefined }) {
  const canMerge = useCan("executions.review");
  const canDispatch = useCan("executions.dispatch");
  const runner = useRow("runners", run?.runnerId);
  const issue = useRow("issues", pr.issueId);
  const newest = useRow("executions", issue?.latestExecutionId);
  // Somebody may have sent an agent back already.
  const followUp =
    newest && newest.id !== run?.id && (isActiveExecution(newest.state) || newest.state === "ready") ? newest : null;
  const [method, setMethod] = useState<Method>(readMethod);
  const [sending, setSending] = useState(false);
  const newer = useDerived(
    ["pullRequests", "executions"],
    () =>
      mergedSince(
        pr,
        basedSince(run, (id) => store.get("executions", id)),
        store.all("pullRequests"),
      ),
    [pr, run],
  );
  // Only on GitHub can a failure under "clean checkout" be somebody else's.
  const isUnclear = pr.provider === "github" && run?.evidence.independent === "failed";
  const detail = useApi("executions.get", { params: { id: run?.id ?? "" } }, { enabled: isUnclear });
  const step = mergeStep(pr, run, runner, newer, isUnclear ? detail.data?.verifications : undefined);
  const { failure, isLooking } = useLastFailure(pr, run);
  const isReady = step.kind === "ready" && canMerge && !sending;
  const isKnownToHaveMoved = newer.length > 0;
  const warnings = step.kind === "ready" ? step.warnings.join("\n") : "";

  const commands = useMemo((): Command[] => {
    const { id, number, baseBranch, headSha, provider } = pr;
    if (!isReady || !headSha) return [];
    const isLocal = provider === "local";
    const merge = async () => {
      setSending(true);
      try {
        await mutate(
          "pullRequests.merge",
          { params: { id }, body: { method, headSha } },
          {
            // Only that it was asked for. That it is merged is for the runner or GitHub to say.
            optimistic: isLocal
              ? [{ collection: "pullRequests", id, change: { mergeRequestedAt: new Date().toISOString() } }]
              : [],
            failure: `merge pull request #${number}`,
          },
        );
        if (!isLocal) toast({ message: `Pull request #${number} was merged into ${baseBranch}` });
      } catch {
        // The reason is shown as a message.
      } finally {
        setSending(false);
      }
    };
    return [
      {
        id: "pull.merge",
        title: `Merge into ${baseBranch}`,
        group: "Pull request",
        run: () =>
          confirmAction({
            title: `Merge #${number} into ${baseBranch}?`,
            description: [
              ...(warnings ? [sentence(warnings.split("\n"))] : []),
              `This merges exactly ${headSha.slice(0, 7)}, ${METHODS[method].how}.`,
              ...(isLocal && !isKnownToHaveMoved ? [untested(baseBranch)] : []),
              isLocal
                ? `${runner?.name ?? "The runner"} does it in the repository on that machine.`
                : "GitHub does it at once.",
              "HELIX cannot undo this.",
            ].join(" "),
            confirmLabel: METHODS[method].label,
            onConfirm: () => void merge(),
          }),
      },
    ];
  }, [pr, isReady, method, warnings, runner?.name, isKnownToHaveMoved]);
  useCommands(commands);

  if (step.kind === "done") return null;
  if (step.kind === "waiting")
    return (
      <Bar
        icon={<Clock className="text-warn" />}
        title={step.online ? `${step.runner} is merging this` : "Waiting to be merged"}
      >
        {!step.online && (step.runner ? `${step.runner} is offline. The merge starts when it connects. ` : "")}
        Asked for <Ago iso={step.since} />. It counts as merged when the runner reports the merge commit.
      </Bar>
    );
  if (step.kind === "blocked")
    return (
      <Bar
        icon={<CircleSlash className="text-subtle" />}
        title={pr.state === "closed" ? "Closed" : "Not ready to merge"}
        action={
          step.next === "send_back" && run ? (
            <span className="flex gap-2">
              {pr.url && (
                <Button asChild variant="ghost">
                  <a href={pr.url} target="_blank" rel="noreferrer">
                    <BrandMark brand="github" /> Open on GitHub
                  </a>
                </Button>
              )}
              {followUp ? (
                <Button asChild>
                  <Link href={hrefFor({ type: "execution", id: followUp.id })}>See run {followUp.number}</Link>
                </Button>
              ) : (
                canDispatch && (
                  <Button variant="agent" onClick={() => openResolve(run.issueId, { previousExecutionId: run.id })}>
                    Send the agent back
                  </Button>
                )
              )}
            </span>
          ) : (step.next === "review" || step.next === "run") && run ? (
            <Button asChild variant={step.next === "review" ? "primary" : "secondary"}>
              <Link href={`${hrefFor({ type: "execution", id: run.id })}?tab=changes`}>
                {step.next === "review" && canMerge ? "Review the run" : "See the run"}
              </Link>
            </Button>
          ) : step.next === "ready" && canMerge ? (
            <Button variant="primary" onClick={() => markReady(pr)}>
              Mark as ready
            </Button>
          ) : step.next === "github" && pr.url ? (
            <Button asChild>
              <a href={pr.url} target="_blank" rel="noreferrer">
                <BrandMark brand="github" /> Open on GitHub
              </a>
            </Button>
          ) : null
        }
      >
        {step.reason}
      </Bar>
    );
  return (
    <Bar
      icon={
        failure && !sending ? (
          <TriangleAlert className="text-bad" />
        ) : step.warnings.length > 0 ? (
          <TriangleAlert className="text-warn" />
        ) : (
          <CircleCheck className="text-good" />
        )
      }
      title={sending ? "Merging" : failure ? "Approved, but the last attempt to merge failed" : "Approved"}
      action={
        canMerge && (
          <span className="flex">
            {failure?.problem?.kind === "conflict" && run && canDispatch && (
              <Button
                variant="agent"
                className="mr-2"
                onClick={() =>
                  openResolve(run.issueId, { previousExecutionId: run.id, instructions: afterConflict(run, pr) })
                }
              >
                Send an agent in
              </Button>
            )}
            <Button
              variant={failure?.problem?.kind === "conflict" ? "secondary" : "primary"}
              className="rounded-r-none"
              disabled={!isReady}
              onClick={() => runCommand("pull.merge")}
            >
              {METHODS[method].label}
            </Button>
            <DashboardMenu>
              <DashboardMenuTrigger asChild>
                <Button
                  variant={failure?.problem?.kind === "conflict" ? "secondary" : "primary"}
                  aria-label="Choose how to merge"
                  className="ml-px rounded-l-none px-1.5"
                  disabled={!isReady}
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </DashboardMenuTrigger>
              <DashboardMenuContent align="end">
                <DashboardMenuRadioGroup
                  value={method}
                  onValueChange={(value) => {
                    setMethod(value as Method);
                    rememberMethod(value as Method);
                  }}
                >
                  {(Object.keys(METHODS) as Method[]).map((each) => (
                    <DashboardMenuRadioItem key={each} value={each}>
                      <span className="flex flex-col py-0.5">
                        {METHODS[each].label}
                        <span className="text-xs text-subtle">{METHODS[each].about}</span>
                      </span>
                    </DashboardMenuRadioItem>
                  ))}
                </DashboardMenuRadioGroup>
              </DashboardMenuContent>
            </DashboardMenu>
          </span>
        )
      }
    >
      {step.warnings.length > 0 && `${sentence(step.warnings)} `}
      {failure && run ? (
        <WhyItFailed failure={failure} pr={pr} run={run} canDispatch={canDispatch} />
      ) : (
        step.warnings.length === 0 && !isLooking && `Nothing stands in the way of merging it into ${pr.baseBranch}.`
      )}
      {!failure && !isLooking && pr.provider === "local" && !isKnownToHaveMoved && ` ${untested(pr.baseBranch)}`}
      {!canMerge && " Someone who may review runs can merge it."}
    </Bar>
  );
}

const Ago = ({ iso }: { iso: string }) => {
  const now = useNow();
  return (
    <time dateTime={iso} data-tip={dateTime(iso)}>
      {agoLong(iso, now)}
    </time>
  );
};

function Bar({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section
      aria-label="Merging"
      data-bottom-bar=""
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-raised px-5 py-2.5"
    >
      <div role="status" className="flex min-w-0 flex-1 basis-72 items-start gap-2 text-sm">
        <span aria-hidden="true" className="mt-px [&_svg]:size-4">
          {icon}
        </span>
        <p className="min-w-0 text-pretty [overflow-wrap:anywhere]">
          <span className="font-medium">{title}.</span> <span className="text-muted">{children}</span>
        </p>
      </div>
      {action}
    </section>
  );
}

/** Only a runner can fail later on. GitHub answers while the button is pressed. */
function useLastFailure(pr: PullRequest, run: Execution | undefined): { failure: Failure | null; isLooking: boolean } {
  const isLocal = pr.provider === "local" && pr.state === "open" && run !== undefined;
  const { items, isFetching } = useActivity({ subjectType: "execution", subjectId: run?.id ?? "" }, isLocal);
  return { failure: isLocal ? lastMergeFailure(items) : null, isLooking: isLocal && isFetching };
}

/** A runner refuses for reasons someone can fix. So this says what to do, and not only that it did not work. */
function WhyItFailed({
  failure,
  pr,
  run,
  canDispatch,
}: {
  failure: Failure;
  pr: PullRequest;
  run: Execution;
  canDispatch: boolean;
}) {
  const { at, detail, problem } = failure;
  if (problem?.kind === "checked_out") {
    const command = mergeCommand(problem.path, pr.headBranch);
    return (
      <>
        {pr.baseBranch} is checked out in {problem.path}, so HELIX did not move it (<Ago iso={at} />
        ). Switch that folder to another branch and merge again. Or run this on that machine, and merge again so that
        HELIX records it:{" "}
        <span className="inline-flex max-w-full items-center gap-1 align-middle">
          <code className="font-mono text-xs text-ink select-all">{command}</code>
          <CopyButton text={command} label="Copy the command" className="size-5 shrink-0" />
        </span>
      </>
    );
  }
  return (
    <>
      {detail ? `${detail.replace(/[.\s]+$/, "")}.` : "The runner did not say why."} That was <Ago iso={at} />.{" "}
      {problem?.kind === "conflict" &&
        (canDispatch
          ? `An agent can make the change again on the current ${pr.baseBranch}, or you merge ${pr.headBranch} yourself. `
          : `Merge ${pr.headBranch} yourself and resolve the conflict, then merge again here so that HELIX records it. `)}
      <ObjectLink target={{ type: "execution", id: run.id }} mark={false} className="underline">
        See the run
      </ObjectLink>
    </>
  );
}
