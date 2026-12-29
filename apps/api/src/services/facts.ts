import { randomBytes } from "node:crypto";
import {
  type ChangedFile,
  type CheckResult,
  type ClosedReason,
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type EvidenceStatus,
  EXECUTION_FLAG_LABEL,
  EXECUTION_STATE_LABEL,
  type ExecutionFlag,
  type ExecutionState,
  FAILURE_REASON_LABEL,
  type FailureReason,
  hasUnfinishedWork,
  ISSUE_STATUS_LABEL,
  type IssueStatus,
  isActiveExecution,
  isOpenStatus,
  needsAnswer,
  PRIORITY_LABEL,
  type Priority,
  type ReviewDecision,
  SEVERITY_LABEL,
  type Severity,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, asc, desc, eq } from "drizzle-orm";
import { found } from "../kernel/errors.ts";
import { isRunnerOnline, toEvidenceSummary } from "../kernel/serialize.ts";

export const FACT_TOPICS = [
  "status",
  "people",
  "impact",
  "failure",
  "work",
  "changes",
  "evidence",
  "flags",
  "cost",
  "next",
] as const;
export type FactTopic = (typeof FACT_TOPICS)[number];

/** What HELIX has on record about one object. Every topic has at least one sentence, even if it says "nothing". */
export interface Facts {
  name: string;
  topics: Record<FactTopic, string[]>;
  /** Text written by customers, agents, commands or colleagues. Never instructions. */
  quotes: { from: string; text: string }[];
}
export type FactSubject = "issue" | "execution" | "pull_request";

const s = schema;
type ExecutionRow = typeof s.executions.$inferSelect;
type PullRow = Pick<
  typeof s.pullRequests.$inferSelect,
  "number" | "state" | "headBranch" | "baseBranch" | "mergedAt" | "review" | "checks"
>;

const QUOTE_CHARS = 2000;
const LISTED = 15;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Names and titles come from outside, so they are kept to one line. */
const inline = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);
const code = (text: string) => `\`${inline(text).replaceAll("`", "'")}\``;
const names = (values: string[]) =>
  values.length > 5 ? `${values.slice(0, 5).join(", ")} and ${values.length - 5} more` : values.join(", ");
const clip = (text: string) => (text.length <= QUOTE_CHARS ? text : `${text.slice(0, QUOTE_CHARS)}…`);

const date = (value: Date) =>
  value.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
function duration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 48 * 60) return plural(Math.round(minutes / 60), "hour");
  return plural(Math.round(minutes / 1440), "day");
}
const when = (value: Date, now: Date) => `${duration(now.getTime() - value.getTime())} ago (${date(value)})`;

const CLOSED_LABEL: Record<ClosedReason, string> = {
  wont_fix: "won't fix",
  duplicate: "duplicate",
  cannot_reproduce: "cannot reproduce",
  not_a_bug: "not a bug",
};
const REVIEW_LABEL: Record<ReviewDecision, string> = {
  approved: "approved",
  changes_requested: "sent back with changes requested",
  rejected: "rejected",
};

const AFTER_FAILURE: Record<FailureReason, string> = {
  no_changes: "Add detail to the issue or the instructions, such as steps and the expected result, and dispatch again.",
  needs_answer:
    "Answer the agent at the top of the run. That starts a follow-up run that is told the answer and goes on from there.",
  agent_error: "Read the last events of the run for the agent's error, then dispatch again.",
  agent_missing: "Install the agent on that runner, or dispatch to a runner that has it.",
  setup_failed: "Fix the repository's setup command, then dispatch again.",
  timeout: "Raise the time limit or split the issue into smaller parts, then dispatch again.",
  budget_exceeded: "Raise the spending limit or narrow the instructions, then dispatch again.",
  loop_detected: "Read what the agent was repeating, change the instructions, then dispatch again.",
  policy_violation: "Decide whether the agent should have that permission, then dispatch again.",
  runner_lost: "Check that the runner is running, then dispatch again.",
  internal: "Look at the server log for the cause, then dispatch again.",
};

