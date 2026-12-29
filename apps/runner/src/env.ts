import type { AgentKind } from "@helix/contracts";

export type Env = Record<string, string | undefined>;

/**
 * What every child process may see. Everything else, HELIX_* and git tokens included, is left out,
 * because the code an agent writes and the commands it runs are not trusted with the runner's secrets.
 */
const BASE = new Set([
  ...["PATH", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USER", "USERNAME", "LOGNAME", "SHELL"],
  ...[
    "COMSPEC",
    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "TEMP",
    "TMP",
    "TMPDIR",
    "OS",
    "TZ",
    "TERM",
    "LANG",
    "LANGUAGE",
  ],
  ...["APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ALLUSERSPROFILE", "PUBLIC", "NUMBER_OF_PROCESSORS"],
  ...["PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "PROCESSOR_ARCHITECTURE"],
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"],
  // Where toolchains live. None of these carries a credential.
  ...["JAVA_HOME", "ANDROID_HOME", "ANDROID_SDK_ROOT", "GOPATH", "GOROOT", "GOCACHE", "CARGO_HOME", "RUSTUP_HOME"],
  ...["PNPM_HOME", "NVM_DIR", "VOLTA_HOME", "FNM_DIR", "PYENV_ROOT", "RBENV_ROOT", "DOTNET_ROOT", "BUN_INSTALL"],
  ...["PLAYWRIGHT_BROWSERS_PATH", "COREPACK_HOME", "HOMEBREW_PREFIX"],
]);
const BASE_PREFIXES = ["LC_", "XDG_"];

/** Where git finds the settings of this machine. Only HELIX's own git commands and the agent's git use them. */
const GIT = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_SSL_CAINFO", "GIT_EXEC_PATH"];

/** How each agent signs in. Passed to that agent only. */
const PROVIDER: Record<AgentKind, readonly string[]> = {
  claude_code: [
    ...["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"],
    ...["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"],
    ...["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL"],
    ...["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_CUSTOM_HEADERS"],
    ...["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"],
    ...["AWS_REGION", "AWS_PROFILE", "AWS_BEARER_TOKEN_BEDROCK", "ANTHROPIC_VERTEX_PROJECT_ID", "CLOUD_ML_REGION"],
  ],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"],
  cursor: ["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN", "CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR"],
  command: [],
};

/** Environment variables are case-insensitive on Windows, but a copied object is not. */
export function readEnv(env: Env, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  if (process.platform !== "win32") return undefined;
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function pick(env: Env, allowed: (name: string) => boolean): Env {
  const upper = (name: string) => (process.platform === "win32" ? name.toUpperCase() : name);
  // Proxies are conventionally lower case on POSIX, so names in the base list match either way.
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => allowed(upper(name)) || (/_proxy$/.test(name) && allowed(name.toUpperCase())),
    ),
  );
}

const isBase = (name: string) => BASE.has(name) || BASE_PREFIXES.some((prefix) => name.startsWith(prefix));

/** For the repository's own commands. */
export const commandEnv = (env: Env): Env => ({ ...pick(env, isBase), CI: "true", NO_COLOR: "1" });

export const gitBaseEnv = (env: Env): Env => pick(env, (name) => isBase(name) || GIT.includes(name));

/** Names of extra variables, chosen by whoever runs the runner. Windows does not care how they are capitalised. */
const extraNames = (env: Env, setting: string): string[] =>
  (readEnv(env, setting) ?? "")
    .split(",")
    .map((name) => (process.platform === "win32" ? name.trim().toUpperCase() : name.trim()))
    .filter((name) => name !== "" && !/^HELIX_/i.test(name));

const providerNames = (env: Env, kind: AgentKind) => [
  ...PROVIDER[kind],
  ...extraNames(env, "HELIX_AGENT_ENV"),
  ...(kind === "command" ? extraNames(env, "HELIX_COMMAND_ENV") : []),
];

export function agentEnv(env: Env, kind: AgentKind): Env {
  const provider = providerNames(env, kind);
  return { ...pick(env, (name) => isBase(name) || GIT.includes(name) || provider.includes(name)), NO_COLOR: "1" };
}

/** Values that must never leave this machine, for exact redaction. */
export function secretValues(env: Env): string[] {
  const names = (Object.keys(PROVIDER) as AgentKind[]).flatMap((kind) => providerNames(env, kind));
  return names
    .filter((name) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|HEADERS/i.test(name))
    .flatMap((name) => readEnv(env, name) ?? []);
}
