import {
  type Actor,
  AGENT_KIND_LABEL,
  type AgentPermissions,
  type Commit,
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  EXECUTION_FLAG_LABEL,
  type ExecutionFlag,
  type ExecutionUsage,
  excerpt,
  type FailureReason,
  type ReviewDecision,
} from "@helix/contracts";
import { NO_FILES } from "../../services/agent-files.ts";
import { composePrompt, type PreviousRun, type Reproduction } from "../../services/agent-prompt.ts";
import { classifyFiles, computeFlags } from "../../services/diff-flags.ts";
import { judgeChecks } from "../../services/evidence.ts";
import { runLogId, runLogText } from "../../services/run-log.ts";
import { ISSUE_COMMENTS, RUN_COMMENTS } from "./conversations.ts";
import { newLineNumber, toChangedFile } from "./patch.ts";
import { AGENTS, type AgentKey, PROJECTS } from "./people.ts";
import type { Row } from "./rows.ts";
import { createRecorder, HELIX, type Recorder } from "./run-recorder.ts";
import type { RunSeed } from "./run-seed.ts";
import { PAST_RUNS } from "./runs-past.ts";
import { RECENT_RUNS } from "./runs-recent.ts";
import {
  addActivity,
  addAudit,
  addComment,
  addToSearch,
  ago,
  type DemoIssue,
  type DemoRun,
  issueOf,
  later,
  MINUTE,
  touch,
  type World,
} from "./world.ts";

const HOUR = 60 * MINUTE;
const BASE_BRANCH = "main";
const COMMIT_AUTHOR = "HELIX Agent";
const IN_CLEAN_CHECKOUT = "in a clean checkout";

/** Stores every run in the order it was started, with all that HELIX records along the way. */
export function addRuns(world: World): void {
  const seeds = [...PAST_RUNS, ...RECENT_RUNS].sort((a, b) => b.age - a.age);
  for (const [i, seed] of seeds.entries()) {
    const run = dispatch(world, seed, i + 1);
    const recorder = createRecorder(world, run);
    const { row, issue } = run;
    recorder.record(
      "execution.dispatched",
      { agentId: row.agentId, agent: world.agents[seed.agent].name },
      row.createdBy,
    );
    recorder.audit(row.createdBy, "execution.dispatched", {
      issue: issue.row.identifier,
      agent: world.agents[seed.agent].name,
      repository: PROJECTS[issue.seed.project].repository,
      environment: row.environment,
      permissions: row.permissions,
      limits: row.limits,
    });
    // Each phase says whether the run went on after it.
    [prepare, work, report, check, review, deliver].every((phase) => phase(world, run, recorder));

    row.updatedAt = recorder.now();
    addToSearch(world, recorder.now(), {
      type: "execution",
      id: row.id,
      title: `Run ${row.number} ${issue.row.identifier} ${issue.row.title}`,
      body: [row.instructions, row.agentSummary, row.failureDetail].filter(Boolean).join("\n\n"),
      parent: { type: "issue", id: issue.row.id },
    });
    const events = world.rows.executionEvents.filter(({ executionId }) => executionId === row.id).reverse();
    if (row.finishedAt)
      addToSearch(world, recorder.now(), {
        type: "execution",
        id: runLogId(row.id),
        title: "",
        body: runLogText(events),
        parent: { type: "execution", id: row.id },
      });
  }
}

/* ───────────── Phases ───────────── */