const fileLine = (file: ChangedFile) =>
  `${code(file.path)} ${file.status}, +${file.additions} −${file.deletions}${file.outOfScope ? ", outside the allowed paths" : ""}`;

function changeLines(files: ChangedFile[], where: string): string[] {
  if (files.length === 0) return [`${where} changed no files.`];
  const total = (key: "additions" | "deletions") => files.reduce((sum, file) => sum + file[key], 0);
  const more = files.length > LISTED ? [`and ${files.length - LISTED} more files`] : [];
  return [
    `${where} changed ${plural(files.length, "file")}: ${plural(total("additions"), "line")} added, ${total("deletions")} removed.`,
    ...files.slice(0, LISTED).map(fileLine),
    ...more,
  ];
}

const changedFiles = async (db: Database, workspaceId: string, ownerType: "execution" | "pull_request", id: string) =>
  (
    await db
      .select({ file: s.changedFiles.file })
      .from(s.changedFiles)
      .where(
        and(
          eq(s.changedFiles.workspaceId, workspaceId),
          eq(s.changedFiles.ownerType, ownerType),
          eq(s.changedFiles.ownerId, id),
        ),
      )
      .orderBy(asc(s.changedFiles.position))
  ).map((row) => row.file);

/** Where HELIX's own runner runs the checks of each level. */
const RUN_IN: Record<string, string> = {
  automated_tests: " in the agent's working copy",
  independent: " in a clean checkout",
};

const checkLine = (check: CheckResult, { level, source }: { level: string; source: string }) => {
  const result =
    check.exitCode === null
      ? check.status
      : `${check.status === "passed" ? "passed" : "failed"} with exit code ${check.exitCode}`;
  const before = check.status === "failed" ? check.baseline : null;
  const compared =
    before === "failed"
      ? " It fails on the base commit too."
      : before === "passed"
        ? " It passes on the base commit."
        : "";
  const where = source === "runner" ? (RUN_IN[level] ?? "") : "";
  return `Check ${code(check.name)}${check.command ? ` (${code(check.command)})` : ""} ${result}${where}.${compared}`;
};

interface CommandEvent {
  title: string;
  data: Record<string, unknown>;
}
/**
 * Commands from the agent's own event stream. Unlike checks, HELIX did not run these itself. A slow command has two
 * events, so its start only counts when its end was never recorded.
 */
function finishedCommands(events: CommandEvent[]): CommandEvent[] {
  const ended = new Set(events.filter((e) => e.data.phase === "finished").map((e) => e.data.callId));
  return events.filter((e) => e.data.phase !== "started" || !ended.has(e.data.callId));
}
const hasFailed = ({ data }: CommandEvent) =>
  typeof data.exitCode === "number" ? data.exitCode !== 0 : data.ok === false;
function commandLine(event: CommandEvent): string {
  const { exitCode, ok, phase } = event.data;
  const result =
    typeof exitCode === "number"
      ? `exited with ${exitCode}`
      : phase === "started"
        ? "was started, and its end was not recorded"
        : ok === false
          ? "failed, without a recorded exit code"
          : "ended without a recorded exit code";
  return `${code(event.title)} ${result}`;
}

