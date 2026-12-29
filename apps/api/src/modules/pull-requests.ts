import { schema } from "@helix/db";
import { and, asc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { badRequest, HelixError, unauthorized } from "../kernel/errors.ts";
import { endpoint } from "../kernel/http.ts";
import { type Job, nextAttemptAt, PermanentJobError } from "../kernel/jobs.ts";
import { toPullRequest } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { loadIntegration } from "../services/credentials.ts";
import { lockExecution, storable, updateExecution } from "../services/executions.ts";
import {
  clockTime,
  GitHubError,
  gitHubDeploymentSchema,
  gitHubDeploymentStatusSchema,
  gitHubPullRequestSchema,
  gitHubReviewCommentSchema,
  gitHubReviewSchema,
  isMissingBranch,
  toRemoteDeployment,
  toRemotePullRequest,
  toRemoteReview,
  toRemoteReviewComment,
  verifyGitHubSignature,
} from "../services/github.ts";
import {
  applyRemotePullRequest,
  loadPullRequest,
  markReady,
  mergePullRequest,
  OPEN_PULL_REQUEST_JOB,
  openGitHubPullRequest,
  pushLostBranch,
  queueRoutineRefreshes,
  REFRESH_CHECKS_JOB,
  REFRESH_PULL_REQUESTS_JOB,
  recordGitHubDeployments,
  recordRemoteReviews,
  refreshChecks,
  refreshPullRequests,
  reportFollowThroughFailure,
  repositoriesNamed,
  repositoryForPullRequest,
  requestPullRequest,
  SYNC_PULL_REQUEST_JOB,
  syncPullRequest,
} from "../services/pull-requests.ts";

/** One push starts many checks, and each reports several times. Their results are read once per window. */
const CHECKS_WINDOW_MS = 5_000;
const REMEMBERED_DELIVERIES = 5_000;

/** GitHub said no, or is not connected. Asking again gives the same answer. */
const isFinal = (error: unknown): error is HelixError =>
  error instanceof HelixError && !(error instanceof GitHubError && error.retryable);

async function permanently<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw isFinal(error) ? new PermanentJobError(error.message, { cause: error }) : error;
  }
}

/** What the run shows between two attempts. The branch is pushed already, so this is about GitHub only. */
function describeRetry(error: unknown, attempt: number): string {
  const again = "HELIX tries to open the pull request again";
  if (!(error instanceof GitHubError)) return `Opening the pull request did not work. ${again} in a moment`;
  if (error.retryAt)
    return `GitHub's request limit is used up. ${again} at ${clockTime(nextAttemptAt(error, attempt))}`;
  return `${error.message.slice(0, 300).replace(/\.$/, "")}. ${again} in a moment`;
}

/** After an approved branch was pushed. When it cannot work, the people involved hear why instead of waiting. */
async function openInBackground(ctx: AppContext, job: Job): Promise<void> {
  const { executionId, draft, pushedAgain } = job.payload as {
    executionId: string;
    draft: boolean;
    pushedAgain?: boolean;
  };
  const caller = systemCaller(job.workspaceId as string);
  const openOrPushAgain = async () => {
    try {
      await openGitHubPullRequest(ctx, caller, executionId, draft);
    } catch (error) {
      if (pushedAgain || !isMissingBranch(error)) throw error;
      await write(ctx, caller, (w) => pushLostBranch(w, executionId, draft));
    }
  };
  try {
    await openOrPushAgain();
  } catch (error) {
    if (!isFinal(error) && job.attempts < job.maxAttempts) {
      await write(ctx, caller, async (w) => {
        const { pullRequestId } = await lockExecution(w, executionId);
        if (pullRequestId) return;
        await updateExecution(w, executionId, { currentActivity: storable(describeRetry(error, job.attempts)) });
      });
      throw error;
    }
    const detail =
      error instanceof HelixError ? error.message : "Something went wrong. The details are in the server log.";
    await write(ctx, caller, async (w) =>
      reportFollowThroughFailure(
        w,
        await lockExecution(w, executionId),
        "pull_request.open_failed",
        "the pull request could not be opened",
        detail,
      ),
    );
    throw new PermanentJobError(detail, { cause: error });
  }
}

