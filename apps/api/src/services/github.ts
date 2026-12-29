import type { ApiErrorCode, ChangedFile, CheckResult, Commit, EvidenceStatus } from "@helix/contracts";
import type { Database } from "@helix/db";
import { z } from "zod";
import { type AppContext, systemCaller } from "../kernel/context.ts";
import { hmacSha256, safeEqual } from "../kernel/crypto.ts";
import { conflict, HelixError } from "../kernel/errors.ts";
import { type IntegrationRow, loadIntegration } from "./credentials.ts";
import { isTestFile } from "./diff-flags.ts";
import { recordCheck } from "./integration-checks.ts";
import { outbound } from "./outbound.ts";

export const GITHUB_API_URL = "https://api.github.com";
const API_VERSION = "2022-11-28";
const PAGE = 100;

/** A GitHub or GitHub Enterprise API and the credential to use with it. Never log or return one. */
export interface GitHub {
  ctx: AppContext;
  apiUrl: string;
  token: string;
  /** Where the credential comes from, so a refused one can be shown as broken. */
  integration: IntegrationRow;
}

/** One entry of what GitHub calls a validation failure, such as field "head" with code "invalid". */
interface Refusal {
  field: string;
  code: string;
}

/** Retrying helps only when GitHub was busy or unreachable, not when it said no. */
export class GitHubError extends HelixError {
  constructor(
    code: ApiErrorCode,
    message: string,
    /** Null when GitHub never answered. */
    readonly githubStatus: number | null,
    readonly retryable: boolean,
    readonly refusals: readonly Refusal[] = [],
    /** When GitHub's request limit ends, if it said so. The job queue waits until then. */
    readonly retryAt: Date | null = null,
  ) {
    super(code, message);
  }
}

/** GitHub does not know the branch a pull request should merge, for example because somebody deleted it there. */
export const isMissingBranch = (error: unknown): boolean =>
  error instanceof GitHubError &&
  error.githubStatus === 422 &&
  error.refusals.some(({ field, code }) => field === "head" && (code === "invalid" || code === "missing"));

/** The workspace's GitHub connection, or null when it has none. */
export async function connectedGitHub(
  ctx: AppContext,
  workspaceId: string,
  on: Database = ctx.db,
): Promise<GitHub | null> {
  const integration = await loadIntegration(ctx, workspaceId, "github", on);
  if (!integration?.secret) return null;
  const { apiUrl } = integration.config;
  return {
    ctx,
    apiUrl: typeof apiUrl === "string" && apiUrl ? apiUrl : GITHUB_API_URL,
    token: integration.secret,
    integration: integration.row,
  };
}

export async function requireGitHub(ctx: AppContext, workspaceId: string): Promise<GitHub> {
  const github = await connectedGitHub(ctx, workspaceId);
  if (!github) throw conflict("GitHub is not connected. Connect it under Integrations.");
  return github;
}

/**
 * The token for cloning and pushing over HTTPS, or null when `location` is not on the connected GitHub. A repository's
 * address is typed by a person, and the token must not be sent to any other host.
 */
export function gitTokenFor(github: GitHub | null, location: string): string | null {
  if (!github || !URL.canParse(location)) return null;
  const [api, remote] = [new URL(github.apiUrl), new URL(location)];
  return remote.protocol === api.protocol && remote.host === api.host.replace(/^api\./, "") ? github.token : null;
}

export function verifyGitHubSignature(secret: string, body: Buffer, header: unknown): boolean {
  return typeof header === "string" && safeEqual(`sha256=${hmacSha256(secret, body)}`, header);
}

/* ───────────── Requests ───────────── */

const word = z.string().max(100).catch("");
const errorBody = z.object({
  message: z.string().catch(""),
  errors: z
    .array(z.union([z.string(), z.object({ message: z.string().catch(""), resource: word, field: word, code: word })]))
    .catch([]),
});

const FIELD: Record<string, string> = { head: "branch", base: "base branch" };

