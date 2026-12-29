import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Agent,
  type AgentPermissions,
  DEFAULT_AGENT_PERMISSIONS,
  DEFAULT_EXECUTION_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  type Project,
} from "@helix/contracts";
import { type Api, unique } from "./helix.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=HELIX test", "-c", "user.email=test@helix.test", ...args], {
    cwd: folder,
    encoding: "utf8",
  }).trim();

export interface Workshop {
  project: Project;
  agent: Agent;
  /** A file as it is on the main branch now. */
  read: (path: string) => string;
  close: () => Promise<void>;
}

/**
 * A project of its own with a real git repository, a real runner process and a scripted agent. Its test fails until
 * the sum is right, so what HELIX says about the fix can be checked against the truth.
 */
export async function workshop(
  api: Api,
  baseURL: string,
  manner: "honest" | "boastful" | "unsure",
  permissions: Partial<AgentPermissions> = { pushBranch: true, openPullRequest: true },
): Promise<Workshop> {
  const mark = unique();
  const root = join(tmpdir(), `helix-e2e-${mark}`);
  const folder = join(root, "shop");
  const files = {
    "src/sum.mjs": "export const sum = (a, b) => a - b;\n",
    "check.mjs":
      'import { sum } from "./src/sum.mjs";\nconsole.log("sum(2, 3) is", sum(2, 3));\nprocess.exit(sum(2, 3) === 5 ? 0 : 1);\n',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  git(folder, "init", "--quiet", "--initial-branch=main");
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "-m", "Start");
  // Nobody has the branch checked out, so a merge may move it.
  git(folder, "checkout", "--quiet", "--detach");

  const project = await api.call("projects.create", {
    body: {
      key: `T${mark.slice(0, 4).toUpperCase()}`,
      name: `Totals ${mark}`,
      description: "",
      hue: 200,
      leadId: null,
    },
  });
  await api.call("repositories.create", {
    params: { id: project.id },
    body: {
      provider: "local",
      name: "shop",
      location: folder,
      defaultBranch: "main",
      config: { ...DEFAULT_REPOSITORY_CONFIG, testCommand: "node check.mjs" },
    },
  });
  const { runner, secret } = await api.call("runners.create", {
    body: { name: `Workbench ${mark}`, environment: "local" },
  });
  const agent = await api.call("agents.create", {
    body: {
      name: `Scripted ${mark}`,
      kind: "command",
      model: null,
      command: ["node", join(here, "fixtures", "agent.mjs"), manner, "{workdir}", "{prompt_file}"],
      instructions: "",
      permissions: { ...DEFAULT_AGENT_PERMISSIONS, ...permissions },
      limits: DEFAULT_EXECUTION_LIMITS,
      enabled: true,
    },
  });

  const child: ChildProcess = spawn(
    process.execPath,
    ["--import", "tsx", "src/main.ts", "--allow-path", root, "--work-dir", join(root, "work")],
    {
      cwd: join(here, "..", "apps", "runner"),
      env: { ...process.env, HELIX_URL: baseURL, HELIX_RUNNER_TOKEN: secret },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  child.stdout?.on("data", (chunk) => {
    log += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    log += chunk;
  });
  const close = async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  for (let i = 0; ; i++) {
    const { tables } = await api.call("sync.bootstrap");
    if (tables.runners.some((row) => row.id === runner.id && row.online)) break;
    if (i === 60 || child.exitCode !== null) {
      await close();
      throw new Error(`The runner did not connect.\n${log}`);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  return { project, agent, close, read: (path) => git(folder, "show", `main:${path}`) };
}