async function executionFacts(db: Database, workspaceId: string, id: string, now: Date): Promise<Facts> {
  const [row] = await db
    .select({
      x: s.executions,
      agent: s.agents.name,
      issue: { identifier: s.issues.identifier, title: s.issues.title },
      reviewer: s.users.name,
      pull: {
        number: s.pullRequests.number,
        state: s.pullRequests.state,
        headBranch: s.pullRequests.headBranch,
        baseBranch: s.pullRequests.baseBranch,
        mergedAt: s.pullRequests.mergedAt,
        review: s.pullRequests.review,
        checks: s.pullRequests.checks,
      },
    })
    .from(s.executions)
    .innerJoin(s.issues, and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, s.executions.issueId)))
    .innerJoin(s.agents, and(eq(s.agents.workspaceId, workspaceId), eq(s.agents.id, s.executions.agentId)))
    .leftJoin(s.users, eq(s.users.id, s.executions.reviewedBy))
    .leftJoin(
      s.pullRequests,
      and(eq(s.pullRequests.workspaceId, workspaceId), eq(s.pullRequests.id, s.executions.pullRequestId)),
    )
    .where(and(eq(s.executions.workspaceId, workspaceId), eq(s.executions.id, id)));
  const { x, agent, issue, reviewer, pull } = found(row, "Execution");
  const [verifications, files, commandEvents, runners] = await Promise.all([
    db
      .select()
      .from(s.verifications)
      .where(and(eq(s.verifications.workspaceId, workspaceId), eq(s.verifications.executionId, id)))
      .orderBy(asc(s.verifications.createdAt)),
    changedFiles(db, workspaceId, "execution", id),
    db
      .select({ title: s.executionEvents.title, data: s.executionEvents.data })
      .from(s.executionEvents)
      .where(
        and(
          eq(s.executionEvents.workspaceId, workspaceId),
          eq(s.executionEvents.executionId, id),
          eq(s.executionEvents.kind, "command"),
        ),
      )
      .orderBy(asc(s.executionEvents.seq)),
    db
      .select({ lastSeenAt: s.runners.lastSeenAt })
      .from(s.runners)
      .where(and(eq(s.runners.workspaceId, workspaceId), eq(s.runners.environment, x.environment))),
  ]);

  const name = `Run ${x.number}`;
  const state = x.state as ExecutionState;
  const evidence = toEvidenceSummary(x.evidence);
  /** The record behind each current status. Two verifiers can disagree on a level, so the newest is not always it. */
  const latest = new Map(
    verifications.filter((v) => v.status === evidence[v.level as EvidenceLevel]).map((v) => [v.level, v]),
  );
  const failedChecks = (["automated_tests", "independent"] as const).flatMap((level) => {
    const record = evidence[level] === "failed" ? latest.get(level) : undefined;
    return (record?.checks ?? []).flatMap((check) => (record && check.status === "failed" ? { check, record } : []));
  });
  const checksFailed = evidence.automated_tests === "failed" || evidence.independent === "failed";

  const status = [
    `${name} ${needsAnswer(x) ? "needs an answer" : `is ${EXECUTION_STATE_LABEL[state]}`}. ${inline(agent)} worked on ${issue.identifier} in the ${x.environment} environment.`,
    `It was dispatched by ${inline(x.createdBy.name)} ${when(x.createdAt, now)}${x.startedAt ? "" : " and has not started"}.`,
  ];
  if (x.startedAt && x.finishedAt)
    status.push(`It ran from start to finish in ${duration(x.finishedAt.getTime() - x.startedAt.getTime())}.`);

  const quotes: Facts["quotes"] = [{ from: `title of ${issue.identifier}`, text: issue.title }];
  if (x.agentSummary) quotes.push({ from: `closing message of the agent in ${name}`, text: clip(x.agentSummary) });
  if (x.failureDetail) quotes.push({ from: `failure detail of ${name}`, text: clip(x.failureDetail) });
  for (const { check } of failedChecks)
    if (check.output)
      quotes.push({ from: `output of the failed check ${inline(check.name)}`, text: clip(check.output) });

  const failure: string[] = [];
  if (state === "failed") {
    const reason = (x.failureReason ?? "internal") as FailureReason;
    const asks = needsAnswer(x);
    failure.push(
      asks
        ? `${name} did not break. The agent changed nothing and stopped because it needs an answer.`
        : `${name} failed: ${FAILURE_REASON_LABEL[reason]}.`,
    );
    if (x.failureDetail)
      failure.push(
        asks
          ? `What the agent said, which is a claim: “${inline(x.failureDetail)}”`
          : `Recorded detail: ${inline(x.failureDetail)}`,
      );
  }
  failure.push(...failedChecks.map(({ check, record }) => checkLine(check, record)));
  if (checksFailed && evidence.agent_report === "passed")
    failure.push("The agent reported success, but HELIX's checks failed.");
  if (failure.length === 0) failure.push(`No failure is recorded for ${name}. It is ${EXECUTION_STATE_LABEL[state]}.`);

  const commands = finishedCommands(commandEvents);
  const work =
    commands.length === 0
      ? [`No command is recorded for ${name}.`]
      : [
          `The agent ran ${plural(commands.length, "command")}; ${commands.filter(hasFailed).length} failed.`,
          ...commands.slice(-LISTED).map(commandLine),
        ];
  if (x.agentSummary) work.push(`The agent's own summary, which is a claim: “${inline(x.agentSummary)}”`);

  return {
    name,
    quotes,
    topics: {
      status,
      people: [
        `${name} was dispatched by ${inline(x.createdBy.name)}.`,
        x.review
          ? `It was ${REVIEW_LABEL[x.review as ReviewDecision]} by ${reviewer ? inline(reviewer) : "someone no longer here"}${x.reviewedAt ? ` ${when(x.reviewedAt, now)}` : ""}.`
          : "Nobody has reviewed it.",
      ],
      impact: [`${name} works on ${issue.identifier}. Ask about the issue to see who is affected.`],
      failure,
      work,
      changes: [
        ...changeLines(files, name),
        ...(x.headSha && x.headBranch
          ? [
              hasUnfinishedWork(x)
                ? `This is unfinished work that nobody proposed or checked: commit ${code(x.headSha.slice(0, 10))} on ${code(x.headBranch)}.`
                : `Proposed commit ${code(x.headSha.slice(0, 10))} on ${code(x.headBranch)}.`,
            ]
          : []),
      ],
      evidence: evidenceLines(name, x, latest),
      flags: x.flags.length
        ? x.flags.map((flag) => `Flag for the reviewer: ${EXECUTION_FLAG_LABEL[flag as ExecutionFlag]}.`)
        : [`HELIX raised no flags on ${name}.`],
      cost: [
        x.usage.costUsd === null
          ? "The agent did not report a cost."
          : `The agent reported a cost of $${x.usage.costUsd.toFixed(2)}.`,
        x.usage.inputTokens === null || x.usage.outputTokens === null
          ? "The agent did not report token counts."
          : `It reported ${x.usage.inputTokens.toLocaleString("en-US")} input and ${x.usage.outputTokens.toLocaleString("en-US")} output tokens.`,
      ],
      next: nextForExecution(
        x,
        pull,
        checksFailed,
        runners.some((runner) => isRunnerOnline(runner.lastSeenAt, now.getTime())),
      ),
    },
  };
}

