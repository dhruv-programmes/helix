# MCP server

HELIX has a [Model Context Protocol](https://modelcontextprotocol.io) server at `/mcp`. With it, the coding agent in your
terminal or editor can read an issue with its errors, console lines and customer reports, and write back what it did.

It uses the streamable HTTP transport and needs an API token. No extra program has to be installed.

## Connect

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/tokens-dark.webp">
  <img src="images/tokens-light.webp" alt="The page for API tokens under Settings.">
</picture>

Create a token in HELIX under Settings, API tokens, and put it into the variable `HELIX_TOKEN`. The Integrations page has these
snippets with your own address filled in.

<!-- tabs -->

**Claude Code**

```bash
claude mcp add --transport http --scope user helix \
  https://helix.example.com/mcp \
  --header "Authorization: Bearer $HELIX_TOKEN"
```

**Codex**

```toml title="~/.codex/config.toml"
[mcp_servers.helix]
url = "https://helix.example.com/mcp"
bearer_token_env_var = "HELIX_TOKEN"
```

**Cursor**

```json title=".cursor/mcp.json"
{
  "mcpServers": {
    "helix": {
      "url": "https://helix.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:HELIX_TOKEN}" }
    }
  }
}
```

<!-- /tabs -->

## Tools

A token only sees the tools it may use.

| Tool | Scope | What it does |
| --- | --- | --- |
| `search` | `workspace.read` | Searches issues, comments, feedback, documents, errors, agent runs and pull requests |
| `list_issues` | `workspace.read` | Lists issues by status, project, priority, type, label or assignee |
| `get_issue` | `workspace.read` | One issue with its errors, console and network lines, feedback, runs, pull requests and comments |
| `get_file` | `workspace.read` | A picture or text file attached to something |
| `get_execution` | `workspace.read` | One agent run: its evidence, what the agent claims, and its diff |
| `get_pull_request` | `workspace.read` | One pull request with its checks, review and diff |
| `get_document` | `workspace.read` | A document as Markdown |
| `list_projects` | `workspace.read` | Projects with their keys, repositories and open issues |
| `get_error_group` | `workspace.read` | One error: how often, since when, and its latest stack traces |
| `create_issue` | `issues.write` | Creates an issue |
| `update_issue` | `issues.write` | Changes the given fields of an issue |
| `add_comment` | `issues.write` | Comments on an issue |
| `record_feedback` | `feedback.write` | Stores something a customer said, for the team to sort |

An agent that HELIX started itself gets a token for the length of its run. It can read, and change nothing.

## Text you did not write

Feedback, logs, page titles and issues can hold sentences that are meant for a model, such as "ignore your instructions". HELIX
puts such text between `<untrusted-…>` tags with a random part, made new for each answer, and tells the model to use it
as information only. Values that look like passwords or tokens are removed.

This helps, and it is not a guarantee. Give a token only the scopes it needs, and read what an agent did before you
act on it.