/** GitHub often sends only a field and a code. This is what they mean. */
function inWords({ field, code }: Refusal): string {
  const name = FIELD[field] ?? field.replaceAll("_", " ");
  // For a branch "invalid" means that GitHub does not have it.
  if (FIELD[field] && ["invalid", "missing"].includes(code)) return `The ${name} does not exist on GitHub.`;
  if (code === "missing_field") return `The ${name} is missing.`;
  if (code === "already_exists") return `Something with the same ${name || "content"} already exists.`;
  if (code === "missing") return `The ${name || "resource"} does not exist.`;
  return name ? `GitHub did not accept the ${name}${code && code !== "custom" ? ` (${code})` : ""}.` : "";
}

/** Why GitHub said no: its own words where it used any. */
function explain(text: string): { because: string; refusals: Refusal[] } {
  try {
    const { message, errors } = errorBody.parse(JSON.parse(text));
    const said: string[] = [];
    const refusals: Refusal[] = [];
    const translated: string[] = [];
    for (const error of errors) {
      if (typeof error === "string") said.push(error);
      else {
        refusals.push({ field: error.field, code: error.code });
        if (error.message) said.push(error.message);
        else translated.push(inWords(error));
      }
    }
    // "Validation Failed" adds nothing once the reason is known.
    if (message && (translated.length === 0 || said.length > 0)) said.unshift(message);
    const quote = said.filter(Boolean).join(": ").slice(0, 500);
    const because = [quote && `GitHub said: ${quote}`, ...new Set(translated)].filter(Boolean).join(" ");
    return { because: because && ` ${because.slice(0, 700)}`, refusals };
  } catch {
    // A proxy in front of GitHub Enterprise may answer with HTML. The status alone still explains enough.
    return { because: "", refusals: [] };
  }
}

/** The end of a request limit. GitHub names either a wait in seconds or a moment. */
function limitEnds(headers: Record<string, unknown>): Date | null {
  const wait = Number(headers["retry-after"]);
  if (wait > 0) return new Date(Date.now() + wait * 1000);
  const reset = Number(headers["x-ratelimit-reset"]);
  return reset > 0 && headers["x-ratelimit-remaining"] === "0" ? new Date(reset * 1000) : null;
}

const LIMIT_WORDS = /\brate limit|abuse detection/i;
/** GitHub's documentation asks for at least a minute when it does not say how long. */
const UNKNOWN_LIMIT_MS = 60_000;

export const clockTime = (at: Date): string => `${at.toISOString().slice(11, 16)} UTC`;

function toError(status: number, headers: Record<string, unknown>, text: string, what: string): GitHubError {
  const { because, refusals } = explain(text);
  // The limit for doing much in a short time can come without any header, and only the words tell it from a refusal.
  const isLimit = headers["retry-after"] || headers["x-ratelimit-remaining"] === "0" || LIMIT_WORDS.test(because);
  if (status === 429 || (status === 403 && isLimit)) {
    const ends = limitEnds(headers);
    const when = ends ? `It resets at ${clockTime(ends)}.` : "Try again in a few minutes.";
    const retryAt = ends ?? new Date(Date.now() + UNKNOWN_LIMIT_MS);
    return new GitHubError("rate_limited", `GitHub's request limit is used up. ${when}`, status, true, [], retryAt);
  }
  if (status === 401)
    return new GitHubError(
      "conflict",
      "GitHub did not accept the stored token. It may have expired or been revoked. Reconnect GitHub under Integrations.",
      status,
      false,
    );
  if (status === 403)
    return new GitHubError("forbidden", `The GitHub token is not allowed to ${what}.${because}`, status, false);
  if (status === 404)
    return new GitHubError(
      "not_found",
      `GitHub could not ${what}: it does not exist, or the token has no access to it.`,
      status,
      false,
    );
  if (status === 409) return new GitHubError("stale", `GitHub could not ${what}.${because}`, status, false);
  if (status >= 500) return new GitHubError("unavailable", `GitHub is having problems (${status})`, status, true);
  return new GitHubError(
    status === 405 ? "conflict" : "bad_request",
    `GitHub could not ${what}.${because}`,
    status,
    false,
    refusals,
  );
}

