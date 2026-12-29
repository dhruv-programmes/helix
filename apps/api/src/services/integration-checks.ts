import type { Integration, IntegrationKind } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { AppContext, Caller } from "../kernel/context.ts";
import { badRequest, found, HelixError } from "../kernel/errors.ts";
import { toIntegration } from "../kernel/serialize.ts";
import { type Write, write } from "../kernel/write.ts";
import { DEFAULT_ANTHROPIC_MODEL } from "./ai-provider.ts";
import type { IntegrationRow } from "./credentials.ts";
import { mailTransport } from "./email.ts";
import { BlockedAddressError, type OutboundResponse, outbound, parseOutboundUrl } from "./outbound.ts";

type Permission = Integration["permissions"][number];
type Config = Record<string, unknown>;
export interface CheckResult {
  /** Who the credential belongs to, for the connection's default name. */
  account: string | null;
  permissions: Permission[];
}

const TIMEOUT_MS = 10_000;
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Fill this in")
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, "Use a single line of text");

/** Strict, because config is sent to every member: a password typed into the wrong field must be refused, not stored. */
const githubConfig = z.strictObject({ apiUrl: line(500).default("https://api.github.com") });
const emailConfig = z.strictObject({
  host: line(255).regex(/^[\w.:-]+$/, "Enter a host name such as smtp.example.com"),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  username: line(320).optional(),
  from: line(320).regex(
    /^(?:[^<>]*<[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/,
    "Enter an address such as HELIX <helix@example.com>",
  ),
});
const aiConfig = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("anthropic"),
    baseUrl: line(500).default("https://api.anthropic.com"),
    model: line(200).default(DEFAULT_ANTHROPIC_MODEL),
  }),
  z.strictObject({ provider: z.literal("openai_compatible"), baseUrl: line(500), model: line(200) }),
]);
const schemas = { github: githubConfig, email: emailConfig, ai: aiConfig };

/** An address that will receive a credential. */
function credentialUrl(ctx: AppContext, input: string, field: string): string {
  const url = parseOutboundUrl(ctx, input, `config.${field}`);
  if (url.protocol === "http:" && !ctx.config.allowPrivateNetwork)
    throw badRequest("Use an https address, so the credential is not sent in the clear", {
      [`config.${field}`]: "Must start with https",
    });
  if (url.search || url.hash)
    throw badRequest("Enter the address without a query", { [`config.${field}`]: "Contains a query" });
  return url.href.replace(/\/+$/, "");
}

/** Checks what a person typed and returns the form that is stored. */
export function parseIntegrationConfig(ctx: AppContext, kind: IntegrationKind, input: Config): Config {
  const parsed = schemas[kind].safeParse(input);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const unknown = issue.code === "unrecognized_keys" ? issue.keys : null;
      for (const key of unknown ?? [issue.path.join(".")])
        fields[["config", key].filter(Boolean).join(".")] ??= unknown
          ? "Not a setting of this integration"
          : issue.message;
    }
    const [[field, message] = ["config", "Invalid"]] = Object.entries(fields);
    throw badRequest(`${field.replace(/^config\./, "")}: ${message}`, fields);
  }
  const config: Config = { ...parsed.data };
  if (kind === "github") config.apiUrl = credentialUrl(ctx, String(config.apiUrl), "apiUrl");
  if (kind === "ai")
    config.baseUrl = credentialUrl(ctx, String(config.baseUrl), "baseUrl").replace(
      config.provider === "anthropic" ? /\/v1$/ : /\/chat\/completions$/,
      "",
    );
  return config;
}

/** Where the credential is sent, and how safely. While this stays the same, a stored credential may be reused. */
export function credentialTarget(kind: IntegrationKind, config: Config): string {
  if (kind === "github") return String(config.apiUrl);
  if (kind === "ai") return String(config.baseUrl);
  return [config.host, config.port, config.secure].join(" ");
}

/** Asks a service with the credential. Its own error text is not passed on, because some echo part of the key. */
async function ask(ctx: AppContext, url: string, headers: Record<string, string>): Promise<OutboundResponse> {
  const { host } = new URL(url);
  try {
    return await outbound(ctx, url, { headers: { accept: "application/json", ...headers }, timeoutMs: TIMEOUT_MS });
  } catch (error) {
    if (error instanceof HelixError) throw error;
    if (error instanceof BlockedAddressError) throw badRequest(error.message);
    const { name, code } = error as { name?: string; code?: string };
    if (code === "ERR_INVALID_CHAR")
      throw badRequest("The credential contains characters that cannot be sent. Copy it again.", {
        secret: "Invalid characters",
      });
    const why = name === "TimeoutError" || code === "ABORT_ERR" ? "it did not answer in time" : (code ?? "no answer");
    throw badRequest(`HELIX could not reach ${host}: ${why}. Check the address and try again.`);
  }
}

function json(response: OutboundResponse): unknown {
  try {
    return JSON.parse(response.text);
  } catch {
    return null;
  }
}

/* ───────────── GitHub ───────────── */

export const githubHeaders = (token: string) => ({
  accept: "application/vnd.github+json",
  authorization: `Bearer ${token}`,
  "x-github-api-version": "2022-11-28",
});