function dispatch(world: World, seed: RunSeed, number: number): DemoRun {
  const { random, workspaceId } = world;
  const issue = issueOf(world, seed.issue);
  const { repository, config } = PROJECTS[issue.seed.project];
  const { kind, limits, instructions: agentInstructions } = AGENTS[seed.agent];
  const createdAt = ago(world, seed.age);
  const environment = seed.cloud ? "cloud" : "local";
  const permissions = permissionsOf(seed);
  const instructions = seed.instructions ?? "";
  // A run that was approved is done with. Only what did not work out is followed up.
  const latest = issue.runs.at(-1);
  const previous = latest && latest.row.review !== "approved" ? latest : null;
  const row: DemoRun["row"] = {
    id: random.id("execution", createdAt),
    workspaceId,
    number,
    issueId: issue.row.id,
    projectId: issue.projectId,
    repositoryId: world.projects[issue.seed.project].repositoryId,
    agentId: world.agents[seed.agent].id,
    environment,
    state: "queued",
    currentActivity: `Waiting for a ${environment} runner with ${AGENT_KIND_LABEL[kind]}. None was online when this was queued`,
    instructions,
    permissions,
    limits,
    baseBranch: BASE_BRANCH,
    headBranch: branchName(issue, number),
    usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: null, toolCalls: 0 },
    previousExecutionId: previous?.row.id ?? null,
    createdBy: world.people[seed.by],
    createdAt,
  };
  row.prompt = composePrompt(
    {
      issue: { ...issue.row, description: issue.row.description ?? "", severity: issue.row.severity ?? null },
      repository: { name: repository, config },
      baseBranch: BASE_BRANCH,
      agentInstructions,
      instructions,
      permissions,
      limits,
      reproduction: reproductionAt(world, issue, createdAt),
      previous: previous && describePrevious(previous, seed.follows === true),
    },
    random.hex(24),
  );
  const run: DemoRun = { seed, issue, row, previous, files: [], readyAt: null };
  issue.runs.push(run);
  issue.row.latestExecutionId = row.id;
  touch(issue, createdAt);
  world.rows.executions.push(row);
  return run;
}

type Phase = (world: World, run: DemoRun, recorder: Recorder) => boolean;

const prepare: Phase = (world, { seed, issue, row, previous }, recorder) => {
  const { outcome } = seed;
  if (outcome.end === "queued") {
    recorder.queueJob();
    return false;
  }
  const runner = world.runners[row.environment];
  const { repository } = PROJECTS[issue.seed.project];
  recorder.pass(4, 25);
  row.runnerId = runner.id;
  recorder.emit("state", `Preparing ${repository}`);
  if (outcome.end === "preparing") {
    recorder.leaveActive("preparing", `Preparing the repository on ${runner.name}`);
    return false;
  }
  recorder.pass(3, 12);
  row.baseSha = (seed.follows && previous?.row.baseSha) || world.random.hex(40);
  row.startedAt = recorder.now();
  recorder.record("execution.started", {}, world.agents[seed.agent]);
  recorder.emit("state", `Working on ${row.headBranch}, from ${row.baseSha.slice(0, 10)}`, {
    data: { headBranch: row.headBranch, baseSha: row.baseSha },
  });
  if (outcome.end === "failed" && outcome.reason === "setup_failed") {
    const [, ...output] = outcome.detail.split("\n");
    recorder.runChecks(["setup"], "", { kind: "setup", output: output.join("\n") });
    recorder.fail(outcome.reason, outcome.detail);
    return false;
  }
  recorder.runChecks(["setup"]);
  return true;
};

const work: Phase = (world, run, recorder) => {
  const { seed, row, previous } = run;
  const { outcome } = seed;
  const label = AGENT_KIND_LABEL[AGENTS[seed.agent].kind];
  const resumes = seed.follows && previous?.seed.agent === seed.agent;
  row.sessionRef = resumes ? previous.row.sessionRef : sessionId(world.random.hex(32));
  recorder.emit("state", `${label} ${resumes ? "continues its session" : "started"}`, rulesFor(seed));
  playSteps(world, run, recorder);

  switch (outcome.end) {
    case "running":
      recorder.leaveActive("running", `${label} is working`);
      return false;
    case "paused":
    case "canceled": {
      recorder.pass(5, 60);
      const paused = outcome.end === "paused";
      Object.assign(row, { state: outcome.end, currentActivity: null, finishedAt: paused ? null : recorder.now() });
      recorder.audit(row.createdBy, paused ? "execution.pause" : "execution.cancel", { state: "running" });
      recorder.emit("state", paused ? "Paused" : "Canceled");
      if (!paused) recorder.record("execution.canceled");
      return false;
    }
    case "failed":
      if (outcome.reason === "no_changes") return true;
      recorder.pass(5, 40);
      if (outcome.reason === "budget_exceeded") reportUsage(world, run, recorder);
      recorder.fail(outcome.reason, outcome.detail);
      return false;
    default:
      return true;
  }
};

