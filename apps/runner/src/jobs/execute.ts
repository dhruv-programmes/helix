import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_KIND_LABEL, type ChangedFile, inert, type RunnerExecuteJob, type RunnerWork } from "@helix/contracts";
import { adapters, findAgent } from "../agents/index.ts";
import type { Launch } from "../agents/types.ts";
import { ApiFailure, explainFailure } from "../api.ts";
import {
  type CheckContext,
  configuredChecks,
  pendingResult,
  runCheck,
  runChecks,
  skipped,
  summarize,
} from "../checks.ts";
import { commitChanges } from "../commit.ts";
import { JobFailure } from "../control.ts";
import { changedFiles, changedSince, listCommits, snapshot, withinBudget } from "../diff.ts";
import { agentEnv } from "../env.ts";
import { agentGitEnv, type Git } from "../git.ts";
import { readPackageScripts } from "../package-scripts.ts";
import { type AgentReport, superviseAgent } from "../supervise.ts";
import { clip, storable } from "../text.ts";
import type { Workspace } from "../workspaces.ts";
import { type JobContext, type Outcome, succeeded } from "./context.ts";
import { bringIssueFiles, removeIssueFiles } from "./issue-files.ts";

const MAX_SUMMARY = 50_000;
/** A server that refuses a large proposal gets the same one with fewer diffs in it. */
export const SMALL_PROPOSAL_BYTES = 1024 * 1024;

const OUTCOME_REQUEST = `
## Closing line

End your final message with one of these two lines, on its own:
Outcome: solved
Outcome: not solved
`;