/** Shows the connection as broken now, instead of when the regular check comes around. */
async function reportRefusedToken({ ctx, integration }: GitHub, { message }: GitHubError): Promise<void> {
  try {
    const { permissions } = integration;
    const outcome = { status: "error" as const, lastError: message, permissions };
    await recordCheck(ctx, systemCaller(integration.workspaceId), integration, outcome);
  } catch (error) {
    // The caller still has to hear that GitHub refused the token.
    ctx.log.warn({ err: error, integration: integration.id }, "could not record a refused token");
  }
}

/** Never call this inside a write: a refused token is recorded in a write of its own. `what` completes the sentence "GitHub could not …". */
async function call<T extends z.ZodType>(
  github: GitHub,
  what: string,
  response: T,
  path: string,
  options: { method?: "GET" | "POST" | "PUT"; body?: unknown; timeoutMs?: number } = {},
): Promise<z.output<T>> {
  const { method = "GET", body, timeoutMs } = options;
  let answer: Awaited<ReturnType<typeof outbound>>;
  try {
    answer = await outbound(github.ctx, `${github.apiUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${github.token}`,
        "x-github-api-version": API_VERSION,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      maxBytes: 20 * 1024 * 1024,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  } catch (error) {
    if (error instanceof HelixError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new GitHubError("unavailable", `HELIX could not reach GitHub: ${reason}`, null, true);
  }
  if (answer.status < 200 || answer.status >= 300) {
    const refused = toError(answer.status, answer.headers, answer.text, what);
    if (answer.status === 401) await reportRefusedToken(github, refused);
    throw refused;
  }
  try {
    return response.parse(JSON.parse(answer.text));
  } catch {
    throw new GitHubError(
      "unavailable",
      `GitHub sent an answer HELIX could not read while trying to ${what}`,
      null,
      true,
    );
  }
}

/** Follows pages until one is not full. `unwrap` finds the list inside a page. */
async function callAll<T extends z.ZodType, I>(
  github: GitHub,
  what: string,
  response: T,
  unwrap: (page: z.output<T>) => I[],
  path: string,
  maxPages: number,
): Promise<I[]> {
  const items: I[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const query = `${path.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`;
    const batch = unwrap(await call(github, what, response, `${path}${query}`));
    items.push(...batch);
    if (batch.length < PAGE) break;
  }
  return items;
}
const asIs = <T>(page: T[]) => page;

/** "owner/name" from settings, made safe for a path. */
function repoPath(name: string): string {
  const [owner, repo, ...rest] = name.split("/");
  if (!owner || !repo || rest.length > 0)
    throw new HelixError("bad_request", `"${name}" is not a GitHub repository name. Use the form owner/name.`);
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/* ───────────── Repositories ───────────── */

/** Someone waits for these answers in a dialog, so they are not waited for as long as a job would. */
const LOOKUP_TIMEOUT_MS = 4000;

const gitHubRepositorySchema = z.object({
  default_branch: z.string(),
  permissions: z.object({ push: z.boolean() }).optional(),
});

/** `canPush` is null when GitHub did not say. */
export async function getRepository(
  github: GitHub,
  repo: string,
): Promise<{ defaultBranch: string; canPush: boolean | null }> {
  const path = repoPath(repo);
  const options = { timeoutMs: LOOKUP_TIMEOUT_MS };
  const found = await call(github, `open the repository ${repo}`, gitHubRepositorySchema, path, options);
  return { defaultBranch: found.default_branch, canPush: found.permissions?.push ?? null };
}

export async function hasBranch(github: GitHub, repo: string, branch: string): Promise<boolean> {
  const path = `${repoPath(repo)}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`;
  try {
    await call(github, `open the branch ${branch}`, z.object({ name: z.string() }), path, {
      timeoutMs: LOOKUP_TIMEOUT_MS,
    });
    return true;
  } catch (error) {
    if (error instanceof GitHubError && error.githubStatus === 404) return false;
    throw error;
  }
}

/** Anyone can write on a public repository. Only its own people decide something there, or are heard. */
const DECIDERS = ["OWNER", "MEMBER", "COLLABORATOR"];

/* ───────────── Pull requests ───────────── */

export const gitHubPullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().default(false),
  merged_at: z.string().nullable(),
  merge_commit_sha: z.string().nullable(),
  html_url: z.string(),
  created_at: z.string(),
  user: z.object({ login: z.string() }).nullable(),
  // Missing in what older versions of GitHub Enterprise send.
  author_association: z.string().default("NONE"),
  // A fork that was deleted leaves `repo` null.
  head: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) }),
  additions: z.number().int().default(0),
  deletions: z.number().int().default(0),
  changed_files: z.number().int().default(0),
});

