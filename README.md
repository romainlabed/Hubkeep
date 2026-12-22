<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Hubkeep logo">

# Hubkeep

**Mission control for your AI coding agents.**<br>
See every Claude Code session live, keep a backlog per project, and let your agents read and write it.

[![Latest release](https://img.shields.io/github/v/release/romainlabed/Hubkeep?style=flat-square&color=7c5cff)](../../releases/latest)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-22d3ee?style=flat-square)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-24c8db?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-00b894?style=flat-square)](LICENSE)

[**Download**](../../releases/latest) · [How it works](#how-it-works) · [MCP tools](#mcp-tools) · [Development](#development)

<br>

<img src="docs/media/tour.gif" width="900" alt="Tour of Hubkeep: dashboard, projects, project overview, backlog and a ticket with its comments">

</div>

---

You run several Claude Code agents across a handful of projects. One waits for a permission in a terminal you forgot, two others work in the same checkout, and the bug you spotted this morning lives in a sticky note. **Hubkeep** collects all of that in one desktop app:

- 📊 **The week in numbers**: API cost equivalent, work time, tokens and sessions over 7 days against the 7 before, per day and per project.
- 🟢 **Live dashboard**: how far each agent is in its task, from its own time estimate, and every session with its project, branch, current task, question or last message, and state (waiting for you, working, background task, idle). Open jumps to the agent's Windows Terminal tab.
- 📊 **Stats**: API cost equivalent, work time, tokens, sessions and turns over any period, by project, model or hour, with drag to zoom, a 12-month calendar, and the most expensive sessions and most used tools.
- 💰 **Session details**: click a session to see its model and effort, how full its context is, its tokens and what they would have cost on the API, subagents included.
- 📁 **Projects**: a card per repository with its README, health (last commit, uncommitted changes, open PRs), full session history and one-click **resume** of any past session.
- 🗂️ **A GitHub-style backlog**: tickets with labels, priorities, due dates, plans, screenshots and comments, on a board (inbox, to do, in progress, in review, done) or as a list.
- 🤖 **Agents in the loop**: through MCP, agents report their task, claim tickets, comment and send you a message when they need you.
- ⚡ **Quick capture** from anywhere: one global shortcut for a note, another that takes a screenshot first, and key combos after (e.g. start voice typing). Unsaved captures are kept until you cancel them.
- ✨ **Built-in assistant** (Claude, or any OpenAI-compatible API: OpenAI, Gemini, Mistral, OpenRouter, Ollama): triages each capture into a ticket an agent can pick up, writes plans, session summaries and daily recaps. Its own page shows the ticket in progress, the queue and everything it handled: correct a ticket with a prompt, or undo.
- 🔔 **Notifications**: a bell panel plus Windows notifications with the project's logo when an agent asks something, needs a permission, or has completely finished (never while a background shell still runs). Click one to open the agent's terminal.

Everything stays on your machine: a local SQLite database and a local server on `127.0.0.1`.

## A tour

<table>
<tr>
<td width="50%" valign="top">

### Live dashboard
Active agents, who is waiting for you, 14 days of activity, the backlog by status and your busiest projects.

</td>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/dashboard-light.png">
  <img src="docs/media/dashboard-dark.png" alt="Dashboard">
</picture>
</td>
</tr>
<tr>
<td width="50%"><img src="docs/media/project-overview.png" alt="Project overview with its README"></td>
<td width="50%" valign="top">

### Every project at a glance
Each project gets a color and a logo. Its overview renders the README the way GitHub does (tables, task lists, images) next to its health, inbox and latest sessions.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Tickets, the GitHub way
Create a ticket with a template per kind, a markdown editor with preview, labels, priority and due date. Paste a screenshot straight in.

</td>
<td width="50%"><img src="docs/media/new-ticket.gif" alt="Creating a ticket"></td>
</tr>
<tr>
<td width="50%"><img src="docs/media/board.png" alt="Backlog as a board"></td>
<td width="50%" valign="top">

### List or board
Filter by kind, priority, label or text. Tickets an agent has claimed are marked, and the comment thread shows what agents and you said.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### An assistant everywhere
A floating window above any page. Pick the project it talks about, attach screenshots, and it creates or updates tickets for you.

</td>
<td width="50%"><img src="docs/media/assistant.gif" alt="The floating assistant"></td>
</tr>
<tr>
<td width="50%"><img src="docs/media/notifications.gif" alt="Notification panel and theme switch"></td>
<td width="50%" valign="top">

### Never miss a waiting agent
The bell lists agents waiting for you, inbox notes and recent activity, including messages agents send you. Light and dark themes are one click away.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### A full event log
Every session start, task, wait, ticket and summary, colored by type. Filter by type and period, search, then export to CSV or JSON.

</td>
<td width="50%"><img src="docs/media/events.png" alt="Event timeline"></td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
  subgraph WSL["WSL"]
    A1["Claude Code<br>agent 1"]
    A2["Claude Code<br>agent 2"]
  end
  subgraph HK["Hubkeep (Windows)"]
    S["Local server<br>127.0.0.1:port"]
    DB[("SQLite")]
    UI["Desktop app"]
  end
  API["Claude API<br>(optional)"]
  A1 -- "hooks: POST /hooks" --> S
  A2 -- "MCP: POST /mcp" --> S
  S <--> DB
  DB <--> UI
  UI -. "assistant, summaries, recaps" .-> API
```

1. **Hooks tell Hubkeep what happens.** At startup Hubkeep adds a few hooks to `~/.claude/settings.json` in your WSL distro (after a backup). Claude Code then posts its session, prompt, question, permission and stop events to `POST /hooks` ([full list](docs/hooks.md)). Hubkeep attaches each session to a project from its folder (a worktree in `<Name>.worktrees/<branch>` belongs to `<Name>`), tracks its state and warns when two agents share the main checkout. A hook never blocks an agent: it times out in 3 seconds and ignores errors when Hubkeep is closed.
2. **MCP lets agents act.** `POST /mcp` is an MCP server (streamable HTTP). Agents use it to report their task, read the backlog, claim and comment on tickets, and message you. You choose which tools they get.
3. **The assistant uses the same tools.** The built-in assistant calls the same functions as your agents, so the app, the assistant and MCP never drift apart.

Agents usually run in WSL. With WSL `networkingMode=mirrored` (in `%UserProfile%\.wslconfig`), `127.0.0.1` reaches Windows directly.

## Getting started

1. **Install** Hubkeep from the [latest release](../../releases/latest) and launch it. It updates itself from GitHub Releases.
2. **Hooks** install on their own. Check **Settings → Integration**: WSL, local server and hooks should all be green. Start a Claude Code session and it shows up on the dashboard.
3. **MCP** (optional, recommended): in **Settings → MCP server**, enable the server and run the command it shows once in WSL:
   ```bash
   claude mcp add --scope user --transport http hubkeep http://127.0.0.1:<port>/mcp
   ```
   Then pick which tools your agents may use.
4. **Assistant** (optional): add one or more named API keys in **Settings → Assistant** (Anthropic or any OpenAI-compatible provider) and pick the active one. Keys are stored in Windows Credential Manager, and a daily token cap is available.

Prefer to wire things by hand? See [docs/hooks.md](docs/hooks.md).

<a id="mcp-tools"></a>
## MCP tools

Each tool has its own switch in **Settings → MCP server**, with *Allow all* and *Read only* shortcuts. A disabled tool is hidden from agents and refused if called.

<img src="docs/media/mcp.gif" width="900" alt="MCP server settings with a switch per tool">

| Tool | Access | What it does |
|---|---|---|
| `list_projects` | read | Projects with status, open items and active agents |
| `get_project_context` | read | A project's open backlog and recent sessions |
| `get_project_health` | read | Git branch, uncommitted changes, last commit, open PRs |
| `list_items` · `get_item` | read | Search tickets, read one with its plan, screenshots and comments |
| `list_labels` | read | Labels in use |
| `get_inbox` | read | Raw inbox notes waiting to be triaged |
| `list_events` | read | The event log, filtered by type, period, session or text |
| `list_sessions` | read | Which agents work where, on what, and what they claimed |
| `list_recaps` | read | Daily and weekly recaps |
| `report_task` | write | Report the current task of a session, with a time estimate that drives its progress bar |
| `add_item` · `update_item` | write | Create and edit tickets (status, priority, labels, due date, project) |
| `set_plan` | write | Attach a step-by-step plan to a ticket |
| `claim_item` | write | Claim or release a ticket so other agents leave it alone |
| `add_comment` | write | Comment on a ticket (markdown) |
| `notify_user` | write | Send you a message in the bell panel |
| `update_project` · `register_project` | write | Edit or register a project |
| `set_project_logo` | write | Give a project its logo (an image from its repository) or its color |
| `delete_item` | write | Delete a ticket permanently. **Off by default** |

## Settings

Everything is configurable and saves on its own: theme, accent color, language (English, French), density and text size; start with Windows and minimize to tray; the two quick-capture shortcuts; when the assistant triages the inbox; project roots and grouping folders; the terminal commands used to resume a session or launch an agent from a ticket; assistant model, effort and token cap; which notifications fire; recap schedule and health refresh; automatic updates.

## Your data

- Database, attachments and settings live in `%APPDATA%\fr.romainlabed.hubkeep` (SQLite).
- API keys are stored in Windows Credential Manager, never in a file.
- Only two things go online: calls to the assistant's API (only if you add a key, to the provider you chose) and the update check against GitHub Releases.

## Development

Requirements: Windows, Rust (MSVC toolchain), Node 24, WebView2.

```powershell
npm install
npm run tauri dev      # run the app
npm run check          # typecheck + Rust tests
npm run tauri build    # build the installer
```

The README media come from a fictional demo workspace: `scripts/readme-media/seed-demo.py` fills an isolated database, `record.mjs` drives the app through the DevTools protocol, and `make-gifs.sh` turns the clips into the GIFs in `docs/media`.

Releases: bump the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`, commit and push, then run `scripts\release.ps1 X.Y.Z "notes"`. It builds and signs the installers locally (the signing key never leaves the machine) and publishes them with `latest.json`, which installed apps use to update themselves.

## License

[MIT](LICENSE)