function refuseGitHub({ status, headers }: OutboundResponse): never {
  if (status === 401)
    throw badRequest("GitHub did not accept this token. It may be mistyped, expired or revoked.", {
      secret: "Not accepted",
    });
  if (status === 429 || (status === 403 && headers["x-ratelimit-remaining"] === "0")) {
    const reset = Number(headers["x-ratelimit-reset"]);
    const when = reset ? ` It resets at ${new Date(reset * 1000).toISOString().slice(11, 16)} UTC.` : "";
    throw badRequest(`This token's GitHub request limit is used up.${when} Try again then.`);
  }
  if (status === 403)
    throw badRequest("GitHub refused this token. Use a personal access token that has access to your repositories.", {
      secret: "Refused",
    });
  throw badRequest(
    `That address does not answer like GitHub's API (status ${status}). For GitHub Enterprise Server it ends with /api/v3.`,
    { "config.apiUrl": "Not GitHub's API" },
  );
}

async function checkGitHub(ctx: AppContext, apiUrl: string, token: string): Promise<CheckResult> {
  const response = await ask(ctx, `${apiUrl}/user`, githubHeaders(token));
  const user = z.object({ login: z.string() }).safeParse(json(response));
  if (response.status !== 200 || !user.success) refuseGitHub(response);
  const account = user.data.login;
  const header = response.headers["x-oauth-scopes"];
  if (typeof header === "string") {
    const scopes = header.split(",").map((scope) => scope.trim());
    const all = scopes.includes("repo");
    const some = all || scopes.includes("public_repo");
    const reach = all || !some ? "" : " (public repositories only)";
    return {
      account,
      permissions: [
        { label: "Read private repositories", granted: all },
        { label: `Push branches${reach}`, granted: some },
        { label: `Open and merge pull requests${reach}`, granted: some },
        { label: "Change GitHub Actions workflow files", granted: scopes.includes("workflow") },
      ],
    };
  }
  // Fine-grained tokens do not list what they may do. Reading can be tried; writing cannot without changing something.
  const repositories = await ask(ctx, `${apiUrl}/user/repos?per_page=1`, githubHeaders(token));
  return {
    account,
    permissions: [
      { label: "List your repositories", granted: repositories.status === 200 },
      {
        label: "Push branches and open pull requests: GitHub does not say in advance for this kind of token",
        granted: false,
      },
    ],
  };
}

/**
 * True only when GitHub listed what the token may do and pushing is not part of it. A fine-grained token does not say,
 * which its label above records, and what is unknown is not reported as missing.
 */
export const cannotPush = (permissions: readonly { label: string; granted: boolean }[]) =>
  permissions.some(({ label, granted }) => label === "Push branches" && !granted);

const gitHubRepositories = z.array(
  z.object({
    full_name: z.string(),
    clone_url: z.string(),
    default_branch: z.string(),
    private: z.boolean(),
    permissions: z.object({ push: z.boolean() }).optional(),
  }),
);
const PAGE = 100;
const MAX_PAGES = 10;

/** Repositories the token can see, most recently pushed first. */
export async function listGitHubRepositories(ctx: AppContext, apiUrl: string, token: string) {
  const repositories: z.output<typeof gitHubRepositories> = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${apiUrl}/user/repos?sort=pushed&per_page=${PAGE}&page=${page}`;
    const response = await ask(ctx, url, githubHeaders(token));
    const batch = gitHubRepositories.safeParse(json(response));
    if (response.status !== 200 || !batch.success) refuseGitHub(response);
    repositories.push(...batch.data);
    if (batch.data.length < PAGE) break;
  }
  return repositories.map((repository) => ({
    name: repository.full_name,
    location: repository.clone_url,
    defaultBranch: repository.default_branch,
    private: repository.private,
    canPush: repository.permissions?.push ?? false,
  }));
}

/* ───────────── Email ───────────── */

async function checkEmail(ctx: AppContext, input: Config, password: string | null): Promise<CheckResult> {
  const { host, port, secure, username, from } = emailConfig.parse(input);
  if (username && !password)
    throw badRequest("Enter the password for this mail account", { secret: "Needed with a user name" });
  let transport: Awaited<ReturnType<typeof mailTransport>> | null = null;
  try {
    transport = await mailTransport(ctx, { host, port, secure, username }, password, TIMEOUT_MS);
    await transport.verify();
  } catch (error) {
    if (error instanceof BlockedAddressError) throw badRequest(error.message, { "config.host": "Private address" });
    const { code = "" } = error as { code?: string };
    if (code === "EAUTH" || code === "ENOAUTH")
      throw badRequest("The mail server did not accept this user name and password", { secret: "Not accepted" });
    if (code === "ETLS" || code === "EREQUIRETLS")
      throw badRequest(
        `The mail server on port ${port} does not offer an encrypted connection HELIX can use. Try port 465 with TLS on, or 587 with it off.`,
        { "config.port": "No encryption" },
      );
    throw badRequest(
      `HELIX could not reach a mail server at ${host} on port ${port}${code ? ` (${code})` : ""}. Check the host, the port and whether TLS is on.`,
      { "config.host": "No answer" },
    );
  } finally {
    transport?.close();
  }
  return { account: username ?? null, permissions: [{ label: `Send email as ${from}`, granted: true }] };
}

/* ───────────── AI provider ───────────── */

function refuseAi({ status }: OutboundResponse): never {
  if (status === 401 || status === 403)
    throw badRequest("The AI provider did not accept this key", { secret: "Not accepted" });
  if (status === 429) throw badRequest("The AI provider is limiting requests. Wait a moment and try again.");
  if (status >= 500) throw badRequest(`The AI provider has a problem (status ${status}). Try again later.`);
  throw badRequest(`That address does not answer like this provider's API (status ${status})`, {
    "config.baseUrl": "Unexpected answer",
  });
}