export interface RemotePullRequest {
  number: number;
  title: string;
  body: string;
  state: "draft" | "open" | "merged" | "closed";
  url: string;
  author: string;
  /** Whether the author has a say in the repository. Anyone can open a pull request on a public one. */
  isByMember: boolean;
  headBranch: string;
  baseBranch: string;
  headSha: string;
  /** The branch lives in this repository, not in a fork where anyone can choose its name. */
  sameRepository: boolean;
  additions: number;
  deletions: number;
  filesChanged: number;
  mergedAt: Date | null;
  mergeSha: string | null;
  createdAt: Date;
}

export function toRemotePullRequest(pr: z.output<typeof gitHubPullRequestSchema>): RemotePullRequest {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? "",
    state: pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open",
    url: pr.html_url,
    author: pr.user?.login ?? "ghost",
    isByMember: DECIDERS.includes(pr.author_association),
    headBranch: pr.head.ref,
    baseBranch: pr.base.ref,
    headSha: pr.head.sha,
    sameRepository: pr.head.repo?.full_name === pr.base.repo.full_name,
    additions: pr.additions,
    deletions: pr.deletions,
    filesChanged: pr.changed_files,
    mergedAt: pr.merged_at ? new Date(pr.merged_at) : null,
    // Before a merge this field holds GitHub's own test merge, which is not on any branch.
    mergeSha: pr.merged_at ? pr.merge_commit_sha : null,
    createdAt: new Date(pr.created_at),
  };
}

export async function getPullRequest(github: GitHub, repo: string, number: number): Promise<RemotePullRequest> {
  const path = `${repoPath(repo)}/pulls/${number}`;
  return toRemotePullRequest(await call(github, `open pull request #${number}`, gitHubPullRequestSchema, path));
}

/** Opens a pull request, or returns the one already open for this branch, so a retried job cannot fail on its own success. */
export async function createPullRequest(
  github: GitHub,
  repo: string,
  input: { title: string; body: string; head: string; base: string; draft: boolean },
): Promise<RemotePullRequest> {
  const path = `${repoPath(repo)}/pulls`;
  try {
    const created = await call(github, "open the pull request", gitHubPullRequestSchema, path, {
      method: "POST",
      body: input,
    });
    return toRemotePullRequest(created);
  } catch (error) {
    // Without a branch there cannot be an open pull request to look for either.
    if (!(error instanceof GitHubError) || error.githubStatus !== 422 || isMissingBranch(error)) throw error;
    const [owner = ""] = repo.split("/");
    const query = new URLSearchParams({ state: "open", head: `${owner}:${input.head}`, base: input.base });
    const listed = z.array(gitHubPullRequestSchema.pick({ number: true }));
    const [existing] = await call(github, "look for an open pull request", listed, `${path}?${query}`);
    if (!existing) throw error;
    return getPullRequest(github, repo, existing.number);
  }
}

/** Merges only if the branch still points at `sha`. */
export async function mergePullRequest(
  github: GitHub,
  repo: string,
  number: number,
  input: { sha: string; method: "merge" | "squash" },
): Promise<string> {
  const path = `${repoPath(repo)}/pulls/${number}/merge`;
  const response = z.object({ merged: z.literal(true), sha: z.string() });
  const merged = await call(github, `merge pull request #${number}`, response, path, {
    method: "PUT",
    body: { sha: input.sha, merge_method: input.method },
  });
  return merged.sha;
}

const fileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  patch: z.string().optional(),
});
const FILE_STATUS: Record<string, ChangedFile["status"]> = {
  added: "added",
  copied: "added",
  removed: "deleted",
  renamed: "renamed",
};

