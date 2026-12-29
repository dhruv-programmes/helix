import { homedir, hostname } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AGENT_KINDS, type AgentKind } from "@helix/contracts";
import { type Env, readEnv } from "./env.ts";

export interface Config {
  url: string;
  token: string;
  /** Shown in this runner's own log. The name people see in HELIX was chosen when the runner was added there. */
  name: string;
  concurrency: number;
  workDir: string;
  allowPaths: string[];
  /** Null means every agent that is found. */
  agents: AgentKind[] | null;
}

export type Command =
  | { command: "run"; config: Config; warnings: string[] }
  | { command: "doctor"; config: Omit<Config, "url" | "token"> & { url: string | null; token: string | null } }
  | { command: "help" }
  | { command: "version" };

/** Something the person typed is wrong. The message is the whole answer, so no stack is shown. */
export class UsageError extends Error {}

export const HELP = `Runs coding agents for HELIX on this machine. It only calls out, so no port has to be open.

  helix-runner --url https://helix.example.com
  helix-runner doctor

Options                       Environment            Default
  --url <address>             HELIX_URL              required
  --token <hlx_run_...>       HELIX_RUNNER_TOKEN     required, better set in the environment
  --name <name>                                      this machine's name, for the log
  --concurrency <n>                                  1, how many agents work at once (up to 32). Approved
                                                     work is pushed and merged next to them.
  --work-dir <folder>         HELIX_WORK_DIR         ~/.helix-runner
  --allow-path <folder>       HELIX_ALLOW_PATHS      none. Local repositories are used only inside these folders.
                                                     Repeat the option, or separate folders with "${delimiter}"
  --agents <list>             HELIX_AGENTS           every agent found here. A comma-separated list of
                                                     ${AGENT_KINDS.join(", ")}
  --version, --help

  HELIX_AGENT_ENV             Names of extra variables every agent may see, separated by commas. For example
                              the key of your own model provider.
  HELIX_COMMAND_ENV           The same, for custom command agents only.
`;

const expandHome = (path: string): string =>
  resolve(/^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path);

function parseUrl(value: string): string {
  if (!URL.canParse(value))
    throw new UsageError(`"${value}" is not an address. It should look like https://helix.example.com.`);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw new UsageError("The address of HELIX has to start with https:// or http://.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

const isLoopback = (url: string) =>
  /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|.+\.localhost)$/.test(new URL(url).hostname);

export function readCommand(argv: string[], env: Env): Command {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    throw new UsageError(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { command: "help" };
  if (values.version) return { command: "version" };
  if (positionals.length > 1 || (positionals[0] && positionals[0] !== "doctor"))
    throw new UsageError(`Unknown command "${positionals.join(" ")}".\n\n${HELP}`);

  const concurrency = Number(values.concurrency ?? 1);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32)
    throw new UsageError("--concurrency takes a whole number from 1 to 32.");
  const allowed = values["allow-path"] ?? (readEnv(env, "HELIX_ALLOW_PATHS") ?? "").split(delimiter).filter(Boolean);
  const agents = (values.agents ?? readEnv(env, "HELIX_AGENTS") ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter(Boolean);
  const unknown = agents.find((kind) => !AGENT_KINDS.some((known) => known === kind));
  if (unknown) throw new UsageError(`"${unknown}" is not an agent. --agents takes any of ${AGENT_KINDS.join(", ")}.`);
  const url = values.url ?? readEnv(env, "HELIX_URL");
  const token = (values.token ?? readEnv(env, "HELIX_RUNNER_TOKEN"))?.trim();
  const shared = {
    name: values.name ?? hostname(),
    concurrency,
    workDir: expandHome(values["work-dir"] ?? readEnv(env, "HELIX_WORK_DIR") ?? "~/.helix-runner"),
    allowPaths: allowed.map(expandHome),
    agents: agents.length > 0 ? (agents as AgentKind[]) : null,
  };
  if (positionals[0] === "doctor")
    return { command: "doctor", config: { ...shared, url: url ? parseUrl(url) : null, token: token || null } };

  if (!url) throw new UsageError(`Tell the runner where HELIX is, with --url or HELIX_URL.\n\n${HELP}`);
  const address = parseUrl(url);
  if (!token) throw new UsageError("Set HELIX_RUNNER_TOKEN to the token HELIX showed when you added this runner.");
  if (!token.startsWith("hlx_run_"))
    throw new UsageError(
      "That is not a runner token. Runner tokens start with hlx_run_. Add a runner under Agents to get one.",
    );
  const warnings: string[] = [];
  if (values.token !== undefined)
    warnings.push(
      "The token was passed as an option, so other programs on this machine can read it in the process list. Set HELIX_RUNNER_TOKEN instead.",
    );
  if (address.startsWith("http:") && !isLoopback(address))
    warnings.push(
      `${address} is not encrypted, so the token and your code travel in the clear. Use https:// if you can.`,
    );
  return { command: "run", config: { ...shared, url: address, token }, warnings };
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      url: { type: "string" },
      token: { type: "string" },
      name: { type: "string" },
      concurrency: { type: "string" },
      "work-dir": { type: "string" },
      "allow-path": { type: "string", multiple: true },
      agents: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