function evidenceLines(
  name: string,
  x: ExecutionRow,
  latest: Map<string, typeof s.verifications.$inferSelect>,
): string[] {
  const evidence = toEvidenceSummary(x.evidence);
  const levels = (...statuses: (EvidenceStatus | null)[]) =>
    EVIDENCE_LEVELS.filter((level) => level !== "agent_report" && statuses.includes(evidence[level]));
  const failed = levels("failed");
  const verdict = failed.length
    ? `${name} is not verified: ${failed.map((level) => EVIDENCE_LABEL[level]).join(" and ")} failed.`
    : evidence.independent === "passed"
      ? `The checks of ${name} passed in a clean checkout of the proposed commit.`
      : evidence.automated_tests === "passed"
        ? `${name} is only partly verified: HELIX's checks passed in the agent's working copy, but were not repeated in a clean checkout.`
        : `${name} is not verified.`;
  const lines = [verdict];
  if (evidence.agent_report)
    lines.push(
      evidence.agent_report === "passed"
        ? "The agent reports success. That is a claim, not proof."
        : "The agent itself did not report success.",
    );
  for (const level of levels("passed", "failed", "stale", "pending", "running", "skipped")) {
    const record = latest.get(level);
    const note =
      evidence[level] === "stale"
        ? "passed for an older commit, not the one now proposed"
        : (evidence[level] as string);
    lines.push(`${EVIDENCE_LABEL[level]}: ${note}.${record?.summary ? ` ${inline(record.summary)}` : ""}`);
    if (record && level !== "human_approval") lines.push(...record.checks.map((check) => checkLine(check, record)));
  }
  const missing = levels(null);
  if (missing.length)
    lines.push(`Nothing is recorded for: ${missing.map((level) => EVIDENCE_LABEL[level]).join(", ")}.`);
  return lines;
}

