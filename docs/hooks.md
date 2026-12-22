# Manual hook and MCP setup

Hubkeep installs the hooks on its own at startup (it backs up `~/.claude/settings.json` first); **Settings → Integration** has a switch to remove them. To do it by hand, add to `~/.claude/settings.json` in your WSL distro, for each of `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `Elicitation`, `Notification`, `Stop`, `StopFailure` and `SessionEnd` (add `"matcher": "AskUserQuestion|ExitPlanMode"` next to `"hooks"` for `PreToolUse`):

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
| `PreToolUse` (questions and plans) | state "waiting", notification with the question |
| `PermissionRequest` | remembers what the agent wants to do, no notification yet |
| `Elicitation` | state "waiting", notification with the MCP server's question |
| `Notification` | for a permission still unanswered: state "waiting", notification with the command. The "waiting for your input" reminder is ignored |
| `Stop` | nothing left running: state "idle", notification with the agent's message (or its closing question). Shells, subagents or wake-ups left: state "background", no notification |
| `StopFailure` | state "idle", notification with the error |
| `SessionEnd` | state "ended", optional AI summary of the transcript |

No notification is sent while the agent's tab is the one in front.

Every 5 seconds, while a session is open, Hubkeep also reads `~/.claude/sessions/<pid>.json` to notice what no hook tells (permission answered, turn interrupted, terminal closed) and to find the session's Windows Terminal tab. Claude Code does not document these files: without them Hubkeep relies on the hooks and on tab titles alone.

## Notification clicks

Hubkeep registers the `hubkeep://` link type for the current user. A click starts `hubkeep.exe hubkeep://open/<port>/<session>`, which hands the click to the running app (`POST /open`) and exits.

## Security

The server listens on `127.0.0.1` only, refuses requests carrying a non-local `Origin` header and any body that is not `application/json`, so a web page cannot drive it.

## Session details

Model, effort, context, tokens and cost are read from the session's transcript (`transcript_path`) and those of its subagents (`<session>/subagents/`) when you open the details; nothing is sent anywhere. The cost applies Anthropic's public prices (`PRICES` in `src-tauri/src/usage.rs`) to each API call. It comes out a few percent below Claude Code's own `/cost`, which also counts small calls that are not in the transcript. The context size is the one Claude Code sends in its hooks, otherwise the model's.

The dashboard's weekly numbers and the Stats page come from the same files. Once a minute Hubkeep reads again the sessions that moved and stores their totals per hour and model (`session_hours`, `session_tools`), so they survive when Claude Code deletes a transcript. Only sessions Hubkeep follows are counted.

## Progress of a task

An agent sends its time estimate with `report_task` (`minutes_min`, `minutes_max`). Progress is the time worked since then divided by the high estimate, capped at 99 % until the turn ends; time spent waiting for you does not count. It is a clock, not a measure of the work done.
