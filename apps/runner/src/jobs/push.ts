import type { RunnerPushJob } from "@helix/contracts";
import { JobFailure } from "../control.ts";
import { checkBranch, isPassing, isTokenRefused, TOKEN_REFUSED } from "../git.ts";
import { clip, firstLine, storable } from "../text.ts";
import { type JobContext, type Outcome, succeeded } from "./context.ts";

/** Publishes the approved commit under its branch. Never forces: what others pushed there stays. */
export async function push(job: RunnerPushJob, context: JobContext): Promise<Outcome> {
  const { headSha, repository, credentials } = job;
  const branch = checkBranch(job.headBranch);
  const git = await context.workspaces.open(repository, credentials.gitToken, context.control.signal);
  await context.workspaces.requireCommit(git, repository, headSha);
  const ref = `refs/heads/${branch}`;

  if (repository.provider === "local") {
    const tip = await git.commit(ref);
    if (tip === null) await git.raw(["update-ref", ref, headSha, ""]);
    else if (tip !== headSha)
      throw new JobFailure(
        "internal",
        `The branch ${branch} in ${repository.name} has moved since this run was reviewed, so HELIX left it alone.`,
      );
    context.events.emit({
      kind: "state",
      level: "success",
      title: `${branch} is in the local repository`,
      data: { headSha, headBranch: branch },
    });
    return succeeded();
  }

  if (!credentials.gitToken)
    throw new JobFailure(
      "internal",
      "HELIX has no GitHub access for this repository. Connect GitHub under Integrations, then push again.",
    );
  context.events.emit({
    kind: "state",
    title: `Pushing ${branch} to ${repository.name}`,
    activity: `Pushing ${branch}`,
  });
  const { code, stdout, stderr } = await git.remote(["push", "--porcelain", "origin", `${headSha}:${ref}`]);
  if (code !== 0) {
    // Hidden before it is shortened, because half a secret is no longer recognized.
    const said = clip(context.redactor.text(remoteErrors(stderr)), 600);
    const why = explainRejection(branch, repository.name, stdout, stderr);
    throw new JobFailure("internal", said ? `${why} GitHub said: ${said}` : why);
  }
  context.events.emit({
    kind: "state",
    level: "success",
    title: `Pushed ${branch}`,
    data: { headSha, headBranch: branch },
  });
  return succeeded();
}

/** What the server itself says about a refused push: its first error, and the reasons it lists after that. */
function remoteErrors(stderr: string): string {
  const lines = storable(stderr)
    .split(/[\r\n]+/)
    .flatMap((line) => /^remote:\s*(.*?)\s*$/.exec(line)?.[1] || []);
  const first = lines.findIndex((line) => /^error:/i.test(line));
  if (first < 0) return "";
  return lines
    .slice(first, first + 8)
    .map((line) => line.replace(/^(?:error:|[-*])\s*/i, "").replace(/([^.:!?])$/, "$1."))
    .join(" ");
}

function explainRejection(branch: string, name: string, stdout: string, stderr: string): string {
  const all = `${stdout}\n${stderr}`;
  // Porcelain output marks a refused branch with "!", followed by the reason in parentheses.
  const reason = /^!\t[^\t]*\t(.+)$/m.exec(stdout)?.[1];
  if (/non-fast-forward|fetch first/.test(all))
    return `${name} already has a branch ${branch} with commits this run does not contain. HELIX did not overwrite it.`;
  if (/protected branch|GH006|GH013|rule violations/i.test(all))
    return `${name} has a rule that does not allow this push to ${branch}. ${reason ? `${reason}.` : ""}`.trim();
  if (isTokenRefused(stderr)) return `${branch} could not be pushed to ${name}. ${TOKEN_REFUSED}`;
  if (/\b403\b|Permission to .* denied/i.test(all))
    return `GitHub refused the push to ${name}. HELIX's GitHub connection needs write access to its contents.`;
  const problem = `${branch} could not be pushed to ${name}. ${reason ?? firstLine(stderr, 500)}`.replace(/\.?$/, ".");
  return isPassing(stderr) ? `${problem} HELIX tried several times. Try again in a few minutes.` : problem;
}
