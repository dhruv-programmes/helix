import { access, constants, mkdir, realpath, statfs } from "node:fs/promises";
import { AGENT_KIND_LABEL } from "@helix/contracts";
import { detectAgents } from "./agents/index.ts";
import { Api, ApiFailure, explainFailure } from "./api.ts";
import type { Config } from "./config.ts";
import { type Env, gitBaseEnv, secretValues } from "./env.ts";
import { MIN_GIT } from "./git.ts";
import { findProgram, run } from "./process.ts";
import { Redactor } from "./redact.ts";
import { platformName, TIMING } from "./runner.ts";
import { VERSION } from "./version.ts";

type Finding = readonly [level: "ok" | "note" | "fail", text: string];

const MIN_NODE = 22;
const LOW_DISK_BYTES = 5 * 1024 ** 3;

async function checkGit(env: Env): Promise<Finding> {
  const git = await findProgram("git", env);
  if (!git) return ["fail", "git was not found. Install it from https://git-scm.com and make sure it is on the PATH."];
  let output = "";
  await run(git, ["--version"], {
    cwd: process.cwd(),
    env: gitBaseEnv(env),
    timeoutMs: 10_000,
    onStdout: (chunk) => (output += chunk),
  });
  const [, major = "0", minor = "0"] = /(\d+)\.(\d+)/.exec(output) ?? [];
  const [wantMajor, wantMinor] = MIN_GIT;
  const isRecent = Number(major) > wantMajor || (Number(major) === wantMajor && Number(minor) >= wantMinor);
  return isRecent
    ? ["ok", `git ${major}.${minor}`]
    : [
        "fail",
        `git ${major}.${minor} is too old. HELIX needs ${MIN_GIT.join(".")} or later to keep tokens out of files and command lines.`,
      ];
}

async function checkWorkDir(workDir: string): Promise<Finding> {
  try {
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    await access(workDir, constants.W_OK);
    const { bavail, bsize } = await statfs(workDir);
    const free = bavail * bsize;
    const size = `${(free / 1024 ** 3).toFixed(1)} GB free`;
    return free < LOW_DISK_BYTES
      ? ["note", `${workDir} has only ${size}. Clones and dependencies need room, so consider another --work-dir.`]
      : ["ok", `${workDir} is writable, ${size}`];
  } catch (error) {
    return ["fail", `${workDir} cannot be written: ${explainFailure(error)}. Choose another folder with --work-dir.`];
  }
}

async function checkAllowed(paths: readonly string[]): Promise<Finding[]> {
  if (paths.length === 0)
    return [
      [
        "note",
        "No local repositories are allowed. GitHub repositories work. To use a folder on this machine, add --allow-path <folder>.",
      ],
    ];
  return Promise.all(
    paths.map(
      async (path): Promise<Finding> =>
        (await realpath(path).catch(() => null))
          ? ["ok", `Local repositories are allowed inside ${path}`]
          : ["fail", `${path} is allowed, but it does not exist. Check the spelling of --allow-path.`],
    ),
  );
}

async function checkConnection(
  url: string | null,
  token: string | null,
  hello: Parameters<typeof connect>[2],
): Promise<Finding> {
  if (!url) return ["note", "The connection was not checked, because neither --url nor HELIX_URL is set."];
  if (!token) return ["note", "The connection was not checked, because HELIX_RUNNER_TOKEN is not set."];
  return connect(url, token, hello);
}

async function connect(
  url: string,
  token: string,
  hello: { capabilities: Awaited<ReturnType<typeof detectAgents>>; maxConcurrency: number },
): Promise<Finding> {
  const api = new Api({ url, token, retryMs: TIMING.retryMs });
  try {
    const { name, environment } = await api.call(
      "hello",
      // No work can be done after this, so the runner must not appear as online.
      { version: VERSION, platform: platformName(), checking: true, ...hello },
      { timeoutMs: 10_000 },
    );
    return ["ok", `${url} knows this runner as "${name}" (${environment})`];
  } catch (error) {
    if (error instanceof ApiFailure && (error.status === 401 || error.status === 403))
      return [
        "fail",
        `${url} does not accept the token. Add a runner in HELIX under Agents and use the token it shows.`,
      ];
    return [
      "fail",
      `${url} cannot be reached: ${explainFailure(error)}. Check the address, and any proxy or firewall in between.`,
    ];
  }
}

/** Looks at everything a run needs and says what to do about what is missing. True when nothing stands in the way. */
export async function doctor(
  config: Omit<Config, "url" | "token"> & { url: string | null; token: string | null },
  env: Env,
  write: (line: string) => void,
): Promise<boolean> {
  const redactor = new Redactor([config.token, ...secretValues(env)]);
  let healthy = true;
  const report = ([level, text]: Finding) => {
    if (level === "fail") healthy = false;
    write(redactor.text(`${{ ok: "ok   ", note: "note ", fail: "fail " }[level]} ${text}\n`));
  };

  const node = process.versions.node;
  report(
    Number(node.split(".", 1)[0]) >= MIN_NODE
      ? ["ok", `Node.js ${node}`]
      : ["fail", `Node.js ${node} is too old. Install version ${MIN_NODE} or later from https://nodejs.org.`],
  );
  report(await checkGit(env));
  report(await checkWorkDir(config.workDir));
  for (const finding of await checkAllowed(config.allowPaths)) report(finding);

  const agents = await detectAgents(env, process.cwd(), config.agents);
  for (const { kind, available, version, note } of agents) {
    const label = AGENT_KIND_LABEL[kind];
    if (available) report(["ok", `${label}: ${version ?? note ?? "installed"}`]);
    if (note && (version || !available)) report(["note", `${label}: ${note}`]);
  }
  if (!agents.some(({ kind, available }) => available && kind !== "command"))
    report([
      "note",
      "None of the known coding agents is installed, so only custom commands can run. Install one here and sign in to it.",
    ]);
  report(await checkConnection(config.url, config.token, { capabilities: agents, maxConcurrency: config.concurrency }));
  return healthy;
}