/** The agent says what it did. HELIX keeps that as a claim, next to the changes it found itself. */
const report: Phase = (world, run, recorder) => {
  const { random } = world;
  const { seed, issue, row, previous } = run;
  const { config } = PROJECTS[issue.seed.project];
  const agent = world.agents[seed.agent];
  const solved = seed.solved !== false;
  row.agentSummary = `${seed.summary}\n\nOutcome: ${solved ? "solved" : "not solved"}`;
  recorder.pass(5, 40);
  recorder.emit("message", ...messageOf(row.agentSummary));
  row.usage = reportUsage(world, run, recorder);

  const scope = { permissions: row.permissions, protectedPaths: config.protectedPaths };
  run.files = classifyFiles(
    (seed.files ?? []).map((file) => toChangedFile(file, random)),
    scope,
  );
  const { files } = run;
  if (files.length > 0) {
    recorder.pass(1, 4);
    const headSha = random.hex(40);
    recorder.emit("state", `Committed the work as ${headSha.slice(0, 10)}`, { data: { headSha } });
    const commit: Commit = {
      sha: headSha,
      message: `${issue.row.identifier}: ${issue.row.title}`,
      author: COMMIT_AUTHOR,
      committedAt: recorder.now().toISOString(),
    };
    Object.assign(row, {
      headSha,
      commits: seed.follows ? [...(previous?.row.commits ?? []), commit] : [commit],
      filesChanged: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      flags: computeFlags({ files, config, repeatedActions: false }),
    });
    storeChanges(world, run, recorder.now());
  } else row.headSha = row.baseSha;

  const said = `${agent.name} says it ${solved ? "succeeded" : "did not succeed"}.`;
  const summary = `${said} ${excerpt(row.agentSummary, 500)}`;
  recorder.prove("agent_report", solved ? "passed" : "failed", "agent", agent, summary);
  if (files.length === 0) recorder.fail("no_changes", null);
  return files.length > 0;
};

