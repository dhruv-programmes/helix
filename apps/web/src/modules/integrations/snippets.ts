import type { Capability } from "@helix/contracts";

/* Commands to copy. HELIX_TOKEN stands for an API token, so nobody pastes a real one into a shared file. */

export const MCP_CLIENTS = ["claude", "codex", "cursor"] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];
export interface Snippet {
  /** Where the code goes, or what to do with it. */
  place: string;
  code: string;
  language: string;
}

export function mcpSnippet(client: McpClient, origin: string, isWindows = false): Snippet {
  const url = `${origin}/mcp`;
  if (client === "claude") {
    const token = isWindows ? "$env:HELIX_TOKEN" : "$HELIX_TOKEN";
    return {
      place: `Run this in ${isWindows ? "PowerShell" : "your terminal"}. If it does not know claude, install Claude Code for the terminal: the desktop app does not add that command.`,
      language: isWindows ? "powershell" : "bash",
      code: `claude mcp add --transport http --scope user helix ${url} --header "Authorization: Bearer ${token}"`,
    };
  }
  if (client === "codex")
    return {
      place: "Add this to ~/.codex/config.toml",
      language: "toml",
      code: `[mcp_servers.helix]\nurl = "${url}"\nbearer_token_env_var = "HELIX_TOKEN"`,
    };
  return {
    place: "Add this to .cursor/mcp.json in your project, or to ~/.cursor/mcp.json for every project",
    language: "json",
    code: JSON.stringify(
      { mcpServers: { helix: { url, headers: { Authorization: "Bearer $" + "{env:HELIX_TOKEN}" } } } },
      null,
      2,
    ),
  };
}

export const DEPLOY_WAYS = ["actions", "curl"] as const;
export type DeployWay = (typeof DEPLOY_WAYS)[number];
export function deploySnippet(way: DeployWay, origin: string): Snippet {
  const url = `${origin}/hooks/deploy`;
  if (way === "curl")
    return {
      place: "Run this after each deployment, from the folder of the deployed commit",
      language: "bash",
      code: [
        `curl --fail-with-body ${url} \\`,
        `  -H "Authorization: Bearer $HELIX_TOKEN" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d "{\\"sha\\":\\"$(git rev-parse HEAD)\\",\\"environment\\":\\"production\\",\\"status\\":\\"success\\"}"`,
      ].join("\n"),
    };
  return {
    place: "Add this as the last step of the job that deploys. Store the token as the repository secret HELIX_TOKEN.",
    language: "yaml",
    code: [
      "- name: Report the deployment to HELIX",
      "  if: always()",
      "  env:",
      "    HELIX_TOKEN: $" + "{{ secrets.HELIX_TOKEN }}",
      "    STATUS: $" + "{{ job.status == 'success' && 'success' || 'failure' }}",
      "  run: |",
      `    curl --fail-with-body ${url} \\`,
      `      -H "Authorization: Bearer $HELIX_TOKEN" \\`,
      `      -H "Content-Type: application/json" \\`,
      `      -d "{\\"sha\\":\\"$GITHUB_SHA\\",\\"environment\\":\\"production\\",\\"status\\":\\"$STATUS\\"}"`,
    ].join("\n"),
  };
}

export const VERIFY_SNIPPET = `import { createHmac, timingSafeEqual } from "node:crypto";

// body: the exact bytes received, before parsing them
export function isFromHelix(headers, body) {
  const sent = Buffer.from(headers["x-helix-signature"] ?? "");
  const expected = Buffer.from(
    "sha256=" +
      createHmac("sha256", process.env.HELIX_WEBHOOK_SECRET)
        .update(headers["x-helix-timestamp"] + "." + body)
        .digest("hex"),
  );
  return sent.length === expected.length && timingSafeEqual(sent, expected);
}`;

/** What the MCP server offers: apps/api/src/modules/mcp.ts. A token sees only what its permissions allow. */
export const MCP_TOOLS: { needs: Capability; tools: { name: string; does: string }[] }[] = [
  {
    needs: "workspace.read",
    tools: [
      { name: "search", does: "Finds issues, feedback, errors, documents and more" },
      { name: "list_issues", does: "Lists issues by status, project, priority, type, label or assignee" },
      { name: "get_issue", does: "Reads an issue with its comments and what is linked to it" },
      { name: "get_file", does: "Looks at a picture or text file attached to an issue, a comment or feedback" },
      { name: "get_execution", does: "Reads an agent run: its evidence, its claims and what it changed" },
      { name: "get_pull_request", does: "Reads a pull request: its state, checks, review and what it changes" },
      { name: "get_document", does: "Reads a document" },
      { name: "list_projects", does: "Lists projects with their repositories" },
      { name: "get_error_group", does: "Reads an error with its latest stack traces" },
    ],
  },
  {
    needs: "issues.write",
    tools: [
      { name: "create_issue", does: "Creates an issue" },
      { name: "update_issue", does: "Changes an issue" },
      { name: "add_comment", does: "Comments on an issue" },
    ],
  },
  {
    needs: "feedback.write",
    tools: [{ name: "record_feedback", does: "Stores what a customer said, for triage" }],
  },
];