/** Pull requests, GitHub sync and inbound GitHub webhooks. */
export async function registerPullRequests(app: FastifyInstance, ctx: AppContext): Promise<void> {
  endpoint(app, ctx, "pullRequests.get", async ({ caller, params }) => {
    const row = await loadPullRequest(ctx.db, caller.workspaceId, params.id);
    const c = schema.changedFiles;
    const files = await ctx.db
      .select({ file: c.file })
      .from(c)
      .where(and(eq(c.workspaceId, caller.workspaceId), eq(c.ownerType, "pull_request"), eq(c.ownerId, row.id)))
      .orderBy(asc(c.position));
    return {
      pullRequest: toPullRequest(row),
      body: row.body,
      files: files.map(({ file }) => file),
      commits: row.commits,
    };
  });

  endpoint(app, ctx, "pullRequests.open", async ({ caller, params, body }) =>
    toPullRequest(await requestPullRequest(ctx, caller, params.id, body.draft)),
  );

  endpoint(app, ctx, "pullRequests.ready", async ({ caller, params }) =>
    toPullRequest(await write(ctx, caller, (w) => markReady(w, params.id))),
  );

  endpoint(app, ctx, "pullRequests.merge", async ({ caller, params, body }) =>
    toPullRequest(await mergePullRequest(ctx, caller, params.id, body)),
  );

  endpoint(
    app,
    ctx,
    "pullRequests.sync",
    async ({ caller, params }) => toPullRequest(await syncPullRequest(ctx, caller, params.id)),
    { rateLimit: { max: 60, timeWindow: "1 minute" } },
  );

  ctx.jobs.register(OPEN_PULL_REQUEST_JOB, (job) => openInBackground(ctx, job));
  ctx.jobs.register(SYNC_PULL_REQUEST_JOB, async (job) => {
    // From here on another event queues another job, because this one may already have read what that event changed.
    await ctx.db.update(schema.jobs).set({ dedupeKey: null }).where(eq(schema.jobs.id, job.id));
    const { pullRequestId } = job.payload as { pullRequestId: string };
    await permanently(syncPullRequest(ctx, systemCaller(job.workspaceId as string), pullRequestId));
  });
  ctx.jobs.register(REFRESH_CHECKS_JOB, async (job) => {
    const { repositoryId, sha } = job.payload as { repositoryId: string; sha: string };
    await permanently(refreshChecks(ctx, job.workspaceId as string, repositoryId, sha));
  });
  ctx.jobs.register(REFRESH_PULL_REQUESTS_JOB, (job) => refreshPullRequests(ctx, job.workspaceId as string));
  ctx.jobs.every("refresh-pull-requests", 60_000, () => queueRoutineRefreshes(ctx));

  await app.register(async (scope) => {
    // The signature covers the exact bytes GitHub sent, so nothing may parse them first.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    const seen = new Set<string>();

    scope.post(
      "/hooks/github/:workspaceId",
      {
        schema: { hide: true },
        bodyLimit: 10 * 1024 * 1024,
        config: { rateLimit: { max: 6_000, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        const { workspaceId } = request.params as { workspaceId: string };
        const payload = await verifiedPayload(ctx, workspaceId, request);
        const delivery = `${workspaceId}:${request.headers["x-github-delivery"]}`;
        if (!seen.has(delivery)) {
          const event = String(request.headers["x-github-event"]);
          await receive(ctx, workspaceId, event, payload);
          await rememberEvent(ctx, workspaceId, event, payload);
          // Remembered only once it worked, so GitHub's "Redeliver" can repair a failure.
          seen.add(delivery);
          for (const oldest of seen) {
            if (seen.size <= REMEMBERED_DELIVERIES) break;
            seen.delete(oldest);
          }
        }
        return reply.status(202).send({ ok: true });
      },
    );
  });
}

/** The parsed body, once its signature proves it came from the GitHub connected to this workspace. */
async function verifiedPayload(ctx: AppContext, workspaceId: string, request: FastifyRequest): Promise<unknown> {
  const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
  const secret = (await loadIntegration(ctx, workspaceId, "github"))?.webhookSecret;
  // One answer for every reason, so a stranger cannot find out which workspaces exist.
  if (!secret || !verifyGitHubSignature(secret, body, request.headers["x-hub-signature-256"]))
    throw unauthorized("The signature does not match. Check the webhook's secret.");
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw badRequest("The body is not JSON. Set the webhook's content type to application/json.");
  }
}

/** What HELIX learns something from. A webhook that sends only pushes, or only said hello, leaves the asking to HELIX. */
const USEFUL_EVENTS = [
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "check_suite",
  "check_run",
  "status",
  "deployment_status",
];

/** From now on HELIX asks less often about this repository. Kept to the minute, because events come in crowds. */
async function rememberEvent(ctx: AppContext, workspaceId: string, event: string, payload: unknown): Promise<void> {
  const about = z.object({ repository }).safeParse(payload);
  if (!USEFUL_EVENTS.includes(event) || !about.success) return;
  const r = schema.repositories;
  const ids = (await repositoriesNamed(ctx.db, workspaceId, about.data.repository.full_name)).map(({ id }) => id);
  if (ids.length === 0) return;
  await ctx.db
    .update(r)
    .set({ lastEventAt: new Date() })
    .where(
      and(
        eq(r.workspaceId, workspaceId),
        inArray(r.id, ids),
        or(isNull(r.lastEventAt), lt(r.lastEventAt, new Date(Date.now() - 60_000))),
      ),
    );
}

const repository = z.object({ full_name: z.string() });
const sha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const pullRequestEvent = z.object({ repository, pull_request: gitHubPullRequestSchema });
const checksEvent = z.union([
  z.object({ repository, check_suite: z.object({ head_sha: sha }) }).transform((event) => ({
    repository: event.repository,
    sha: event.check_suite.head_sha,
  })),
  z.object({ repository, check_run: z.object({ head_sha: sha }) }).transform((event) => ({
    repository: event.repository,
    sha: event.check_run.head_sha,
  })),
  z.object({ repository, sha }),
]);
const deploymentEvent = z.object({
  repository,
  deployment: gitHubDeploymentSchema,
  deployment_status: gitHubDeploymentStatusSchema,
});
const reviewed = { repository, pull_request: z.object({ number: z.number().int() }) };
const reviewEvent = z.object({ ...reviewed, review: gitHubReviewSchema });
const reviewCommentEvent = z.object({ ...reviewed, action: z.string(), comment: gitHubReviewCommentSchema });

/** Everything HELIX does not use is ignored, as are repositories it does not know. */
async function receive(ctx: AppContext, workspaceId: string, event: string, payload: unknown): Promise<void> {
  const caller = systemCaller(workspaceId, { type: "integration", id: null, name: "GitHub" });
  const follow = async (name: string, number: number, news: Parameters<typeof recordRemoteReviews>[3]) => {
    const repositories = await repositoriesNamed(ctx.db, workspaceId, name);
    await write(ctx, caller, async (w) => {
      for (const { id } of repositories) await recordRemoteReviews(w, id, number, news);
    });
  };
  switch (event) {
    case "pull_request": {
      const { repository: repo, pull_request } = understood(pullRequestEvent, payload);
      const remote = toRemotePullRequest(pull_request);
      const linked = await repositoryForPullRequest(
        ctx.db,
        await repositoriesNamed(ctx.db, workspaceId, repo.full_name),
        remote,
      );
      if (!linked) return;
      return write(ctx, caller, async (w) => {
        const row = await applyRemotePullRequest(w, linked, remote);
        // Files, commits and checks are not in the event.
        await w.enqueue(
          SYNC_PULL_REQUEST_JOB,
          { pullRequestId: row.id },
          { dedupeKey: `${SYNC_PULL_REQUEST_JOB}:${row.id}:${remote.headSha}` },
        );
      });
    }
    case "check_suite":
    case "check_run":
    case "status": {
      const changed = understood(checksEvent, payload);
      const repositories = await repositoriesNamed(ctx.db, workspaceId, changed.repository.full_name);
      if (repositories.length === 0) return;
      const window = Math.ceil((Date.now() + 1) / CHECKS_WINDOW_MS);
      return write(ctx, caller, async (w) => {
        for (const { id } of repositories)
          await w.enqueue(
            REFRESH_CHECKS_JOB,
            { repositoryId: id, sha: changed.sha },
            {
              dedupeKey: `${REFRESH_CHECKS_JOB}:${id}:${changed.sha}:${window}`,
              runAt: new Date(window * CHECKS_WINDOW_MS),
            },
          );
      });
    }
    case "deployment_status": {
      const { repository: repo, deployment, deployment_status } = understood(deploymentEvent, payload);
      const reported = toRemoteDeployment(deployment, deployment_status);
      const ids = (await repositoriesNamed(ctx.db, workspaceId, repo.full_name)).map(({ id }) => id);
      if (!reported || ids.length === 0) return;
      await write(ctx, caller, (w) => recordGitHubDeployments(w, ids, [reported]));
      return;
    }
    case "pull_request_review": {
      const { repository: repo, pull_request, review } = understood(reviewEvent, payload);
      const read = toRemoteReview(review);
      if (read?.isByMember || read?.decision === "dismissed")
        await follow(repo.full_name, pull_request.number, { reviews: [read], comments: [] });
      return;
    }
    case "pull_request_review_comment": {
      const { repository: repo, pull_request, comment, action } = understood(reviewCommentEvent, payload);
      const read = action === "deleted" ? null : toRemoteReviewComment(comment);
      if (read) await follow(repo.full_name, pull_request.number, { reviews: [], comments: [read] });
      return;
    }
  }
}

function understood<T extends z.ZodType>(schema: T, payload: unknown): z.output<T> {
  const result = schema.safeParse(payload);
  if (!result.success)
    throw badRequest(`HELIX could not read this event: ${z.prettifyError(result.error).slice(0, 500)}`);
  return result.data;
}