/** HELIX runs the repository's commands itself: in the agent's working copy, then in a clean checkout. */
const check: Phase = (world, run, recorder) => {
  const { seed, issue, row, files } = run;
  const { id, name } = world.runners[row.environment];
  const runner: Actor = { type: "integration", id, name };
  const failing = seed.testsFailed ? { kind: "test" as const, output: seed.testsFailed } : undefined;

  const first = recorder.now();
  const checks = recorder.runChecks(undefined, "", failing);
  const judged = judgeChecks(checks);
  recorder.prove("automated_tests", judged.status, "runner", runner, judged.summary, { checks, startedAt: first });
  recorder.pass(1, 5);

  const second = recorder.now();
  if (seed.outcome.end === "verifying") {
    const pending = recorder.pendingChecks();
    if (pending[0]) recorder.startCheck(pending[0], IN_CLEAN_CHECKOUT);
    const running = `Running the checks ${IN_CLEAN_CHECKOUT}`;
    recorder.prove("independent", "running", "runner", runner, `${running}.`, { checks: pending });
    recorder.leaveActive("verifying", running);
    return false;
  }
  if (seed.notVerified) {
    const lost = "The runner stopped responding.";
    for (const attempt of [2, 3]) {
      recorder.pass(62, 80);
      recorder.emit("state", lost, { level: "warn", detail: `Trying again, attempt ${attempt} of 3` });
    }
    recorder.pass(62, 80);
    const summary = `The checks did not run to the end ${IN_CLEAN_CHECKOUT}. ${lost}`;
    recorder.prove("independent", "skipped", "runner", HELIX, summary, { startedAt: second });
  } else {
    let clean = recorder.runChecks(undefined, IN_CLEAN_CHECKOUT, failing);
    if (failing) {
      // Whether the tests failed before the change as well. Here they did not, so the change is to blame.
      recorder.runChecks(["setup", failing.kind], "on the base commit");
      clean = clean.map((result) => (result.status === "failed" ? { ...result, baseline: "passed" } : result));
    }
    const { status, summary } = judgeChecks(clean);
    recorder.prove("independent", status, "runner", runner, summary, { checks: clean, startedAt: second });
  }

  const status = (level: "automated_tests" | "independent") => row.evidence?.[level] ?? "not run";
  const proven = status("automated_tests") === "passed" && status("independent") === "passed";
  if (seed.solved !== false && !proven) row.flags = [...(row.flags ?? []), "claims_unverified"];
  run.readyAt = recorder.now();
  Object.assign(row, { state: "ready", currentActivity: null, finishedAt: run.readyAt });
  recorder.emit("state", "Ready for review", { level: "success" });
  recorder.record("execution.ready", { filesChanged: files.length });
  const results = (["automated_tests", "independent"] as const).map(
    (level) => `${EVIDENCE_LABEL[level]}: ${status(level)}.`,
  );
  const changed = `${world.agents[seed.agent].name} changed ${files.length} ${files.length === 1 ? "file" : "files"}.`;
  recorder.notify("execution_ready", `${issue.row.identifier} is ready for review`, [changed, ...results].join(" "));
  return true;
};

const REVIEWED = { approved: "Approved", rejected: "Rejected", changes_requested: "Changes requested" } as const;

const review: Phase = (world, run, recorder) => {
  const { seed, issue, row } = run;
  const { outcome } = seed;
  if (!("by" in outcome)) return false;
  const reviewer = world.people[outcome.by];
  const decision: ReviewDecision = outcome.end === "merged" ? "approved" : outcome.end;
  const approved = decision === "approved";
  const { note = "" } = outcome;
  const { headSha } = row;
  recorder.jumpTo("hours" in outcome ? later(recorder.now(), outcome.hours * HOUR) : towardsResolution(run, 0.45));

  const verdict = `${REVIEWED[decision]} by ${reviewer.name}`;
  const summary = note ? `${verdict}: ${note}` : `${verdict}.`;
  recorder.prove("human_approval", approved ? "passed" : "failed", "user", reviewer, summary);
  const reviewedAt = recorder.now();
  Object.assign(row, { state: "completed", review: decision, reviewedBy: reviewer.id, reviewedAt });
  recorder.emit("review", verdict, {
    level: approved ? "success" : "warn",
    detail: note || null,
    data: { decision, headSha },
  });
  recorder.record("execution.reviewed", { decision, note, headSha }, reviewer);
  recorder.audit(reviewer, "execution.reviewed", { decision, headSha, overrodeFailingChecks: false, checks: null });
  const title = `${issue.row.identifier}: ${REVIEWED[decision].toLowerCase()} by ${reviewer.name}`;
  recorder.notify("status", title, note.slice(0, 300), reviewer);
  return approved;
};