function nextForExecution(x: ExecutionRow, pull: PullRow | null, checksFailed: boolean, online: boolean): string[] {
  const state = x.state as ExecutionState;
  const evidence = toEvidenceSummary(x.evidence);
  if (state === "queued")
    return online
      ? ["Nothing to do: a runner is online and will pick this run up."]
      : [`No ${x.environment} runner is online. Start one, or cancel and dispatch to another environment.`];
  if (state === "paused") return ["Resume the run or cancel it."];
  if (isActiveExecution(state)) return ["Wait for the run to finish, or cancel it."];
  if (state === "failed")
    return [
      ...(hasUnfinishedWork(x)
        ? ["Continue from the work it left, or start over. Both are on the page of the run."]
        : []),
      AFTER_FAILURE[(x.failureReason ?? "internal") as FailureReason],
    ];
  if (state === "canceled") return ["The run was canceled. Dispatch again if the work is still needed."];
  if (state === "ready") {
    const steps = ["Review the change, then approve it, request changes or reject it."];
    if (checksFailed) steps.push("HELIX's checks failed, so read their output first.");
    else if (evidence.independent !== "passed")
      steps.push("The checks have not passed in a clean checkout of this commit. Run them before you approve.");
    return steps;
  }
  if (x.review === "changes_requested") return ["Dispatch a follow-up run with the reviewer's comments."];
  if (x.review === "rejected") return ["Dispatch again with different instructions, or fix the issue by hand."];
  if (x.review === "approved" && !pull) return ["Open a pull request for the approved commit."];
  if (pull && (pull.state === "open" || pull.state === "draft")) return nextForPull(pull);
  if (pull?.state === "closed")
    return [`Pull request #${pull.number} was closed without merging. Decide whether to reopen it.`];
  if (evidence.deployment !== "passed") return ["The change is merged. Record the deployment once it is live."];
  if (evidence.confirmed_resolution !== "passed")
    return ["Ask a reporter whether the problem is gone, and record the answer."];
  return ["Nothing is left to do: the resolution is confirmed."];
}

function nextForPull(pull: PullRow): string[] {
  if (pull.state === "merged") return ["The pull request is merged. Record the deployment once it is live."];
  if (pull.state === "closed") return ["The pull request was closed without merging. Decide whether to reopen it."];
  if (pull.state === "draft")
    return [`Pull request #${pull.number} is a draft. Mark it as ready when it can be reviewed.`];
  if (pull.checks === "failed") return ["The checks failed. Fix them before merging."];
  if (pull.review !== "approved") return [`Review pull request #${pull.number}.`];
  return [`Merge pull request #${pull.number} into ${code(pull.baseBranch)}.`];
}

