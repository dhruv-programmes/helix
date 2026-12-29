import {
  EXECUTION_FLAG_LABEL,
  type Execution,
  type ExecutionDetail,
  type ExecutionFlag,
  type ReviewDecision,
  type Verification,
} from "@helix/contracts";
import { Check, CircleCheck, Clock, GitPullRequest, MessageSquareWarning, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { type Command, runCommand, useCommands } from "@/commands/registry.ts";
import { useActivity } from "@/components/activity.tsx";
import { Button, Checkbox, CommandKeys, Kbd, Textarea } from "@/components/ui/basics.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { hrefFor } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { keepUnfinished, useUnfinished } from "@/data/unfinished.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { navigate } from "@/nav/router.ts";
import { countLineComments, lastDeliveryFailure } from "./follow-through.ts";
import { openQuestions } from "./proof.ts";

/** What a run waits for from a person, always in reach: a decision, then a pull request. */
export function NextStep({
  run,
  detail,
  records,
}: {
  run: Execution;
  detail: ExecutionDetail | undefined;
  /** The evidence behind the run, oldest first. Undefined until it is loaded. */
  records: readonly Verification[] | undefined;
}) {
  const canReview = useCan("executions.review");
  if (run.state === "ready")
    return canReview ? (
      <Review run={run} detail={detail} records={records} />
    ) : (
      <Bar>
        <Standing run={run} records={records} />
        <p className="text-sm text-muted">Waiting for someone who may review runs.</p>
      </Bar>
    );
  if (run.review === "approved" && run.filesChanged > 0 && !run.pullRequestId && canReview && detail)
    return <Propose run={run} detail={detail} records={records} />;
  return null;
}

/* Marked as the bar along the bottom edge, so that messages appear above it and not over its buttons. */
const Bar = ({ children }: { children: ReactNode }) => (
  <div
    data-bottom-bar=""
    className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-raised px-5 py-2.5"
  >
    {children}
  </div>
);

/** Flags that say what a passed check is worth. The person who approves should have read them. */
const isAboutChecks = (flag: ExecutionFlag) => flag === "check_script_changed" || flag === "tests_deleted";

/** What HELIX itself can say about the proposal. It stands next to every decision. */
function Standing({ run, records }: { run: Execution; records: readonly Verification[] | undefined }) {
  const open = openQuestions(run, records);
  const failed = run.evidence.automated_tests === "failed" || run.evidence.independent === "failed";
  return (
    <p className="flex min-w-0 flex-1 basis-72 items-start gap-2 text-sm">
      {run.filesChanged === 0 ? (
        <span className="text-muted">The agent changed nothing. Your decision is about its findings.</span>
      ) : open.length === 0 ? (
        <>
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
          <span>
            HELIX's checks passed on <code className="font-mono text-xs">{run.headSha?.slice(0, 7)}</code>
            {run.flags.filter(isAboutChecks).map((flag) => (
              <span key={flag} className="block text-warn">
                {EXECUTION_FLAG_LABEL[flag]}.
              </span>
            ))}
          </span>
        </>
      ) : (
        <>
          <TriangleAlert className={cn("mt-0.5 size-4 shrink-0", failed ? "text-bad" : "text-warn")} aria-hidden />
          <span className="text-pretty">{open.join(". ")}.</span>
        </>
      )}
    </p>
  );
}

const DECISION = {
  approved: { verb: "Approve", doing: "Approving", placeholder: "Add a note" },
  changes_requested: {
    verb: "Ask for changes",
    doing: "Sending",
    placeholder: "What should be different?",
  },
  rejected: { verb: "Reject", doing: "Rejecting", placeholder: "Why it is not the right change" },
} as const satisfies Record<ReviewDecision, unknown>;

function Review({ run, detail, records }: Parameters<typeof NextStep>[0]) {
  const canDispatch = useCan("executions.dispatch");
  const agent = useRow("agents", run.agentId);
  const comments = useApi("comments.list", { query: { subjectType: "execution", subjectId: run.id } });
  const onLines = countLineComments(comments.data);
  const id = useId();
  const [decision, setDecision] = useState<ReviewDecision | null>(null);
  // The decision is about the commit that was on screen when it was started, whatever arrives meanwhile.
  const [sha, setSha] = useState(run.headSha);
  // Kept outside: this goes away when the run is verified again or another page opens, and a long note must not.
  const noteKey = `helix.draft.review.${run.id}`;
  const note = useUnfinished(noteKey);
  const [accepted, setAccepted] = useState(false);
  const [sendBack, setSendBack] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  const open = openQuestions(run, records);
  const moved = decision !== null && sha !== run.headSha;
  const canSendBack = canDispatch && Boolean(agent?.enabled);
  const blocked = decision === "approved" && open.length > 0 && !accepted;

  const commands = useMemo((): Command[] => {
    const start = (next: ReviewDecision) => () => {
      setDecision(next);
      setSha(run.headSha);
      setAccepted(false);
      setError(null);
      requestAnimationFrame(() => field.current?.focus());
    };
    return [
      {
        id: "run.approve",
        title: "Approve run",
        group: "Execution",
        icon: Check,
        shortcut: "a",
        run: start("approved"),
      },
      {
        id: "run.askForChanges",
        title: "Ask for changes",
        group: "Execution",
        icon: MessageSquareWarning,
        shortcut: "q",
        run: start("changes_requested"),
      },
      {
        id: "run.reject",
        title: "Reject this run",
        group: "Execution",
        icon: X,
        shortcut: "shift+r",
        danger: true,
        run: start("rejected"),
      },
    ];
  }, [run.headSha]);
  useCommands(commands);
  const start = (at: number) => () => commands[at]?.run?.({ targets: [], path: "" });

  const close = () => {
    setDecision(null);
    setError(null);
  };
  const send = async () => {
    if (!decision || sending) return;
    if (decision === "changes_requested" && !note.trim() && onLines === 0)
      return setError("Write what should change, or comment on a line of the changes.");
    if (blocked) return setError("Confirm that you approve although this is open.");
    if (sha === null) return setError("This run has no commit to decide on. Start a new run instead.");
    setSending(true);
    setError(null);
    try {
      const { followUpId } = await mutate(
        "executions.review",
        {
          params: { id: run.id },
          body: {
            decision,
            headSha: sha,
            note: note.trim(),
            overrideFailingChecks: decision === "approved" && open.length > 0 && accepted,
            redispatch: decision === "changes_requested" && canSendBack && sendBack,
          },
        },
        { failure: null },
      );
      keepUnfinished(noteKey, "");
      // The page shows the decision itself. Only the run that follows is somewhere else.
      if (followUpId)
        toast({
          message: `${agent?.name ?? "The agent"} is going back in`,
          action: { label: "Watch", run: () => navigate(hrefFor({ type: "execution", id: followUpId })) },
        });
    } catch (reason) {
      setError((reason as Error).message);
      setSending(false);
    }
  };

  if (!decision)
    return (
      <Bar>
        <Standing run={run} records={records} />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="ghost" onClick={start(2)}>
            Reject <CommandKeys id="run.reject" className="hidden @2xl/run:inline-flex" />
          </Button>
          <Button onClick={start(1)}>
            Ask for changes <CommandKeys id="run.askForChanges" className="hidden @2xl/run:inline-flex" />
          </Button>
          <Button variant="primary" onClick={start(0)}>
            Approve <CommandKeys id="run.approve" className="hidden @2xl/run:inline-flex" />
          </Button>
        </div>
      </Bar>
    );

  const words = DECISION[decision];
  return (
    <form
      data-bottom-bar=""
      aria-label={words.verb}
      className="hx-scroll max-h-[60%] shrink-0 overflow-y-auto border-t border-line bg-raised px-5 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          void send();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="flex max-w-2xl flex-col gap-2.5">
        <p className="text-sm">
          <label htmlFor={id} className="font-medium">
            {words.verb}
          </label>{" "}
          <span className="text-muted">
            {run.filesChanged > 0 && sha ? (
              <>
                for commit <code className="font-mono text-xs">{sha.slice(0, 7)}</code>
              </>
            ) : (
              "what the agent found"
            )}
          </span>
        </p>
        {moved && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warn">
            The proposal has changed since you started.
            <Button onClick={() => setSha(run.headSha)}>Decide on the new version</Button>
          </p>
        )}
        <Textarea
          id={id}
          ref={field}
          value={note}
          placeholder={decision === "changes_requested" && onLines > 0 ? "Add a note, if you like" : words.placeholder}
          onChange={(event) => {
            keepUnfinished(noteKey, event.target.value);
            setError(null);
          }}
        />
        {decision === "approved" && open.length > 0 && (
          <div className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-[3px]"
              checked={accepted}
              label="Approve although this is open"
              onChange={() => {
                setAccepted(!accepted);
                setError(null);
              }}
            />
            {/* biome-ignore lint/a11y/noStaticElementInteractions: enlarges the target of the labelled checkbox */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox itself takes the keyboard */}
            <span className="cursor-pointer text-pretty" onClick={() => setAccepted(!accepted)}>
              Approve although {open.map(lowerFirst).join(" and ")}. Your name and this exception are kept with the run.
            </span>
          </div>
        )}
        {decision === "approved" && run.flags.some(isAboutChecks) && (
          <ul className="flex flex-col gap-1 text-sm text-warn">
            {run.flags.filter(isAboutChecks).map((flag) => (
              <li key={flag} className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>{EXECUTION_FLAG_LABEL[flag]}. Look at that change before you rely on the checks.</span>
              </li>
            ))}
          </ul>
        )}
        {decision === "approved" && <AfterApproval run={run} detail={detail} />}
        {decision === "changes_requested" && onLines > 0 && (
          <p className="text-sm text-muted">
            {canSendBack && sendBack
              ? `${plural(onLines, "open comment")} on the changes ${onLines === 1 ? "is" : "are"} sent along.`
              : `${plural(onLines, "open comment")} on the changes ${onLines === 1 ? "stays" : "stay"} with the run.`}
          </p>
        )}
        {decision === "changes_requested" &&
          (canSendBack ? (
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={sendBack}
                label={`Send ${agent?.name ?? "the agent"} back in with this`}
                onChange={() => setSendBack(!sendBack)}
              />
              {/* biome-ignore lint/a11y/noStaticElementInteractions: enlarges the target of the labelled checkbox */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox itself takes the keyboard */}
              <span className="cursor-pointer" onClick={() => setSendBack(!sendBack)}>
                Send {agent?.name ?? "the agent"} back in with this
              </span>
            </div>
          ) : (
            <p className="text-xs text-subtle">
              {agent?.enabled === false
                ? `${agent.name} is turned off, so nobody goes back in. You can start a new run with another agent.`
                : "Your note is kept with the run. Someone who may start agents can send one back in."}
            </p>
          ))}
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button
            type="submit"
            variant={decision === "changes_requested" && canSendBack && sendBack ? "agent" : "primary"}
            disabled={sending || moved}
          >
            {sending
              ? words.doing
              : blocked || (decision === "approved" && open.length > 0)
                ? "Approve anyway"
                : words.verb}
            <Kbd keys="mod+enter" className="text-inherit" />
          </Button>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

function AfterApproval({ run, detail }: { run: Execution; detail: ExecutionDetail | undefined }) {
  if (!detail || run.filesChanged === 0) return null;
  const { pushBranch, openPullRequest } = detail.permissions;
  return (
    <p className="text-xs text-subtle">
      {!pushBranch
        ? "The branch then stays on the runner. You can push it and open a pull request with one more click."
        : openPullRequest
          ? "HELIX then pushes the branch and opens a pull request."
          : "HELIX then pushes the branch. You can open a pull request after that."}
    </p>
  );
}

/* ── From an approved commit to a pull request ── */

/**
 * The reviewer takes the approved commit further. That needs no new run, and no permission of the agent: whether the
 * branch leaves the runner is decided here, by the person who looked at the change.
 */
function Propose({
  run,
  detail,
  records,
}: Parameters<typeof NextStep>[0] & {
  detail: ExecutionDetail;
}) {
  const runner = useRow("runners", run.runnerId);
  const repository = useRow("repositories", run.repositoryId);
  const { items } = useActivity({ subjectType: "execution", subjectId: run.id });
  const [draft, setDraft] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { pushBranch } = detail.permissions;
  const isLocal = repository?.provider === "local";
  const open = openQuestions(run, records);
  const approved = open.length === 0 ? "Approved." : `Approved although ${open.map(lowerFirst).join(" and ")}.`;
  // Once a run is over, its activity is what HELIX still does with the approved commit.
  const waiting = run.currentActivity;
  // Opening the pull request is between HELIX and GitHub. Only a push needs the runner.
  const needsRunner = waiting?.includes("to push the branch");
  const failure = lastDeliveryFailure(items);
  const label = isLocal || detail.permissions.pushBranch ? "Open a pull request" : "Push and open a pull request";
  const { id, headSha } = run;
  const runnerName = runner?.name ?? "the runner";

  const commands = useMemo((): Command[] => {
    if (waiting || !headSha || !runner) return [];
    const deliver = async () => {
      setRefusal(null);
      try {
        const { pullRequestId } = await mutate(
          "executions.deliver",
          { params: { id }, body: { headSha, draft } },
          {
            // Only that it was asked for. That the branch is pushed is for the runner to say.
            optimistic: [
              {
                collection: "executions",
                id,
                change: { currentActivity: `Waiting for ${runnerName} to push the branch` },
              },
            ],
            failure: null,
          },
        );
        if (pullRequestId)
          toast({
            message: "The pull request is open",
            action: { label: "Show", run: () => navigate(hrefFor({ type: "pull_request", id: pullRequestId })) },
          });
      } catch (reason) {
        setRefusal((reason as Error).message);
      }
    };
    return [{ id: "run.deliver", title: label, group: "Execution", icon: GitPullRequest, run: () => void deliver() }];
  }, [id, headSha, draft, waiting, label, runner, runnerName]);
  useCommands(commands);

  if (waiting)
    return (
      <Bar>
        <p role="status" className="flex min-w-0 flex-1 basis-72 items-start gap-2 text-sm">
          <Clock className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <span>
            {approved} <span className="text-muted">{waiting}.</span>
            {needsRunner && runner && !runner.online && (
              <span className="text-warn"> {runner.name} is offline, so this happens when it connects.</span>
            )}
          </span>
        </p>
      </Bar>
    );
  return (
    <Bar>
      <p role="status" className="min-w-0 flex-1 basis-72 text-sm text-pretty [overflow-wrap:anywhere]">
        {refusal ? (
          <span className="text-bad">{refusal}</span>
        ) : failure ? (
          <>
            <span className="font-medium text-bad">The last attempt failed.</span>{" "}
            <span className="text-muted">{failure.detail}</span>
          </>
        ) : (
          <>
            {approved}{" "}
            <span className="text-muted">
              {!runner
                ? "The runner that holds the commits was removed, so HELIX cannot push them."
                : isLocal
                  ? `The branch ${detail.headBranch ?? ""} is in the repository on ${runner.name}. There is no pull request yet.`
                  : pushBranch
                    ? "There is no pull request yet."
                    : `The agent was not allowed to push, so the branch is only on ${runner.name}. You can push the approved commit ${headSha?.slice(0, 7) ?? ""}.`}
            </span>
          </>
        )}
      </p>
      {runner && (
        <>
          <span className="flex items-center gap-2 text-sm text-muted">
            <Checkbox checked={draft} label="As a draft" onChange={() => setDraft(!draft)} />
            <span aria-hidden>As a draft</span>
          </span>
          <Button variant="primary" disabled={!headSha} onClick={() => runCommand("run.deliver")}>
            <GitPullRequest /> {label}
          </Button>
        </>
      )}
    </Bar>
  );
}