/** The branch, the pull request, and for most of them the merge and what people saw afterwards. */
const deliver: Phase = (world, run, recorder) => {
  const { row, seed } = run;
  const { outcome } = seed;
  const { headSha, headBranch } = row;
  recorder.pass(8, 40);
  recorder.emit("state", `${headBranch} is in the local repository`, {
    level: "success",
    data: { headSha, headBranch },
  });
  recorder.record("execution.branch_pushed", { branch: headBranch });
  recorder.pass(0.1, 0.4);
  const pullRequest = openPullRequest(world, run, recorder.now(), outcome.end === "approved" && outcome.draft === true);
  if (outcome.end !== "merged") return false;

  const by = world.people[outcome.by];
  const target = { type: "pull_request", id: pullRequest.id } as const;
  recorder.jumpTo(towardsResolution(run, 0.85));
  addAudit(world, recorder.now(), by, "pull_request.merge_requested", target, { headSha, method: "squash" });
  recorder.pass(4, 20);
  const mergeSha = world.random.hex(40);
  recorder.emit("state", `Merged ${headBranch} into ${BASE_BRANCH}`, {
    level: "success",
    data: { mergeSha, baseBranch: BASE_BRANCH },
  });
  const mergedAt = recorder.now();
  Object.assign(pullRequest, { state: "merged", mergeSha, mergedAt, updatedAt: mergedAt });
  recordOnPullRequest(world, mergedAt, pullRequest, "pull_request.merged", { mergeSha });

  const vouch = (level: "deployment" | "confirmed_resolution", person: Actor, summary: string) => {
    recorder.prove(level, "passed", "user", person, summary);
    recorder.audit(person, "execution.evidence", { level, status: "passed", summary });
    const verb = level === "deployment" ? "execution.deployed" : "execution.resolution_confirmed";
    recorder.record(verb, { status: "passed", summary }, person);
  };
  if (outcome.deployed) {
    recorder.jumpTo(towardsResolution(run, 0.93));
    vouch("deployment", by, "Released to production.");
  }
  if (outcome.confirmedBy) {
    recorder.jumpTo(later(towardsResolution(run, 1), world.random.between(3, 20) * HOUR));
    vouch("confirmed_resolution", world.people[outcome.confirmedBy], "Tried it in production. The problem is gone.");
  }
  return true;
};

/** A moment between the end of a run and the time its issue was resolved. */
function towardsResolution({ issue, readyAt, seed }: DemoRun, share: number): Date {
  const settledAt = readyAt && issue.settledAt.find((time) => time > readyAt);
  if (!settledAt) throw new Error(`${seed.issue} was not resolved after its run was merged`);
  return later(readyAt, share * (settledAt.getTime() - readyAt.getTime()));
}

/* ───────────── What the agent does ───────────── */

/** What each agent calls its tools. Codex reads and searches through its shell. */
const TOOLS: Record<AgentKey, { read: string; search: string; edit: string; run: string }> = {
  claude: { read: "Read", search: "Grep", edit: "Edit", run: "Bash" },
  codex: { read: "shell", search: "shell", edit: "edit", run: "shell" },
  cursor: { read: "read", search: "grep", edit: "edit", run: "shell" },
};

function playSteps({ random }: World, { seed, row }: DemoRun, recorder: Recorder): void {
  const secondsEach = (seed.minutes * 60) / Math.max(1, seed.steps.length);
  for (const [action, text, exitCode = 0, output = null] of seed.steps) {
    recorder.pass(secondsEach * 0.5, secondsEach * 1.3);
    if (action === "say") {
      recorder.emit("message", ...messageOf(text));
      continue;
    }
    row.usage.toolCalls++;
    const callId = `call_${random.hex(24)}`;
    const tool = TOOLS[seed.agent][action];
    const throughShell = action === "run" || (seed.agent === "codex" && action !== "edit");
    if (!throughShell) {
      recorder.emit("tool", `${tool} ${text}`, { data: { callId, tool, target: text, phase: "started" } });
      if (action === "edit") recorder.emit("file", `Edited ${text}`, { data: { path: text } });
      continue;
    }
    const target =
      action === "read" ? `sed -n '1,220p' ${text}` : action === "search" ? `rg -n ${JSON.stringify(text)}` : text;
    const ok = exitCode === 0;
    const durationMs = Math.round(action === "run" ? random.between(3_000, 28_000) : random.between(40, 220));
    recorder.emit("command", `${tool} ${target}`, {
      level: ok ? "info" : "warn",
      detail: output,
      // Claude Code reports a code only for commands that fail.
      data: {
        callId,
        tool,
        target,
        phase: "finished",
        ok,
        durationMs,
        exitCode: ok && seed.agent === "claude" ? null : exitCode,
      },
    });
  }
}

