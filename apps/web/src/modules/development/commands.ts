import type { PullRequest } from "@helix/contracts";
import { CircleDot, ExternalLink, Zap } from "lucide-react";
import { type Command, type CommandContext, targetsOf } from "@/commands/registry.ts";
import { hrefFor } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { navigate } from "@/nav/router.ts";

const pullOf = (context: CommandContext): PullRequest | undefined => {
  const [id, ...others] = targetsOf(context, "pull_request");
  return others.length === 0 ? store.get("pullRequests", id) : undefined;
};

/** From a pull request to where it came from, one key each. They work on its page and on a row of any list. */
export const PULL_COMMANDS: Command[] = [
  {
    id: "pull.issue",
    title: "Open its issue",
    group: "Pull request",
    icon: CircleDot,
    shortcut: "i",
    menu: true,
    when: (context) => Boolean(store.get("issues", pullOf(context)?.issueId)),
    run: (context) => navigate(hrefFor({ type: "issue", id: pullOf(context)?.issueId ?? "" })),
  },
  {
    id: "pull.run",
    title: "Open run",
    group: "Pull request",
    icon: Zap,
    shortcut: "e",
    menu: true,
    when: (context) => Boolean(store.get("executions", pullOf(context)?.executionId)),
    run: (context) => navigate(hrefFor({ type: "execution", id: pullOf(context)?.executionId ?? "" })),
  },
  {
    id: "pull.github",
    title: "Open on GitHub",
    group: "Pull request",
    icon: ExternalLink,
    shortcut: "shift+g",
    menu: true,
    when: (context) => Boolean(pullOf(context)?.url),
    run: (context) => void window.open(pullOf(context)?.url ?? "", "_blank", "noopener,noreferrer"),
  },
];