export async function listPullRequestFiles(github: GitHub, repo: string, number: number): Promise<ChangedFile[]> {
  const path = `${repoPath(repo)}/pulls/${number}/files`;
  const files = await callAll(github, `read the files of pull request #${number}`, z.array(fileSchema), asIs, path, 30);
  return files.map((file) => {
    // GitHub leaves the patch out for binary files, which have no line counts, and for very large ones, which do.
    const hidden = file.patch === undefined && file.status !== "renamed";
    const counted = file.additions + file.deletions > 0;
    return {
      path: file.filename,
      oldPath: file.previous_filename ?? null,
      status: FILE_STATUS[file.status] ?? "modified",
      additions: file.additions,
      deletions: file.deletions,
      binary: hidden && !counted,
      isTest: isTestFile(file.filename),
      outOfScope: false,
      patch: file.patch ?? null,
      truncated: hidden && counted,
    };
  });
}

const commitSchema = z.object({
  sha: z.string(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string() }).nullable(),
    committer: z.object({ date: z.string() }).nullable(),
  }),
});

export async function listPullRequestCommits(github: GitHub, repo: string, number: number): Promise<Commit[]> {
  const path = `${repoPath(repo)}/pulls/${number}/commits`;
  const commits = await callAll(
    github,
    `read the commits of pull request #${number}`,
    z.array(commitSchema),
    asIs,
    path,
    3,
  );
  return commits.map(({ sha, commit }) => ({
    sha,
    message: commit.message,
    author: commit.author?.name ?? "Unknown",
    committedAt: commit.committer?.date ?? new Date(0).toISOString(),
  }));
}

/* ───────────── Reviews ───────────── */

const DECISIONS = ["approved", "changes_requested", "dismissed"] as const;

const remoteText = {
  id: z.number().int(),
  body: z.string().nullish(),
  html_url: z.string().nullish(),
  author_association: z.string(),
  // Null once the account was deleted.
  user: z.object({ id: z.number().int(), login: z.string() }).nullable(),
};
export const gitHubReviewSchema = z.object({
  ...remoteText,
  state: z.string(),
  commit_id: z.string().nullish(),
  submitted_at: z.string().nullish(),
});
export const gitHubReviewCommentSchema = z.object({
  ...remoteText,
  path: z.string(),
  // Null when the line is gone from the newest version, and for a comment on a whole file.
  line: z.number().int().nullish(),
  original_line: z.number().int().nullish(),
  side: z.string().nullish(),
  commit_id: z.string(),
  original_commit_id: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
});