/** A message shows its first line, and the whole text when there is more. */
function messageOf(text: string): [title: string, more: { detail: string | null }] {
  const [title = ""] = text.split("\n");
  return [title, { detail: title === text ? null : text }];
}

const sessionId = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

/** Only Claude Code reports what a run cost. */
function reportUsage({ random }: World, { seed, row }: DemoRun, recorder: Recorder): ExecutionUsage {
  const { agent, minutes, outcome } = seed;
  const { toolCalls } = row.usage;
  const inputTokens = Math.round(60_000 + minutes * random.between(19_000, 27_000));
  const outputTokens = Math.round(1_200 + minutes * random.between(380, 560));
  const overBudget = outcome.end === "failed" && outcome.reason === "budget_exceeded";
  // Most of the input is read from the cache, which costs a fraction of the full price.
  const cost = overBudget ? 5.04 : 0.2 + (inputTokens * 2.4 + outputTokens * 20) / 1_000_000;
  const usage: ExecutionUsage = {
    inputTokens,
    outputTokens,
    costUsd: agent === "claude" ? Math.round(cost * 100) / 100 : null,
    turns: agent === "claude" ? toolCalls + random.int(2, 6) : null,
    toolCalls,
  };
  const parts = [
    `${inputTokens.toLocaleString("en-US")} input tokens`,
    `${outputTokens.toLocaleString("en-US")} output tokens`,
    ...(usage.costUsd === null ? [] : [`$${usage.costUsd.toFixed(2)}`]),
  ];
  recorder.emit("usage", `The agent reports ${parts.join(", ")}`, { data: { ...usage } });
  return usage;
}

/** Which of the rules the agent's own tool enforces, as the runner words it. */
function rulesFor({ agent, investigate }: RunSeed) {
  const planOnly = {
    claude: "plan mode, editing tools removed",
    codex: "Codex's read-only sandbox",
    cursor: "Cursor's plan mode",
  };
  const enforced = [
    ...(investigate ? [`No file changes: ${planOnly[agent]}`] : []),
    ...{
      claude: ["No web tools", `At most $${AGENTS.claude.limits.maxCostUsd}, by Claude Code's own estimate`],
      codex: [
        ...(investigate ? [] : ["Commands can only write inside the working copy: Codex's sandbox"]),
        "No network for commands and no web search: Codex's sandbox",
      ],
      cursor: [],
    }[agent],
  ];
  const advisory = [
    ...{
      claude: ["No network for commands: Claude Code has no sandbox on this machine"],
      codex: [],
      cursor: ["No network: Cursor's sandbox follows this machine's own Cursor settings"],
    }[agent],
    "No pushing: HELIX blocks git push to other machines, and the agent gets no git credentials from HELIX",
  ];
  const list = (lines: string[]) => lines.map((line) => `- ${line}`).join("\n") || "- Nothing";
  return {
    detail: `Enforced by the agent's own tool:\n${list(enforced)}\n\nTold to the agent, not enforced by its tool:\n${list(advisory)}`,
    data: { enforced, advisory, notes: [] },
  };
}

/* ───────────── What a run starts with ───────────── */

/** To merge a change, whoever starts the run allows the branch and the pull request. */
function permissionsOf({ agent, investigate, outcome }: RunSeed): AgentPermissions {
  const { permissions } = AGENTS[agent];
  if (investigate) return { ...permissions, editFiles: false, pushBranch: false, openPullRequest: false };
  return outcome.end === "merged" ? { ...permissions, pushBranch: true, openPullRequest: true } : permissions;
}

/** The name services/executions.ts gives a branch. */
function branchName({ row }: DemoIssue, number: number): string {
  const slug = row.title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return `helix/${row.identifier.toLowerCase()}-${slug}-${number}`;
}

