import {
  createId,
  type Execution,
  hasUnfinishedWork,
  isActiveExecution,
  leftNothing,
  needsAnswer,
  type Runner,
} from "@helix/contracts";
import { create } from "zustand";
import { toast } from "@/components/ui/toast.tsx";
import { mutate } from "@/data/mutate.ts";
import { keyOf, queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { keepUnfinished } from "@/data/unfinished.ts";
import { api } from "@/lib/api.ts";
import { navigate } from "@/nav/router.ts";
import { type Place, whyItWaits } from "./dispatch.ts";

/** Where an unfinished answer is kept. */
export const answerKey = (runId: string) => `helix.draft.answer.${runId}`;

/** Answers on their way to the server, by run. On screen at once, and only one for each run. */
export const useSentAnswers = create<Readonly<Record<string, string>>>(() => ({}));
const setSent = (runId: string, text: string | null) =>
  useSentAnswers.setState(({ [runId]: _, ...others }) => (text === null ? others : { ...others, [runId]: text }), true);

/** The newest run that goes on from this one. The question is then settled. */
export const wentOnIn = (run: Pick<Execution, "id">, runs: readonly Execution[]): Execution | undefined =>
  runs.filter((each) => each.previousExecutionId === run.id).sort((a, b) => b.number - a.number)[0];

export const isWaitingForAnswer = (run: Execution, runs: readonly Execution[]): boolean =>
  needsAnswer(run) && !wentOnIn(run, runs);

/** The machine that has the agent's session. Any of its sort, if that one was removed. */
export function placeToGoOn(run: Pick<Execution, "environment" | "runnerId">, runners: readonly Runner[]): Place {
  const home = runners.find((runner) => runner.id === run.runnerId && runner.environment === run.environment);
  return { environment: run.environment, runnerId: home?.id ?? null };
}

/** A run that ended before it added anything does not use up the work, but one that went on from there again does. */
const isGoneOnFrom = (run: Execution, runs: readonly Execution[]): boolean =>
  runs.some((each) => each.previousExecutionId === run.id && (!leftNothing(each) || isGoneOnFrom(each, runs)));

/** The branch of this run is proposed on GitHub, where a reviewer asked for changes. Any runner can fetch it. */
const isSentBackOnGitHub = (run: Execution): boolean =>
  store
    .by("pullRequests", "issueId", run.issueId)
    .some(
      (pull) =>
        pull.executionId === run.id && pull.review === "changes_requested" && ["open", "draft"].includes(pull.state),
    );

/**
 * The run whose work there is to go on from: this one, or, when this one ended and left nothing, the one it followed.
 * A passing error must not cost what somebody sent back or answered.
 */
export function sourceOf(run: Execution): Execution | undefined {
  if (hasUnfinishedWork(run)) return run;
  let source: Execution | undefined = run;
  for (let i = 0; source && leftNothing(source) && i < 20; i++)
    source = store.get("executions", source.previousExecutionId);
  if (!source || source === run || source.repositoryId !== run.repositoryId) return undefined;
  const isOpen =
    hasUnfinishedWork(source) ||
    needsAnswer(source) ||
    source.review === "changes_requested" ||
    isSentBackOnGitHub(source);
  return isOpen ? source : undefined;
}

export const continueTitle = (run: Execution | undefined): string => {
  const source = run && sourceOf(run);
  return source && source !== run ? `Continue from run ${source.number}` : "Continue from this work";
};

/** The work a run left can be gone on from once, where it is, and by the agent that made it. */
export function canGoOn(run: Execution): boolean {
  const runs = store.by("executions", "issueId", run.issueId);
  const source = sourceOf(run);
  return (
    source !== undefined &&
    !isGoneOnFrom(source, runs) &&
    !runs.some((other) => other.agentId === run.agentId && isActiveExecution(other.state)) &&
    store.get("agents", run.agentId)?.enabled === true &&
    (store.get("runners", source.runnerId) !== undefined || isSentBackOnGitHub(source))
  );
}

/**
 * Follows this run with its agent, repository and rules, on the runner that has the work of `source`. The server finds
 * that work through this run, and so hears how this one ended. Throws when the server refuses.
 */
async function goOnFrom(
  run: Execution,
  instructions: string | null,
  what: { queued: string; started: string },
  source: Execution = run,
) {
  const agent = store.get("agents", run.agentId);
  const input = { params: { id: run.id } };
  const { execution } = await queryClient.fetchQuery({
    queryKey: keyOf("executions.get", input),
    queryFn: () => api("executions.get", input),
    // The rules of a run never change, so any copy will do.
    staleTime: Number.POSITIVE_INFINITY,
  });
  const place = placeToGoOn(source, store.all("runners"));
  const id = createId("execution");
  await mutate(
    "executions.dispatch",
    {
      body: {
        id,
        issueId: run.issueId,
        repositoryId: run.repositoryId,
        agentId: run.agentId,
        ...place,
        instructions: instructions ?? execution.instructions,
        baseBranch: run.baseBranch,
        permissions: execution.permissions,
        limits: execution.limits,
        previousExecutionId: run.id,
        ...(source !== run && { goOn: true }),
      },
    },
    { failure: null },
  );
  const waits = agent ? whyItWaits(store.all("runners"), agent.kind, place) : null;
  toast({
    message: `${agent?.name ?? "The agent"} ${waits ? what.queued : what.started}`,
    action: { label: "Watch", run: () => navigate(`/executions/${id}`) },
  });
}

/** Runs being gone on from right now, so that a second click does not ask again. */
const goingOn = new Set<string>();
export async function continueWork(run: Execution): Promise<void> {
  if (goingOn.has(run.id)) return;
  goingOn.add(run.id);
  const source = sourceOf(run) ?? run;
  try {
    const what = {
      queued: `is queued to go on from run ${source.number}`,
      started: `goes on from run ${source.number}`,
    };
    await goOnFrom(run, null, what, source);
  } catch (error) {
    toast({
      tone: "error",
      message: `Could not go on from run ${source.number}`,
      detail: error instanceof Error ? error.message : undefined,
    });
  } finally {
    goingOn.delete(run.id);
  }
}

/**
 * Starts a run with the answer: same agent, repository, rules and runner. Never rejects. When the server refuses, the
 * text is back where it was written, below a message that says why.
 */
export async function sendAnswer(run: Execution, text: string): Promise<boolean> {
  const answer = text.trim();
  if (!answer || useSentAnswers.getState()[run.id] !== undefined) return false;
  const key = answerKey(run.id);
  setSent(run.id, answer);
  keepUnfinished(key, "");
  try {
    await goOnFrom(run, answer, { queued: "is queued with your answer", started: "goes on with your answer" });
    return true;
  } catch (error) {
    keepUnfinished(key, answer);
    toast({
      tone: "error",
      message: `Could not send your answer to run ${run.number}`,
      detail: error instanceof Error ? error.message : undefined,
      action: { label: "Show", run: () => navigate(`/executions/${run.id}`) },
    });
    return false;
  } finally {
    setSent(run.id, null);
  }
}
