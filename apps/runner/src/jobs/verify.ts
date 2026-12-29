import type { CheckResult, RunnerVerifyJob } from "@helix/contracts";
import { type Check, configuredChecks, pendingResult, runChecks, summarize } from "../checks.ts";
import { type JobContext, type Outcome, succeeded } from "./context.ts";

/** Runs the checks in a clean checkout of the proposed commit, and the failing ones again on the base commit. */
export async function verify(job: RunnerVerifyJob, context: JobContext): Promise<Outcome> {
  const { control, events, workspaces, api } = context;
  const { headSha, baseSha } = job;
  const repository = await workspaces.open(job.repository, job.credentials.gitToken, control.signal);
  await workspaces.requireCommit(repository, job.repository, headSha);
  const checks = configuredChecks(job.repository.config);

  const runAt = async (sha: string, place: "head" | "base", wanted: readonly Check[], where: string) => {
    const name = `${job.jobId}-${place}`;
    context.afterwards(() => workspaces.discard(workspaces.workPath(name)));
    const checkout = await workspaces.forCommit(repository, name, sha);
    return runChecks(wanted, {
      cwd: checkout.cwd,
      env: context.env,
      timeoutMinutes: job.repository.config.commandTimeoutMinutes,
      minuteMs: context.minuteMs,
      signal: control.signal,
      events,
      redactor: context.redactor,
      where,
    });
  };

  if (checks.length > 0)
    await api.checks({
      headSha,
      phase: "started",
      checks: checks.map(pendingResult),
      summary: "Running the checks in a clean checkout.",
    });
  let results = checks.length > 0 ? await runAt(headSha, "head", checks, "in a clean checkout") : [];

  const failed = new Set(results.filter((result) => result.status === "failed").map((result) => result.kind));
  if (failed.size > 0) {
    await workspaces.requireCommit(repository, job.repository, baseSha);
    // Setup has to run on the base commit too, or the other commands would fail for want of dependencies.
    const again = checks.filter((check) => check.kind === "setup" || failed.has(check.kind));
    const base = await runAt(baseSha, "base", again, "on the base commit");
    results = results.map((result) => withBaseline(result, failed, base));
  }
  await events.flush();
  await api.checks({ headSha, phase: "finished", checks: results, summary: summarize(results) });
  return succeeded();
}

const withBaseline = (result: CheckResult, failed: ReadonlySet<string>, base: readonly CheckResult[]): CheckResult => ({
  ...result,
  baseline: failed.has(result.kind) ? (base.find((other) => other.kind === result.kind)?.status ?? null) : null,
});
