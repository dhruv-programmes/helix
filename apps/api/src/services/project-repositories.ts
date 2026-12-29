import { setTimeout as delay } from "node:timers/promises";
import type { RepositoryProvider } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";
import { badRequest } from "../kernel/errors.ts";
import type { Write } from "../kernel/write.ts";
import { connectedGitHub, type GitHub, GitHubError, getRepository, hasBranch } from "./github.ts";

/** POSIX (/srv/shop), Windows (C:\code\shop, C:/code/shop) or a network share (\\server\share\shop). */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/])/;
const OWNER_AND_NAME = /^([A-Za-z0-9][A-Za-z0-9_-]{0,99})\/([A-Za-z0-9._-]{1,100})$/;
const CONTROL_CHARACTERS = /\p{Cc}/u;

const invalid = (message: string) => badRequest(message, { location: message });

/** The API of github.com is at api.github.com; GitHub Enterprise serves it from the same host or api.<host>. */
const hostOfApi = (apiUrl: unknown) =>
  typeof apiUrl === "string" && URL.canParse(apiUrl) ? new URL(apiUrl).host.replace(/^api\./, "") : null;

/** The host of the workspace's own GitHub, or null when it has set none up. */
async function ownGitHubHost(w: Pick<Write, "tx" | "workspaceId">): Promise<string | null> {
  const [integration] = await w.tx
    .select({ config: schema.integrations.config, status: schema.integrations.status })
    .from(schema.integrations)
    .where(and(eq(schema.integrations.workspaceId, w.workspaceId), eq(schema.integrations.kind, "github")));
  return integration && integration.status !== "disabled" ? hostOfApi(integration.config.apiUrl) : null;
}

/**
 * Checks where a repository lives and returns the one form HELIX stores. "owner/name" means the connected GitHub.
 * Runners clone with its credential, so a full address may only point there or at github.com.
 */
export async function normalizeRepository(
  w: Pick<Write, "tx" | "workspaceId">,
  input: { provider: RepositoryProvider; name: string; location: string },
): Promise<{ name: string; location: string }> {
  const { provider, name } = input;
  // "Copy as path" on Windows puts quotes around it, and so does everyone who copies from a command.
  const location = input.location.replace(/^(["'])(.*)\1$/s, "$2").trim();
  if (CONTROL_CHARACTERS.test(location)) throw invalid("The address contains characters that are not allowed");
  if (provider === "local") {
    if (!ABSOLUTE_PATH.test(location))
      throw invalid("Enter the full path on the runner's machine, such as /srv/shop or C:\\code\\shop");
    return { name, location };
  }

  const own = await ownGitHubHost(w);
  let host = own ?? "github.com";
  let path = location;
  if (location.includes("://")) {
    const url = URL.canParse(location) ? new URL(location) : null;
    if (url?.protocol !== "https:") throw invalid("Enter owner/name or an https:// address");
    if (url.username || url.password)
      throw invalid("Remove the credentials from the address. HELIX uses the connected GitHub account.");
    host = url.host.replace(/^www\./, "");
    if (host !== "github.com" && host !== own)
      throw invalid(`${host} is not a connected GitHub server. Connect it under Integrations first.`);
    path = url.pathname.replace(/^\/+|\/+$/g, "");
  }
  const [, owner, repository] = OWNER_AND_NAME.exec(path.replace(/\.git$/i, "")) ?? [];
  if (!owner || !repository || /^\.+$/.test(repository)) throw invalid("Enter owner/name or an https:// address");
  return { name: `${owner}/${repository}`, location: `https://${host}/${owner}/${repository}.git` };
}

/** The connection, when this repository is on the GitHub it belongs to. Another host's repositories are unknown to it. */
async function connectionFor(ctx: AppContext, workspaceId: string, location: string): Promise<GitHub | null> {
  const github = await connectedGitHub(ctx, workspaceId);
  return github && URL.canParse(location) && new URL(location).host === hostOfApi(github.apiUrl) ? github : null;
}

/**
 * Asks the connected GitHub whether the repository and the branch exist, and refuses what does not. When GitHub does
 * not answer, or not to this question, nothing is known and nothing is refused. Must run outside a write.
 */
export async function assertOnGitHub(
  ctx: AppContext,
  workspaceId: string,
  { name, location, branch }: { name: string; location: string; branch: string },
): Promise<void> {
  let missing: { message: string; field: "location" | "defaultBranch" } | null = null;
  try {
    const github = await connectionFor(ctx, workspaceId, location);
    if (!github) return;
    const { defaultBranch } = await getRepository(github, name);
    if (!(await hasBranch(github, name, branch)))
      missing = {
        field: "defaultBranch",
        message:
          defaultBranch === branch
            ? `${name} has no branch ${branch} yet. Push a first commit to it, then link the repository.`
            : `${name} has no branch ${branch}. Its default branch is ${defaultBranch}.`,
      };
  } catch (error) {
    if (error instanceof GitHubError && error.githubStatus === 404)
      missing = {
        field: "location",
        message: `GitHub has no repository ${name} that the connected account can see. Check the name, or give the token access to it.`,
      };
    else ctx.log.warn({ err: error, repository: name }, "A repository was linked without asking GitHub about it");
  }
  if (missing) throw badRequest(missing.message, { [missing.field]: missing.message });
}

/** Long enough that a dialog asks once while someone fills it in, short enough to notice a changed permission. */
const PUSH_ANSWER_MS = 60_000;
const MAX_PUSH_ANSWERS = 500;
/** A preview is read while someone waits. A later answer is still kept, for the next one. */
const PREVIEW_WAIT_MS = 1000;
const pushAnswers = new WeakMap<AppContext, Map<string, { at: number; answer: Promise<boolean | null> }>>();

/** What GitHub says about pushing to this repository with the connected account. Null when it is not known in time. */
export function canPushTo(
  ctx: AppContext,
  repository: { id: string; workspaceId: string; name: string; location: string },
  connection: { updatedAt: Date },
): Promise<boolean | null> {
  const answers = pushAnswers.get(ctx) ?? new Map();
  pushAnswers.set(ctx, answers);
  const { id, workspaceId, name, location } = repository;
  // A new token or a new address is a new question.
  const key = [workspaceId, id, location, connection.updatedAt.getTime()].join(" ");
  const known = answers.get(key);
  if (known && Date.now() - known.at < PUSH_ANSWER_MS) return inTime(known.answer);
  if (answers.size >= MAX_PUSH_ANSWERS) answers.clear();
  const ask = async () => {
    const github = await connectionFor(ctx, workspaceId, location);
    return github && (await getRepository(github, name)).canPush;
  };
  const answer = ask().catch(() => null);
  answers.set(key, { at: Date.now(), answer });
  return inTime(answer);
}
const inTime = (answer: Promise<boolean | null>) =>
  Promise.race([answer, delay(PREVIEW_WAIT_MS, null, { ref: false })]);

/** Runners pass the branch to git, so it must be a branch name and never look like an option. */
export function assertBranchName(branch: string): void {
  const valid = !/^[-/.]|[\s~^:?*[\\]|\.\.|\/\/|@\{|(?:\.lock|[/.])$/.test(branch) && !CONTROL_CHARACTERS.test(branch);
  if (!valid) throw badRequest("That is not a valid branch name", { defaultBranch: "Not a branch name" });
}