/** What was known about the problem when the agent was started. */
function reproductionAt(world: World, { row, seed }: DemoIssue, at: Date): Reproduction {
  const { rows } = world;
  const describe = (info: Row<"feedback">["environmentInfo"]) =>
    [
      ["Page", info?.url],
      ["Browser", info?.browser],
      ["Operating system", info?.os],
      ["Viewport", info?.viewport],
    ].flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));
  const errors = rows.errorGroups
    .filter((group) => group.issueId === row.id)
    .flatMap((group) => {
      const counters = rows.diagnostics.filter((entry) => entry.id.startsWith(`${group.id}:`) && entry.at <= at);
      const last = counters.at(-1);
      const example = rows.diagnostics.find((entry) => entry.errorGroupId === group.id);
      if (!last) return [];
      return {
        title: group.title,
        culprit: group.culprit ?? null,
        count: counters.reduce((sum, entry) => sum + Number(entry.data?.count), 0),
        lastSeenAt: last.at,
        stack: String(example?.data?.stack ?? ""),
      };
    });
  const feedback = rows.feedback
    .filter((item) => item.issueId === row.id && item.createdAt && item.createdAt <= at)
    .slice(-5)
    .map((item) => ({ kind: item.kind, body: item.body, environment: describe(item.environmentInfo) }));
  const environment = [
    ...(row.environment ? [`Environment: ${row.environment}`] : []),
    ...describe(row.environmentInfo),
  ];
  const comments = ISSUE_COMMENTS.filter(([slug]) => slug === seed.slug)
    .map(([, , age, body]) => ({ at: ago(world, age), body }))
    .filter((comment) => comment.at <= at)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  return { environment, errors, logLines: [], feedback, comments, files: NO_FILES };
}

function describePrevious({ seed, row, files, issue }: DemoRun, continues: boolean): PreviousRun {
  const index = issue.runs.length - 1;
  return {
    number: row.number,
    state: row.state as PreviousRun["state"],
    failureReason: (row.failureReason ?? null) as FailureReason | null,
    agentSummary: row.agentSummary ?? null,
    reviewNote: "note" in seed.outcome ? (seed.outcome.note ?? null) : null,
    comments: RUN_COMMENTS.flatMap(({ run: [slug, at], text, at: anchor, resolved }) => {
      const patch = files.find((file) => file.path === anchor?.[0])?.patch;
      if (slug !== issue.seed.slug || at !== index || !anchor || !patch || resolved) return [];
      return { path: anchor[0], line: newLineNumber(patch, anchor[1]), body: text, fromPerson: true };
    }),
    remarks: [],
    earlierInstructions: [],
    onGitHub: null,
    continues,
    unfinished: null,
    since: [],
    answered: null,
  };
}

/* ───────────── What a run leaves behind ───────────── */

function storeChanges(world: World, { row, files }: DemoRun, at: Date): void {
  const { rows, workspaceId } = world;
  const parent = { type: "execution", id: row.id } as const;
  for (const [position, file] of files.entries()) {
    rows.changedFiles.push({ ownerType: "execution", ownerId: row.id, position, workspaceId, file });
    const body = file.patch ?? "";
    addToSearch(world, at, { type: "file", id: `${row.id}/${file.path}`, title: file.path, body, parent });
  }
  for (const { sha, message } of row.commits ?? [])
    addToSearch(world, at, { type: "commit", id: `${row.id}/${sha}`, title: message, body: "", parent });
}

type PullRequest = Row<"pullRequests">;