/** What the agent said about its own work, in the line it was asked for. Null when it did not say. */
export function readClaim(summary: string | null): boolean | null {
  const lines = [...(summary ?? "").matchAll(/^[\s*_>#-]*outcome[\s*_]*:[\s*_]*(not solved|solved)\b/gim)];
  const last = lines.at(-1)?.[1]?.toLowerCase();
  return last === undefined ? null : last === "solved";
}

const paused = (detail: string | null = null): Outcome => ({
  outcome: "paused",
  failureReason: null,
  failureDetail: detail,
  mergeSha: null,
});

export async function execute(job: RunnerExecuteJob, context: JobContext): Promise<Outcome> {
  const { control, events, workspaces } = context;
  const label = AGENT_KIND_LABEL[job.agent.kind];
  // HELIX was told which agents may work here. This machine does not rely on that.
  if (context.allowedAgents && !context.allowedAgents.includes(job.agent.kind))
    throw new JobFailure(
      "agent_missing",
      `${label} may not work on this runner. It was started without it in --agents.`,
    );
  // Looked up first, because a clone takes long and would be for nothing.
  const program = await findAgent(job.agent.kind, job.agent.command, context.env, process.cwd());
  if (!program) {
    const wanted = job.agent.kind === "command" ? `The command "${job.agent.command[0] ?? ""}"` : label;
    throw new JobFailure(
      "agent_missing",
      `${wanted} was not found on this runner. ${adapters[job.agent.kind].install}`,
    );
  }

  events.emit({
    kind: "state",
    title: `Preparing ${job.repository.name}`,
    activity: `Preparing ${job.repository.name}`,
  });
  const repository = await workspaces.open(job.repository, job.credentials.gitToken, control.signal);
  let keep: "everything" | "commits" | "nothing" = "nothing";
  let ready: Workspace | null = null;
  let proposed: string | null = null;
  context.afterwards(async () => {
    // HELIX does not know how this ended, so it hands the run out again, and most likely to this runner, which then
    // carries on where the agent was.
    if (keep === "nothing" && !context.isReported) keep = "everything";
    if (keep === "nothing") {
      const heard = [job.resume?.headSha, job.resume?.baseSha, ready?.baseSha, proposed];
      const isUnwanted = ready !== null && control.haltReason === "cancel";
      await workspaces.discardExecution(repository.detached(), job, isUnwanted ? "any" : heard);
    }
    if (keep === "commits") await workspaces.retire(job.executionId);
  });
  const workspace = await workspaces.forExecution(repository, job);
  ready = workspace;
  const { headSha: earlier = null } = job.resume ?? {};
  if (earlier && !(await repository.commit(earlier)))
    events.emit({
      kind: "log",
      level: "warn",
      title: `The earlier commit ${earlier.slice(0, 10)} is not on this machine, so the agent starts from the base branch`,
    });
  // Known already when the run was paused before: its copy then holds work that this attempt has to look after.
  let before: Map<string, string> | null = workspace.leftovers;
  try {
    await context.api.started(workspace.baseSha);
  } catch (error) {
    throw await withKeptWork(error);
  }
  events.emit({
    kind: "state",
    title: `Working on ${job.headBranch}, from ${workspace.baseSha.slice(0, 10)}`,
    data: { headBranch: job.headBranch, baseSha: workspace.baseSha },
  });

  // Closing the runner while the agent works pauses the run, because its session and edits are still good.
  const isPaused = () =>
    control.haltReason === "shutdown" || (control.haltReason === null && control.pauseSignal.aborted);
  const pause = (): Outcome => {
    keep = "everything";
    return paused(
      control.haltReason === "shutdown" ? "The runner was stopped. The run goes on once it is back." : null,
    );
  };
  const working = AbortSignal.any([control.signal, control.pauseSignal]);
  const checks: CheckContext = {
    cwd: workspace.path,
    env: context.env,
    timeoutMinutes: job.repository.config.commandTimeoutMinutes,
    minuteMs: context.minuteMs,
    signal: working,
    events,
    redactor: context.redactor,
  };

  let report: AgentReport;
  try {
    // A pause can arrive while the repository is still being fetched.
    working.throwIfAborted();
    before ??= await prepare(job, context, repository, workspace, checks);
    const missing = await bringIssueFiles(job, context, workspace);
    try {
      report = await runAgent(job, context, workspace, program, missing, working);
    } finally {
      // The checks look at the change alone. A linter would stumble over a customer's file.
      if (job.files.length > 0) await removeIssueFiles(workspace);
    }
  } catch (error) {
    if (isPaused()) return pause();
    throw await withKeptWork(error);
  }
  if (isPaused()) return pause();
  control.signal.throwIfAborted();
  if (report.failure) {
    const { reason, detail } = report.failure;
    const kept = job.permissions.editFiles ? await keepUnfinished(reason !== "policy_violation") : null;
    throw new JobFailure(reason, kept ? withSentence(detail, kept) : detail);
  }

  // Until the commits are on the branch, the folder is the only place that has the work.
  if (job.permissions.editFiles) keep = "everything";
  const headSha = job.permissions.editFiles
    ? await commitWork(job, context, workspace, before)
    : await discardWork(context, workspace, before);
  if (headSha !== workspace.startSha) await workspaces.collect(repository, workspace.git, headSha, job.headBranch);
  // Set before HELIX hears of the commits: whoever stops the run now can still review them.
  keep = "commits";
  // From here on the repository is read, not the copy the agent could have tampered with.
  const files = await propose(job, context, { ...workspace, git: repository }, headSha, report);
  proposed = headSha;
  // Without a change there is nothing to keep or check. Whether that is a failure is for the API to say.
  if (files.length === 0) {
    keep = "nothing";
    return succeeded();
  }
  await check(job, context, { ...checks, signal: control.signal }, headSha);
  return succeeded();

  /** For a failure that says nothing about the work, such as HELIX not answering: the work outlives it. */
  async function withKeptWork(error: unknown): Promise<unknown> {
    const kept = control.haltReason === null && job.permissions.editFiles ? await keepUnfinished(true) : null;
    if (!kept) return error;
    if (!(error instanceof JobFailure)) context.log.error(String(error));
    return new JobFailure(
      error instanceof JobFailure ? error.reason : "internal",
      withSentence(explainFailure(error), kept),
    );
  }

  /**
   * The work of a run that was stopped is paid for, so it stays on the branch, and HELIX hears of it unless nobody may
   * go on from it. That includes what an earlier attempt saved on the branch without HELIX knowing. Null when there is
   * nothing that HELIX has not heard of.
   */
  async function keepUnfinished(isUsable: boolean): Promise<string | null> {
    try {
      const sha = before ? await commitWork(job, context, workspace, before) : workspace.startSha;
      if (sha === workspace.baseSha || sha === job.resume?.headSha) return null;
      if (sha !== workspace.startSha) await workspaces.collect(repository, workspace.git, sha, job.headBranch);
      keep = "commits";
      context.log.info(`The unfinished work is commit ${sha} on ${job.headBranch} in ${repository.cwd}`);
      if (isUsable) context.unfinished = await describeWork(sha);
      const where = job.repository.provider === "local" ? `in ${job.repository.location}` : "on this runner";
      return `What it had changed until then is on the branch ${job.headBranch} ${where}, unchecked.`;
    } catch (error) {
      control.signal.throwIfAborted();
      context.log.warn(`The unfinished work could not be put on its branch, so its folder stays: ${String(error)}`);
      keep = "everything";
      return null;
    }
  }

  /** Read from the repository, like a proposal. Null when it cannot be shown, which must not hide why the run ended. */
  async function describeWork(headSha: string): Promise<RunnerWork | null> {
    try {
      const { commits, files } = await readWork(job, context, repository, workspace.baseSha, headSha);
      return commits.length > 500 || files.length > 5000 ? null : { headSha, commits, files };
    } catch (error) {
      control.signal.throwIfAborted();
      context.log.warn(`The unfinished work could not be read: ${String(error)}`);
      return null;
    }
  }
}

const withSentence = (text: string, more: string) =>
  `${/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`} ${more}`;

/** Installs dependencies before the agent starts, since it may not have the network it would need to do so itself. */
async function prepare(
  job: RunnerExecuteJob,
  context: JobContext,
  repository: Git,
  workspace: Workspace,
  checks: CheckContext,
): Promise<Map<string, string>> {
  const setup = configuredChecks(job.repository.config).find((check) => check.kind === "setup");
  if (setup && job.permissions.runCommands) {
    const result = await runCheck(setup, checks);
    if (result.status !== "passed")
      throw new JobFailure(
        "setup_failed",
        `The setup command failed: ${setup.command}\n${(result.output ?? "").slice(-3000)}`,
      );
  }
  const leftovers = await snapshot(workspace.git);
  await context.workspaces.saveRecord(repository, job, workspace.startSha, leftovers);
  return leftovers;
}

function composePrompt(job: RunnerExecuteJob, workspace: Workspace, missing: string[], resumed: boolean): string {
  const asks = job.permissions.editFiles && !job.prompt.includes("Outcome: solved");
  const lost =
    missing.length > 0
      ? `\n## Files that did not arrive\n\nThe brief speaks of these, but they could not be fetched, so you do not have them:\n${missing.map((path) => `- ${path}`).join("\n")}\n`
      : "";
  const { path } = workspace;
  const earlier = job.resume?.headSha;
  // The brief was written before anybody could know.
  const isMissing = earlier && earlier !== workspace.baseSha && workspace.carriesOver === "nothing";
  const missingWork = isMissing
    ? `The commits of the earlier run are not on this machine. The working copy ${path} starts from the base branch and has nothing of that work, whatever the brief below says about it, so what is still needed of it has to be done again.\n\n`
    : "";
  const prompt = `${missingWork}${job.prompt.trimEnd()}\n${lost}${asks ? OUTCOME_REQUEST : ""}`;
  if (!resumed) {
    if (!job.resume || workspace.carriesOver === "nothing") return prompt;
    const what =
      workspace.carriesOver === "everything"
        ? "It has everything that was changed in this run so far, committed or not"
        : "It has what was committed earlier, and nothing that was not";
    return `HELIX is continuing work that was started before, but you do not have the earlier session. The working copy is ${path}. ${what}. Look at what is there, then carry on.\n\n${prompt}`;
  }
  const state = {
    everything: `The working copy is ${path}, with everything you did so far. Carry on from there.`,
    commits: `The working copy ${path} is new. It has what was committed earlier, and nothing that was not. Look at what is there, then carry on.`,
    nothing: `The working copy ${path} is new and has none of your earlier changes, so what is still needed of them has to be done again.${job.resume?.baseSha ? "" : ` It starts from ${job.baseBranch} as it is now, which may have changed since.`}`,
  }[workspace.carriesOver];
  return `HELIX is continuing this session. ${state} The brief below replaces the earlier one.\n\n${prompt}`;
}

/**
 * Codex's sandbox changes the permissions of everything in the temporary folder before its first command. The one of
 * this machine can hold so many files that the agent never gets to work, and it is not the agent's to change.
 */
async function ownTemporaryFolder(privateDir: string): Promise<Record<string, string>> {
  if (process.platform !== "win32") return {};
  const path = join(privateDir, "tmp");
  await mkdir(path, { recursive: true });
  return { TEMP: path, TMP: path };
}

async function runAgent(
  job: RunnerExecuteJob,
  context: JobContext,
  workspace: Workspace,
  program: Launch["program"],
  missing: string[],
  signal: AbortSignal,
): Promise<AgentReport> {
  const { events, workspaces, log } = context;
  const adapter = adapters[job.agent.kind];
  const label = AGENT_KIND_LABEL[job.agent.kind];
  const wanted = job.resume?.sessionRef ?? null;
  const sessionRef = wanted && adapter.resumes && (await workspaces.knowsSession(wanted)) ? wanted : null;
  if (wanted && !sessionRef)
    events.emit({
      kind: "log",
      title: `${
        adapter.resumes
          ? "The earlier session is not on this machine, so the agent"
          : "This agent cannot continue an earlier session, so it"
      } starts a new one${workspace.carriesOver === "nothing" ? "" : " on the existing work"}`,
    });
  const { mcpToken } = job.credentials;

  return workspaces.withPrivateFolder(job.jobId, async (privateDir) => {
    const temporary = await ownTemporaryFolder(privateDir);
    const launch = await adapter.launch({
      program,
      workdir: workspace.path,
      privateDir,
      prompt: composePrompt(job, workspace, missing, sessionRef !== null),
      model: job.agent.model,
      command: job.agent.command,
      permissions: job.permissions,
      limits: job.limits,
      sessionRef,
      // The address this runner reaches HELIX at. The one people use may lead nowhere from here.
      mcp: mcpToken ? { url: `${context.url}/mcp`, token: mcpToken } : null,
      env: { ...agentEnv(context.env, job.agent.kind), ...temporary, ...agentGitEnv() },
    });
    const { enforced } = launch;
    const notes = [...launch.notes];
    if (!job.permissions.network && job.permissions.runCommands && configuredChecks(job.repository.config).length > 0)
      notes.push("The repository's checks run on the changed code afterwards, as you and with the network");
    const advisory = [
      ...launch.advisory,
      "No pushing: HELIX blocks git push to other machines, and the agent gets no git credentials from HELIX",
    ];
    events.emit({
      kind: "state",
      title: sessionRef ? `${label} continues its session` : `${label} started`,
      detail: [
        `Enforced by the agent's own tool:\n${enforced.map((line) => `- ${line}`).join("\n") || "- Nothing"}`,
        `Told to the agent, not enforced by its tool:\n${advisory.map((line) => `- ${line}`).join("\n")}`,
        notes.length > 0 ? `Good to know:\n${notes.map((line) => `- ${line}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      data: { enforced, advisory, notes },
      activity: `${label} is working`,
    });
    return superviseAgent({
      launch,
      parser: adapter.parser(workspace.path),
      mustReport: adapter.mustReport,
      name: label,
      workdir: workspace.path,
      limits: job.limits,
      whole: job.whole,
      minuteMs: context.minuteMs,
      signal,
      events,
      onUsage: (usage) => {
        context.usage = usage;
      },
      onSession: (id) => {
        workspaces
          .rememberSession(id)
          .catch((error: unknown) => log.warn(`The session could not be noted: ${String(error)}`));
      },
    });
  });
}

/** Commits what the agent left uncommitted, and makes sure the head branch points at its work. */
async function commitWork(
  job: RunnerExecuteJob,
  context: JobContext,
  workspace: Workspace,
  before: Map<string, string>,
): Promise<string> {
  const { git } = workspace;
  // The commit ends up on GitHub, where a title written by a customer could close other people's issues.
  const message = `${job.issueIdentifier}: ${inert(clip(job.issueTitle, 200))}`;
  const { headSha, problem, failure } = await commitChanges(git, before, message);
  if (problem)
    context.events.emit({
      kind: "error",
      level: "warn",
      title: "Some files could not be committed",
      detail: problem,
    });
  if (failure)
    throw new JobFailure(
      "internal",
      `The agent's changes could not be committed. They are still in ${workspace.path} on this runner. ${failure}`,
    );
  // The agent may have switched to a branch of its own. The one HELIX announced is the one people look for.
  const current = await git.exec(["symbolic-ref", "--quiet", "HEAD"]);
  if (current.stdout.trim() !== `refs/heads/${job.headBranch}`) {
    await git.raw(["checkout", "--quiet", "--detach"]);
    await git.raw(["update-ref", `refs/heads/${job.headBranch}`, headSha]);
  }
  if (headSha !== workspace.baseSha)
    context.events.emit({ kind: "state", title: `Committed the work as ${headSha.slice(0, 10)}`, data: { headSha } });
  return headSha;
}

/** For a run that was only allowed to look. Files a command wrote along the way are dropped, edits end the run. */
async function discardWork(context: JobContext, workspace: Workspace, before: Map<string, string>): Promise<string> {
  const { git, startSha } = workspace;
  const headSha = await git.text("rev-parse", "HEAD");
  const paths = await changedSince(git, before);
  const tracked = new Set((await git.raw(["ls-files", "-z"])).split("\0"));
  const edited = paths.filter((path) => tracked.has(path));
  if (edited.length > 0 || headSha !== startSha)
    throw new JobFailure(
      "policy_violation",
      `This run was not allowed to change files, but the agent changed ${edited.slice(0, 20).join(", ") || "and committed some"}. The changes were discarded.`,
    );
  if (paths.length > 0)
    context.events.emit({
      kind: "log",
      title: `Discarded ${paths.length} new files, because this run may not change anything`,
      detail: paths.slice(0, 100).join("\n"),
    });
  return headSha;
}

async function readWork(job: RunnerExecuteJob, { redactor }: JobContext, git: Git, from: string, headSha: string) {
  const scope = { allowedPaths: job.permissions.allowedPaths, protectedPaths: job.repository.config.protectedPaths };
  return {
    commits: await listCommits(git, from, headSha, redactor),
    files: await changedFiles(git, from, headSha, scope, redactor),
  };
}

async function propose(
  job: RunnerExecuteJob,
  context: JobContext,
  { git, baseSha, startSha }: Workspace,
  headSha: string,
  report: AgentReport,
): Promise<ChangedFile[]> {
  const { redactor, events } = context;
  // A run that may only look is not answerable for the commits it was started on.
  const from = job.permissions.editFiles ? baseSha : startSha;
  const { commits, files } = await readWork(job, context, git, from, headSha);
  const outside = files.filter((file) => file.outOfScope).map((file) => file.path);
  if (outside.length > 0)
    events.emit({
      kind: "log",
      level: "warn",
      title: `${outside.length} changed ${outside.length === 1 ? "file is" : "files are"} outside the allowed paths`,
      detail: outside.slice(0, 100).join("\n"),
    });
  await events.flush();
  // The server can do without, and then says less. That must not cost the run its proposal.
  const packageScripts = await readPackageScripts(git, from, headSha, files, redactor).catch((error: unknown) => {
    context.control.signal.throwIfAborted();
    context.log.warn(`The scripts of package.json could not be read: ${String(error)}`);
    return undefined;
  });
  const summary = report.summary === null ? null : clip(storable(redactor.text(report.summary)), MAX_SUMMARY);
  const body = {
    headSha,
    commits,
    agentSummary: summary,
    agentClaimsSuccess: readClaim(report.summary),
    repeatedActions: report.repeatedActions,
    usage: report.usage,
    ...(packageScripts ? { packageScripts } : {}),
  };
  try {
    await context.api.proposal({ ...body, files });
  } catch (error) {
    if (!(error instanceof ApiFailure && error.status === 413)) throw error;
    events.emit({
      kind: "log",
      level: "warn",
      title: "The change is too large to send whole, so the largest diffs are left out",
    });
    await context.api.proposal({ ...body, files: withinBudget(files, SMALL_PROPOSAL_BYTES) });
  }
  return files;
}

/** HELIX's own word on the change: the repository's commands, in the agent's working copy. */
async function check(job: RunnerExecuteJob, context: JobContext, checks: CheckContext, headSha: string): Promise<void> {
  const configured = configuredChecks(job.repository.config);
  // They run what the agent wrote, so an agent that may not run commands could have them run here.
  if (!job.permissions.runCommands) {
    const results = configured.map((one) => skipped(one, "Not run, because this run may not run commands."));
    return context.api.checks({ headSha, phase: "finished", checks: results, summary: summarize(results) });
  }
  if (configured.length > 0)
    await context.api.checks({
      headSha,
      phase: "started",
      checks: configured.map(pendingResult),
      summary: "Running the repository's checks.",
    });
  const results = await runChecks(configured, checks);
  await context.events.flush();
  await context.api.checks({ headSha, phase: "finished", checks: results, summary: summarize(results) });
}