/** Looks the model up instead of asking it something, so a check costs nothing. */
async function checkAi(ctx: AppContext, input: Config, key: string | null): Promise<CheckResult> {
  const { provider, baseUrl, model } = aiConfig.parse(input);
  if (provider === "anthropic") {
    if (!key) throw badRequest("Enter an API key", { secret: "Needed" });
    const response = await ask(ctx, `${baseUrl}/v1/models/${encodeURIComponent(model)}`, {
      "x-api-key": key,
      "anthropic-version": "2026-10-21",
    });
    if (response.status === 404)
      throw badRequest(`This key has no access to a model called "${model}"`, { "config.model": "Not available" });
    if (response.status === 400)
      throw badRequest(
        "Anthropic refused this key. Use one that belongs to a single workspace, in an organization that is active.",
        {
          secret: "Refused",
        },
      );
    const found = z.object({ id: z.string(), lifecycle: z.string().optional() }).safeParse(json(response));
    if (response.status !== 200 || !found.success) refuseAi(response);
    if (found.data.lifecycle === "retired")
      throw badRequest(`"${model}" has been retired. Choose a current model.`, { "config.model": "Retired" });
    return { account: null, permissions: [{ label: `Ask ${model} questions`, granted: true }] };
  }
  const response = await ask(ctx, `${baseUrl}/models`, key ? { authorization: `Bearer ${key}` } : {});
  const list = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(json(response));
  if (response.status !== 200 || !list.success) refuseAi(response);
  // Some gateways accept models they do not list, so a missing one is shown rather than refused.
  const listed = list.data.data.some(({ id }) => id === model);
  return {
    account: null,
    permissions: [
      {
        label: listed ? `Ask ${model} questions` : `Ask ${model} questions: the provider does not list this model`,
        granted: listed,
      },
    ],
  };
}

/* ───────────── Shared ───────────── */

/** Tries the credential against its service. Throws an error that says what to fix and never contains the credential. */
export async function checkIntegration(
  ctx: AppContext,
  kind: IntegrationKind,
  config: Config,
  secret: string | null,
): Promise<CheckResult> {
  if (kind === "email") return checkEmail(ctx, config, secret);
  if (kind === "ai") return checkAi(ctx, config, secret);
  if (!secret) throw badRequest("Enter a GitHub access token", { secret: "Needed" });
  return checkGitHub(ctx, String(config.apiUrl), secret);
}

/** The people who can fix a broken connection. */
export async function adminIds(w: Write): Promise<string[]> {
  const rows = await w.tx
    .select({ id: schema.memberships.userId })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.workspaceId, w.workspaceId),
        eq(schema.memberships.active, true),
        inArray(schema.memberships.role, ["owner", "admin"]),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * Stores whether the connection in `row` works, and tells the admins once when it stops working. Used by the regular
 * check, and by any call that finds out earlier. Never call it inside another write.
 */
export async function recordCheck(
  ctx: AppContext,
  caller: Caller,
  row: IntegrationRow,
  outcome: Pick<IntegrationRow, "status" | "lastError" | "permissions">,
): Promise<IntegrationRow> {
  const t = schema.integrations;
  return write(ctx, caller, async (w) => {
    const [locked] = await w.tx
      .select()
      .from(t)
      .where(and(eq(t.workspaceId, row.workspaceId), eq(t.kind, row.kind)))
      .for("update");
    const current = found(locked, "Integration");
    // Someone saved other settings while these were being checked, so this result is not about them.
    if (current.id !== row.id || current.updatedAt.getTime() !== row.updatedAt.getTime()) return current;
    const [updated] = await w.tx
      .update(t)
      .set({ ...outcome, lastCheckedAt: new Date() })
      .where(eq(t.id, row.id))
      .returning();
    const saved = found(updated, "Integration");
    w.upsert("integrations", toIntegration(saved));
    // Compared with the locked row: several calls can find out at the same moment.
    if (current.status === "connected" && saved.status === "error")
      await w.notify(await adminIds(w), {
        kind: "system",
        title: `${saved.name} stopped working`,
        body: saved.lastError ?? "",
        subject: { type: "integration", id: saved.id },
      });
    if (caller.userId || caller.tokenId)
      await w.audit(
        "integration.checked",
        { type: "integration", id: saved.id },
        { kind: saved.kind, status: saved.status },
      );
    return saved;
  });
}
