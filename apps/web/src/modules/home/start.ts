import type { Agent, Application, Capability, Project, Repository, Runner } from "@helix/contracts";

interface StartFacts {
  projects: readonly Pick<Project, "key">[];
  applications: readonly Pick<Application, "lastEventAt">[];
  repositories: readonly Pick<Repository, "id">[];
  runners: readonly Pick<Runner, "online">[];
  agents: readonly Pick<Agent, "id">[];
}
export interface Step {
  id: "project" | "application" | "repository" | "runner" | "agent";
  title: string;
  /** Why it matters, or how far it has come. */
  text: string;
  done: boolean;
  /** The words on its button, and where that leads. Null when another step has to come first. */
  action: { label: string; href: string | null } | null;
  needs: Capability;
}

/** Without both of these no run can start, so the list stays even when the first issues are there. */
export const lacksAgents = ({ runners, agents }: Pick<StartFacts, "runners" | "agents">): boolean =>
  runners.length === 0 || agents.length === 0;

/** What a new workspace still needs, read from what exists. Nothing is ticked off because someone clicked it. */
export function startSteps({ projects, applications, repositories, runners, agents }: StartFacts): Step[] {
  const project = projects[0];
  const inProject = (tab: string) => (project ? `/projects/${project.key}?tab=${tab}` : null);
  const heard = applications.some((application) => application.lastEventAt !== null);
  const online = runners.some((runner) => runner.online);
  return [
    {
      id: "project",
      title: "Create a project",
      text: "Issues, feedback and runs belong to a project.",
      done: project !== undefined,
      action: { label: "Create project", href: null },
      needs: "projects.manage",
    },
    {
      id: "application",
      title: "Connect an application",
      text:
        applications.length === 0
          ? "Put the feedback widget on your site or in your app, so people can report what they see."
          : heard
            ? "It has sent its first report."
            : "It is set up and has not sent anything yet. Check that its snippet is on the page.",
      done: heard,
      action: project
        ? { label: applications.length === 0 ? "Add application" : "See the snippet", href: inProject("applications") }
        : null,
      needs: "projects.manage",
    },
    {
      id: "repository",
      title: "Link a repository",
      text: "Agents work in a branch of it. The test command you set there is how HELIX checks their work.",
      done: repositories.length > 0,
      action: project ? { label: "Link repository", href: inProject("repositories") } : null,
      needs: "projects.manage",
    },
    {
      id: "runner",
      title: "Start a runner",
      text:
        runners.length === 0
          ? "A small program on a machine you control. It runs the agents there and reports back."
          : online
            ? "One is online."
            : "One is registered, but none is online. Start it on its machine.",
      done: online,
      action: { label: runners.length === 0 ? "Add runner" : "See runners", href: "/agents?tab=runners" },
      needs: "agents.manage",
    },
    {
      id: "agent",
      title: "Add an agent",
      text: "The program that works on issues, and the rules it works under. It has to be installed and signed in on the runner's machine.",
      done: agents.length > 0,
      action: { label: "Add agent", href: "/agents" },
      needs: "agents.manage",
    },
  ];
}