interface RemoteText {
  id: number;
  by: { id: string; name: string };
  body: string;
  url: string | null;
}
export interface RemoteReview extends RemoteText {
  /** Null when the person only commented. */
  decision: (typeof DECISIONS)[number] | null;
  headSha: string | null;
  submittedAt: Date;
  /** Whether the author has a say in the repository now. Without one, a review counts only if it was dismissed. */
  isByMember: boolean;
}
export interface RemoteReviewComment extends RemoteText {
  path: string;
  anchor: { path: string; line: number; side: "old" | "new"; sha: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

const dateOf = (text: string | null | undefined) => {
  const date = new Date(text ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? null : date;
};
const remoteTextSchema = z.object(remoteText);
const toRemoteText = (raw: z.output<typeof remoteTextSchema>): RemoteText => ({
  id: raw.id,
  by: raw.user ? { id: String(raw.user.id), name: raw.user.login } : { id: `review:${raw.id}`, name: "ghost" },
  body: raw.body?.trim() ?? "",
  url: raw.html_url && /^https?:\/\//.test(raw.html_url) ? raw.html_url : null,
});

/** Null for a review that was not sent yet. */
export function toRemoteReview(raw: z.output<typeof gitHubReviewSchema>): RemoteReview | null {
  const submittedAt = dateOf(raw.submitted_at);
  if (!submittedAt) return null;
  return {
    ...toRemoteText(raw),
    // Webhooks write states in small letters, the API in capitals.
    decision: DECISIONS.find((decision) => decision === raw.state.toLowerCase()) ?? null,
    headSha: raw.commit_id ?? null,
    submittedAt,
    isByMember: raw.user !== null && DECIDERS.includes(raw.author_association),
  };
}

/** Null for a comment by somebody who has no say in the repository. */
export function toRemoteReviewComment(raw: z.output<typeof gitHubReviewCommentSchema>): RemoteReviewComment | null {
  const [createdAt, updatedAt] = [dateOf(raw.created_at), dateOf(raw.updated_at)];
  if (!createdAt || !updatedAt || !DECIDERS.includes(raw.author_association)) return null;
  const line = raw.line ?? raw.original_line;
  const sha = raw.line ? raw.commit_id : (raw.original_commit_id ?? raw.commit_id);
  return {
    ...toRemoteText(raw),
    path: raw.path,
    anchor: line ? { path: raw.path, line, side: raw.side === "LEFT" ? "old" : "new", sha } : null,
    createdAt,
    updatedAt,
  };
}

export async function listReviews(github: GitHub, repo: string, number: number): Promise<RemoteReview[]> {
  const path = `${repoPath(repo)}/pulls/${number}/reviews`;
  const what = `read the reviews of pull request #${number}`;
  // The oldest come first, and the newest are the ones that count, so this must reach the end.
  const reviews = await callAll(github, what, z.array(gitHubReviewSchema), asIs, path, 50);
  return reviews.flatMap((review) => toRemoteReview(review) ?? []);
}

const permissionSchema = z.object({
  /** "admin", "write", "read" or "none". */
  permission: z.string(),
  user: z.object({ id: z.number().int() }).nullish(),
});

/**
 * Whether GitHub clearly says that somebody cannot write to the repository any more. The association in a review is not
 * enough for that: a member whose membership is private can look like an outsider there. False when there is no answer,
 * and for "not found", because GitHub does not say what that means here.
 */
export async function hasLostWriteAccess(
  github: GitHub,
  repo: string,
  person: { id: string; name: string },
): Promise<boolean> {
  const path = `${repoPath(repo)}/collaborators/${encodeURIComponent(person.name)}/permission`;
  try {
    const options = { timeoutMs: LOOKUP_TIMEOUT_MS };
    const { permission, user } = await call(github, "read who may write", permissionSchema, path, options);
    // Another person can have taken over the name.
    return ["none", "read"].includes(permission) && (!user || String(user.id) === person.id);
  } catch {
    return false;
  }
}

export async function listReviewComments(github: GitHub, repo: string, number: number): Promise<RemoteReviewComment[]> {
  const path = `${repoPath(repo)}/pulls/${number}/comments`;
  const what = `read the comments on pull request #${number}`;
  const comments = await callAll(github, what, z.array(gitHubReviewCommentSchema), asIs, path, 10);
  return comments.flatMap((comment) => toRemoteReviewComment(comment) ?? []);
}

/* ───────────── Deployments ───────────── */

export const gitHubDeploymentSchema = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  environment: z.string(),
  production_environment: z.boolean().nullish(),
  transient_environment: z.boolean().nullish(),
});
export const gitHubDeploymentStatusSchema = z.object({
  state: z.string(),
  environment_url: z.string().nullish(),
  target_url: z.string().nullish(),
});

export interface RemoteDeployment {
  sha: string;
  status: "success" | "failure";
  environment: string;
  url: string | null;
  isProduction: boolean | null;
}
const DEPLOYMENT_STATUS: Record<string, RemoteDeployment["status"]> = {
  success: "success",
  failure: "failure",
  error: "failure",
};

/** Null while nothing is decided. */
export function toRemoteDeployment(
  deployment: z.output<typeof gitHubDeploymentSchema>,
  reported: z.output<typeof gitHubDeploymentStatusSchema>,
): RemoteDeployment | null {
  const status = DEPLOYMENT_STATUS[reported.state];
  if (!status) return null;
  const url = [reported.environment_url, reported.target_url].find((link) => link && /^https?:\/\//.test(link));
  return {
    sha: deployment.sha,
    status,
    environment: deployment.environment.slice(0, 100),
    url: url?.slice(0, 1000) ?? null,
    // GitHub says "no" for every name except "production", unless the deployment says otherwise.
    isProduction: deployment.transient_environment ? false : deployment.production_environment || null,
  };
}

const DEPLOYMENTS_READ = 10;

/** How the newest deployment of a commit to each environment went. Empty when the token may not read deployments. */
export async function listDeployments(github: GitHub, repo: string, sha: string): Promise<RemoteDeployment[]> {
  const path = `${repoPath(repo)}/deployments`;
  const listed = z.array(gitHubDeploymentSchema.extend({ id: z.number().int() }));
  let deployments: z.output<typeof listed>;
  try {
    const query = `sha=${encodeURIComponent(sha)}&per_page=${DEPLOYMENTS_READ}`;
    deployments = await call(github, "read deployments", listed, `${path}?${query}`);
  } catch (error) {
    if (error instanceof GitHubError && error.githubStatus === 403 && !error.retryable) return [];
    throw error;
  }
  const newest = new Map<string, RemoteDeployment>();
  // GitHub lists the newest first, both the deployments and what was reported about each.
  for (const deployment of deployments) {
    if (newest.has(deployment.environment)) continue;
    const statuses = z.array(gitHubDeploymentStatusSchema);
    const reported = await call(
      github,
      "read a deployment",
      statuses,
      `${path}/${deployment.id}/statuses?per_page=${DEPLOYMENTS_READ}`,
    );
    const [result] = reported.flatMap((status) => toRemoteDeployment(deployment, status) ?? []);
    if (result) newest.set(deployment.environment, result);
  }
  return [...newest.values()];
}

/* ───────────── Checks ───────────── */

const checkRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      started_at: z.string().nullable(),
      completed_at: z.string().nullable(),
      output: z.object({ title: z.string().nullable(), summary: z.string().nullable() }).nullish(),
    }),
  ),
});
const statusesSchema = z.object({
  statuses: z.array(z.object({ context: z.string(), state: z.string(), description: z.string().nullable() })),
});

