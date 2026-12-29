import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { AGENT_FILES_FOLDER, type RunnerExecuteJob } from "@helix/contracts";
import { ApiFailure, isTransient } from "../api.ts";
import { removeFolder } from "../files.ts";
import type { Git } from "../git.ts";
import type { Workspace } from "../workspaces.ts";
import type { JobContext } from "./context.ts";

/** Paths come from the server and become file names. */
const SAFE_PATH = new RegExp(
  `^${AGENT_FILES_FOLDER.replace(".", "\\.")}/\\d{1,3}(?:-[A-Za-z0-9-]{1,50})?(?:\\.[a-z0-9]{1,10})?$`,
);

/**
 * Puts the pictures and files of the issue into the working copy, where the brief says they are. An agent can read
 * there without asking, whatever its sandbox. Returns the paths that are missing, so that the agent can be told.
 */
export async function bringIssueFiles(
  job: RunnerExecuteJob,
  context: JobContext,
  { git, path }: Workspace,
): Promise<string[]> {
  if (job.files.length === 0) return [];
  const { events } = context;
  const everything = job.files.map((file) => file.path);
  const folder = join(path, AGENT_FILES_FOLDER);
  if (await isTracked(git)) {
    events.emit({
      kind: "log",
      level: "warn",
      title: `The repository has a ${AGENT_FILES_FOLDER} of its own, so the agent works without the issue's files`,
    });
    return everything;
  }
  // Whatever is there can be from an earlier agent, even a link to somewhere else. Removing it does not follow links.
  if (!(await removeFolder(folder))) return everything;
  await mkdir(folder);
  await keepFromGit(path);

  const missing: string[] = [];
  for (const file of job.files) {
    try {
      if (!SAFE_PATH.test(file.path)) throw new ApiFailure(400, "bad_path", "The server sent an unusable file name");
      const content = await context.api.file(file.id);
      await writeFile(join(folder, basename(file.path)), content, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!(error instanceof ApiFailure || isTransient(error))) throw error;
      context.log.warn(`${file.path} could not be fetched: ${String(error)}`);
      missing.push(file.path);
    }
  }
  const brought = job.files.length - missing.length;
  if (brought > 0)
    events.emit({
      kind: "log",
      title: `Gave the agent ${brought} ${brought === 1 ? "file" : "files"} from the issue`,
      detail: everything.filter((each) => !missing.includes(each)).join("\n"),
    });
  if (missing.length > 0)
    events.emit({
      kind: "log",
      level: "warn",
      title: `${missing.length} of the issue's files could not be fetched, so the agent works without them`,
      detail: missing.join("\n"),
    });
  return missing;
}

const isTracked = async (git: Git) => (await git.raw(["ls-files", "-z", "--", AGENT_FILES_FOLDER])) !== "";

export async function removeIssueFiles({ git, path }: Workspace): Promise<void> {
  if (!(await isTracked(git))) await removeFolder(join(path, AGENT_FILES_FOLDER));
}

/** Only in this copy, so nobody has to add the folder to the repository's own .gitignore. */
async function keepFromGit(workdir: string): Promise<void> {
  const file = join(workdir, ".git", "info", "exclude");
  const line = `/${AGENT_FILES_FOLDER}/`;
  const rules = await readFile(file, "utf8").catch(() => "");
  if (!rules.split(/\r?\n/).includes(line))
    await appendFile(file, `${rules && !rules.endsWith("\n") ? "\n" : ""}${line}\n`);
}