/** Describes the change as services/pull-requests.ts does. */
function openPullRequest(world: World, { seed, row, files, issue }: DemoRun, at: Date, draft: boolean): PullRequest {
  const { rows, random, workspaceId, publicUrl } = world;
  const author = world.agents[seed.agent];
  const { identifier, title } = issue.row;
  const evidence = EVIDENCE_LEVELS.flatMap((level) =>
    row.evidence?.[level] ? [`- ${EVIDENCE_LABEL[level]}: ${row.evidence[level]}`] : [],
  );
  const flags = (row.flags ?? []).map((flag) => `- ${EXECUTION_FLAG_LABEL[flag as ExecutionFlag]}`);
  const quoted = (row.agentSummary ?? "").split("\n").map((line) => `> ${line}`);
  const pullRequest: PullRequest = {
    id: random.id("pullRequest", at),
    workspaceId,
    projectId: row.projectId,
    repositoryId: row.repositoryId,
    executionId: row.id,
    issueId: issue.row.id,
    provider: "local",
    number: rows.pullRequests.filter((other) => other.repositoryId === row.repositoryId).length + 1,
    title: `${identifier}: ${title}`,
    body: [
      `Proposed for ${identifier}: ${title}`,
      `Written by ${author.name} in [HELIX run ${row.number}](${publicUrl}/executions/${row.id}), reviewed and approved by a person at ${row.headSha}.`,
      `### Evidence\n\n${evidence.join("\n")}`,
      ...(flags.length > 0 ? [`### Worth a look\n\n${flags.join("\n")}`] : []),
      `### What the agent reported\n\n${quoted.join("\n")}`,
    ].join("\n\n"),
    state: draft ? "draft" : "open",
    author,
    headBranch: row.headBranch ?? "",
    baseBranch: row.baseBranch,
    headSha: row.headSha,
    additions: row.additions,
    deletions: row.deletions,
    filesChanged: row.filesChanged,
    commits: row.commits,
    review: "approved",
    createdAt: at,
    updatedAt: at,
  };
  rows.pullRequests.push(pullRequest);
  row.pullRequestId = pullRequest.id;
  for (const [position, file] of files.entries())
    rows.changedFiles.push({ ownerType: "pull_request", ownerId: pullRequest.id, position, workspaceId, file });
  addToSearch(world, at, {
    type: "pull_request",
    id: pullRequest.id,
    title: `#${pullRequest.number} ${pullRequest.title}`,
    body: pullRequest.body ?? "",
    parent: { type: "issue", id: issue.row.id },
  });
  recordOnPullRequest(world, at, pullRequest, "pull_request.opened");
  return pullRequest;
}

/** Shown on the pull request and on its issue. */
function recordOnPullRequest(
  world: World,
  at: Date,
  { id, issueId, projectId, number, title }: PullRequest,
  verb: string,
  data: Record<string, unknown> = {},
): void {
  const facts = { pullRequestId: id, number, title, ...data };
  addActivity(world, at, HELIX, { type: "pull_request", id }, projectId, verb, facts);
  if (issueId) addActivity(world, at, HELIX, { type: "issue", id: issueId }, projectId, verb, facts);
}

/** Comments that people left on runs and on lines of their changes. */
export function addRunComments(world: World): void {
  for (const comment of RUN_COMMENTS) {
    const [slug, index] = comment.run;
    const run = issueOf(world, slug).runs[index];
    if (!run?.readyAt) throw new Error(`Run ${index} on ${slug} was never ready`);
    const { id, number, projectId, headSha, createdBy } = run.row;
    const at = later(run.readyAt, comment.after * HOUR);
    const [path, line] = comment.at ?? [];
    const patch = run.files.find((file) => file.path === path)?.patch;
    const anchor =
      path && line && patch && headSha
        ? { path, line: newLineNumber(patch, line), side: "new" as const, sha: headSha }
        : null;
    if (path && !anchor) throw new Error(`The run on ${slug} did not change ${path}`);
    const subject = { type: "execution", id, title: `Run ${number}`, projectId } as const;
    const resolvedAt = comment.resolved ? later(at, 26 * HOUR) : null;
    addComment(world, at, world.people[comment.by], subject, comment.text, {
      watchers: [createdBy.id],
      anchor,
      resolvedAt,
    });
  }
}