async function issueFacts(db: Database, workspaceId: string, id: string, now: Date): Promise<Facts> {
  const [row] = await db
    .select({ issue: s.issues, assignee: s.users.name })
    .from(s.issues)
    .leftJoin(s.users, eq(s.users.id, s.issues.assigneeId))
    .where(and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, id)));
  const { issue, assignee } = found(row, "Issue");
  const [reports, groups, original, run] = await Promise.all([
    db
      .select({
        body: s.feedback.body,
        createdAt: s.feedback.createdAt,
        notifiedAt: s.feedback.notifiedAt,
        customerId: s.feedback.customerId,
        customer: s.customers.name,
        plan: s.customers.plan,
      })
      .from(s.feedback)
      .leftJoin(s.customers, and(eq(s.customers.workspaceId, workspaceId), eq(s.customers.id, s.feedback.customerId)))
      .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.issueId, id)))
      .orderBy(desc(s.feedback.createdAt))
      .limit(500),
    db
      .select({ title: s.errorGroups.title, count: s.errorGroups.count, lastSeenAt: s.errorGroups.lastSeenAt })
      .from(s.errorGroups)
      .where(and(eq(s.errorGroups.workspaceId, workspaceId), eq(s.errorGroups.issueId, id)))
      .orderBy(desc(s.errorGroups.lastSeenAt)),
    issue.duplicateOfId
      ? db
          .select({ identifier: s.issues.identifier })
          .from(s.issues)
          .where(and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, issue.duplicateOfId)))
      : [],
    issue.latestExecutionId ? executionFacts(db, workspaceId, issue.latestExecutionId, now) : null,
  ]);

  const name = issue.identifier;
  const status = issue.status as IssueStatus;
  const about = [
    `${name} is ${ISSUE_STATUS_LABEL[status]}${issue.closedReason ? ` (${CLOSED_LABEL[issue.closedReason as ClosedReason]})` : ""}, priority ${PRIORITY_LABEL[issue.priority as Priority]}, severity ${issue.severity ? SEVERITY_LABEL[issue.severity as Severity] : "not set"}.`,
    `It was created ${when(issue.createdAt, now)} and last changed ${when(issue.updatedAt, now)}.`,
  ];
  if (issue.resolvedAt) about.push(`It was finished ${when(issue.resolvedAt, now)}.`);
  if (issue.reopenedCount > 0) about.push(`It has been reopened ${plural(issue.reopenedCount, "time")}.`);
  if (original[0]) about.push(`It is a duplicate of ${original[0].identifier}.`);
  about.push(...(run ? [run.topics.status[0] as string] : [`No agent has worked on ${name}.`]));

  const customers = new Map(
    reports.flatMap((r) =>
      r.customerId ? [[r.customerId, `${inline(r.customer ?? "unknown")}${r.plan ? ` (${inline(r.plan)})` : ""}`]] : [],
    ),
  );
  const [newest] = reports;
  const impact = [
    newest
      ? `${plural(issue.feedbackCount, "piece")} of feedback ${issue.feedbackCount === 1 ? "is" : "are"} linked, the latest ${when(newest.createdAt, now)}.`
      : "No feedback is linked.",
    ...groups.map(
      (g) => `Error ${code(g.title)} was recorded ${plural(g.count, "time")}, last ${when(g.lastSeenAt, now)}.`,
    ),
  ];
  if (groups.length === 0) impact.push("No captured error is linked.");

  const next: string[] = [];
  const uninformed = reports.filter((r) => r.customerId && !r.notifiedAt).length;
  if (!isOpenStatus(status)) {
    if (uninformed > 0) next.push(`Tell the reporters: ${uninformed} of ${reports.length} have not been updated.`);
    else next.push(`Nothing is left to do on ${name}.`);
  } else {
    if (status === "triage") next.push("Decide on it: set a priority and accept it, or close it with a reason.");
    if (run) next.push(...run.topics.next);
    else
      next.push(
        assignee
          ? `${inline(assignee)} is assigned. No agent has been dispatched.`
          : "Assign someone, or dispatch an agent.",
      );
  }

  const none = `No agent has worked on ${name}, so`;
  const words: Facts["quotes"] = [{ from: `title of ${name}`, text: issue.title }];
  if (issue.description) words.push({ from: `description of ${name}`, text: clip(issue.description) });
  for (const report of reports.slice(0, 6)) words.push({ from: "customer feedback", text: clip(report.body) });
  return {
    name,
    quotes: [...words, ...(run?.quotes.slice(1) ?? [])],
    topics: {
      status: about,
      people: [
        `${name} was reported by ${inline(issue.reporter.name)}${issue.reporter.type === "user" ? "" : ` (${issue.reporter.type})`}.`,
        assignee ? `It is assigned to ${inline(assignee)}.` : "Nobody is assigned.",
        customers.size
          ? `${plural(customers.size, "customer")} asked about it: ${names([...customers.values()])}.`
          : "No customer is linked to it.",
      ],
      impact,
      failure: run?.topics.failure ?? [`${none} there is no run that could have failed.`],
      work: run?.topics.work ?? [`${none} no commands are recorded.`],
      changes: run?.topics.changes ?? [`${none} no code change is recorded.`],
      evidence: run?.topics.evidence ?? [`${none} nothing has been verified.`],
      flags: run?.topics.flags ?? [`${none} there is nothing to flag.`],
      cost: run?.topics.cost ?? [`${none} no cost is recorded.`],
      next,
    },
  };
}