function runStatus(status: string, conclusion: string | null): EvidenceStatus {
  if (status !== "completed") return status === "in_progress" ? "running" : "pending";
  if (conclusion === "success") return "passed";
  return conclusion === "neutral" || conclusion === "skipped" ? "skipped" : "failed";
}
const COMMIT_STATUS: Record<string, EvidenceStatus> = { success: "passed", pending: "pending" };
const WORST_FIRST: EvidenceStatus[] = ["failed", "running", "pending", "passed", "skipped"];

export interface CombinedChecks {
  /** Null when nothing reported on this commit. */
  status: Exclude<EvidenceStatus, "stale"> | null;
  checks: CheckResult[];
}

/** Check runs (GitHub Actions and apps) and older commit statuses, as one answer for an exact commit. */
export async function getChecks(github: GitHub, repo: string, sha: string): Promise<CombinedChecks> {
  const commit = `${repoPath(repo)}/commits/${encodeURIComponent(sha)}`;
  const runs = await callAll(github, "read checks", checkRunsSchema, (p) => p.check_runs, `${commit}/check-runs`, 10);
  const statuses = await callAll(
    github,
    "read commit statuses",
    statusesSchema,
    (p) => p.statuses,
    `${commit}/status`,
    10,
  );
  const external = { kind: "external" as const, command: null, exitCode: null, baseline: null };
  const checks: CheckResult[] = [
    ...runs.map((run) => ({
      ...external,
      name: run.name,
      status: runStatus(run.status, run.conclusion),
      durationMs:
        run.started_at && run.completed_at
          ? Math.max(0, Date.parse(run.completed_at) - Date.parse(run.started_at))
          : null,
      output: run.output?.title ?? run.output?.summary?.slice(0, 2000) ?? null,
    })),
    ...statuses.map((status) => ({
      ...external,
      name: status.context,
      status: COMMIT_STATUS[status.state] ?? "failed",
      durationMs: null,
      output: status.description,
    })),
  ];
  const status = WORST_FIRST.find((candidate) => checks.some((check) => check.status === candidate)) ?? null;
  return { status: status as CombinedChecks["status"], checks };
}
