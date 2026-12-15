# Manual hook and MCP setup

Hubkeep installs the hooks on its own at startup (it backs up `~/.claude/settings.json` first); **Settings → Integration** has a switch to remove them. To do it by hand, add to `~/.claude/settings.json` in your WSL distro, for each of `SessionStart`, `UserPromptSubmit`, `Notification`, `Stop` and `SessionEnd`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "timeout": 5,
        "command": "curl -s -m 3 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:47821/hooks?src=hubkeep' || true" } ] }
    ]
  }
}
```

`|| true` and the short timeout mean an agent is never blocked when Hubkeep is closed.

Tick **Enable the MCP server** in **Settings → MCP server** (`/mcp` answers 404 until then), then register it (user scope, HTTP transport):

```bash
claude mcp add --scope user --transport http hubkeep http://127.0.0.1:47821/mcp
```

## What Hubkeep does with each event

| Event | Effect |
|---|---|
| `SessionStart` | creates the session, attaches it to a project from its working directory (`<X>.worktrees/<branch>` belongs to `<X>`), reads the branch, warns when two agents share the main checkout, and returns a short note (session id + MCP tools) that Claude Code adds to the agent's context |
| `UserPromptSubmit` | state "working", keeps the last prompt |
| `Notification` | state "waiting", Windows notification |
| `Stop` | state "idle", "done" notification |
| `SessionEnd` | state "ended", optional AI summary of the transcript |

## Security

The server listens on `127.0.0.1` only, refuses requests carrying a non-local `Origin` header and any body that is not `application/json`, so a web page cannot drive it.