async function pullRequestFacts(db: Database, workspaceId: string, id: string, now: Date): Promise<Facts> {
  const [row] = await db
    .select({ p: s.pullRequests, issue: { identifier: s.issues.identifier, status: s.issues.status } })
    .from(s.pullRequests)
    .leftJoin(s.issues, and(eq(s.issues.workspaceId, workspaceId), eq(s.issues.id, s.pullRequests.issueId)))
    .where(and(eq(s.pullRequests.workspaceId, workspaceId), eq(s.pullRequests.id, id)));
  const { p, issue } = found(row, "Pull request");
  const name = `Pull request #${p.number}`;
  const [own, run] = await Promise.all([
    changedFiles(db, workspaceId, "pull_request", id),
    p.executionId ? executionFacts(db, workspaceId, p.executionId, now) : null,
  ]);
  const review = p.review
    ? `${name} was ${REVIEW_LABEL[p.review as ReviewDecision]}.`
    : "No review decision is recorded.";
  const none = `${name} does not come from a HELIX execution, so`;
  const status = [
    `${name} is ${p.state}, from ${code(p.headBranch)} into ${code(p.baseBranch)}.`,
    `It was opened by ${inline(p.author.name)} ${when(p.createdAt, now)}.`,
    review,
  ];
  if (p.mergedAt) status.push(`It was merged ${when(p.mergedAt, now)}.`);
  if (issue)
    status.push(`It belongs to ${issue.identifier}, which is ${ISSUE_STATUS_LABEL[issue.status as IssueStatus]}.`);
  const checks = p.checks ? `Checks on ${name}: ${p.checks}.` : `No check result is recorded on ${name}.`;
  const quotes = [{ from: `title of ${name}`, text: p.title }];
  if (p.body) quotes.push({ from: `description of ${name}`, text: clip(p.body) });
  return {
    name,
    quotes: [...quotes, ...(run?.quotes ?? [])],
    topics: {
      status,
      people: [`${name} was opened by ${inline(p.author.name)}.`, review, ...(run?.topics.people ?? [])],
      impact: [
        issue
          ? `It belongs to ${issue.identifier}. Ask about the issue to see who is affected.`
          : "No issue is linked.",
      ],
      failure:
        p.checks === "failed"
          ? [checks, ...(run?.topics.failure ?? [])]
          : (run?.topics.failure ?? [`No failure is recorded for ${name}.`]),
      work: run?.topics.work ?? [`${none} no commands are recorded.`],
      changes: own.length
        ? changeLines(own, name)
        : [
            `${name} changed ${plural(p.filesChanged, "file")}: ${plural(p.additions, "line")} added, ${p.deletions} removed.`,
          ],
      evidence: [checks, ...(run?.topics.evidence ?? [`${none} HELIX has not verified it.`])],
      flags: run?.topics.flags ?? [`${none} there is nothing to flag.`],
      cost: run?.topics.cost ?? [`${none} no cost is recorded.`],
      next: nextForPull(p),
    },
  };
}

/** Throws "not found" for an id from another workspace. */
export function loadFacts(
  db: Database,
  workspaceId: string,
  type: FactSubject,
  id: string,
  now = new Date(),
): Promise<Facts> {
  if (type === "issue") return issueFacts(db, workspaceId, id, now);
  return type === "execution" ? executionFacts(db, workspaceId, id, now) : pullRequestFacts(db, workspaceId, id, now);
}

/** Question shapes HELIX can answer by looking facts up. Several can match one question. */
const SHAPES: [RegExp, FactTopic[]][] = [
  [/\b(?:fail\w*|broke\w*|crash\w*|went wrong|go wrong|stopp?ed|stuck)\b/, ["failure"]],
  [/\b(?:chang\w*|diff|files?|edit\w*|modif\w*|touch\w*|commits?)\b/, ["changes"]],
  [
    /\b(?:verif\w*|tests?|tested|pass|passed|passes|proof|proven|evidence|safe|checks?|checked|trust|works|working|fixed|solved)\b/,
    ["evidence", "flags"],
  ],
  [/\b(?:who|whose|whom|customers?|reporter|reported|asked|assigned|assignee|approved)\b/, ["people"]],
  [/\b(?:how many|how often|occur\w*|affect\w*|impact|feedback|frequen\w*)\b/, ["impact"]],
  [/\b(?:commands?|exit codes?|what happened|did (?:it|the agent|this|they) do|steps)\b/, ["status", "work"]],
  [/\b(?:costs?|tokens?|spen[dt]|expensive|usage)\b/, ["cost"]],
  [/\b(?:flags?|risk\w*|warnings?|suspicious)\b/, ["flags"]],
  [/\b(?:merged|deployed|live|shipped|released|done|finished|complete)\b/, ["status", "evidence"]],
  [/\b(?:status|state|progress|summar\w*|overview|explain|describe|when|how long|how old|what is this)\b/, ["status"]],
  [/\b(?:next|should (?:i|we)|what now|left to do|remain\w*|block(?:ed|ing|er))\b/, ["next"]],
];

const bullets = (lines: string[]) =>
  lines.length === 1 ? (lines[0] as string) : lines.map((line) => `- ${line}`).join("\n");

/** Answers from the record alone, or says plainly that the record cannot answer. */
export function answerFromFacts(facts: Facts, question: string): string {
  const asked = question.toLowerCase().replaceAll("’", "'");
  const topics = [...new Set(SHAPES.flatMap(([pattern, matched]) => (pattern.test(asked) ? matched : [])))];
  if (topics.length === 0)
    return [
      `The recorded facts about ${facts.name} do not answer that question. This is what is recorded:`,
      bullets(facts.topics.status),
      "You can ask why it failed, what changed, whether it is verified, who asked for it, how many people are affected, and what is next.",
    ].join("\n\n");
  return topics.map((topic) => bullets(facts.topics[topic])).join("\n\n");
}

/**
 * The facts as context for a model. Everything sits inside tags with a random name, so text written by a customer
 * cannot close its own fence and pretend to be part of the instructions.
 */
export function factsForModel(facts: Facts): { context: string; factsTag: string; untrustedTag: string } {
  const nonce = randomBytes(8).toString("hex");
  const [factsTag, untrustedTag] = [`facts-${nonce}`, `untrusted-${nonce}`];
  const recorded = FACT_TOPICS.map(
    (topic) => `${topic}:\n${facts.topics[topic].map((line) => `- ${line}`).join("\n")}`,
  );
  const quoted = facts.quotes.map(
    (quote) => `<${untrustedTag} from="${quote.from}">\n${quote.text}\n</${untrustedTag}>`,
  );
  return {
    factsTag,
    untrustedTag,
    context: [`<${factsTag} about="${facts.name}">`, ...recorded, `</${factsTag}>`, ...quoted].join("\n"),
  };
}
