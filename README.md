<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Hubkeep logo">

# Hubkeep

**Mission control for your AI coding agents.**<br>
Talk to Claude Code, Codex and Antigravity, see every session live, keep a backlog per project, and let your agents read and write it.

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
- 💬 **Chat with your agents**: talk to Claude Code, Codex and Antigravity without opening a terminal. Conversations are sorted by project, several can run at once, and you see every action, diff and question live. Files of the project are edited on their own, commands wait for your approval (you choose, from asking for everything to never asking). Type `/` for Claude's commands, `/mcp` and `/skills` to see what the agent has and add the rest on the spot. Each turn shows its time, tokens and API cost equivalent, and the bar below shows the total, the context used and your plan's limits.
- 🔋 **What is left of each plan**: the usage of Claude, Codex and Antigravity in the title bar and on the dashboard, green, amber or red, with the time before it starts again. It is read every few minutes (you choose) and costs nothing on your plans.
- 📌 **A widget on the taskbar** (off by default): the same quotas and agents over the Windows taskbar, in view even with Hubkeep closed to the tray. Drag it anywhere. A click on a quota opens the chat, a click on the agents lists them right there, and one more goes to the agent. It looks like the title bar, or has its own look.
- 🟢 **Live dashboard**: how far each agent is in its task, from its own time estimate, and every session with its project, branch, current task, question or last message, and state (waiting for you, working, background task, idle). Open jumps to the agent's Windows Terminal tab.
- 📊 **Stats**: API cost equivalent, work time, tokens, sessions and turns over any period, by project, model or hour, with drag to zoom, a 12-month calendar, and the most expensive sessions and most used tools.
- 💰 **Session details**: click a session to see its model and effort, how full its context is, its tokens and what they would have cost on the API, subagents included.
- 📁 **Projects**: a card per repository with its README, health (last commit, uncommitted changes, open PRs), full session history and one-click **resume** of any past session. **Delete** a project from its card: its tickets, conversations and history are erased for good, the folder stays on disk, and neither hooks nor the import bring it back.
- 🗂️ **A GitHub-style backlog**: tickets with labels, priorities, due dates, plans, screenshots and comments, grouped by status (inbox, to do, in progress, in review, done).
- 🤖 **Agents in the loop**: through MCP, agents report their task, claim tickets, comment and send you a message when they need you.
- 🔌 **MCP servers in one place**: see every server of Claude Code, Codex and Antigravity, add one, and switch it on or off per agent. One click connects it on WSL, on Windows, or both. It is written to the agents' own settings, so agents you start by hand get it too. A project, or a single conversation, can leave some out.
- 🧩 **Skills**: every global and project skill with its description. Create, edit, copy to other projects for all agents, and see when copies of the same skill no longer match.
- ⚡ **Quick capture** from anywhere: one global shortcut for a note, another that takes a screenshot first, and key combos after (e.g. start voice typing). Unsaved captures are kept until you cancel them.
- ✨ **Built-in assistant**, run by the tool of your choice (Claude Code, Codex or Antigravity) on your own plan, no API key: it turns each capture into a ticket, reads the project's code and writes a detailed plan an agent can carry out, then session summaries and daily recaps. It may only read your files, and everything it does to a ticket can be undone.
- 🎨 **Yours to arrange**: one color per agent state, the same everywhere, several looks for the agents and the quotas in the title bar and on the dashboard, and a bar under each conversation you arrange yourself.
- 🔔 **Notifications**: a bell panel plus Windows notifications with the project's logo when an agent asks something, needs a permission, or has completely finished (never while a background shell still runs). Click one to open the agent's conversation or terminal.

Everything stays on your machine: a local SQLite database and a local server on `127.0.0.1`.

## A tour

<table>
<tr>
<td width="50%" valign="top">

### A workspace per project
Open a project on an infinite canvas: agent chats, real terminals, backlog, charts, README and notes, side by side. Drag them, resize them one by one or together, zoom out to see everything. Right-click to add a module where you point, or to act on the one there. Group them into **scenes** (a dashboard, a review…) and jump from one to the next. Keep several workspaces per project, and save any of them as a template for the next one.

Then ask the **orchestrator** at the bottom: it adds the modules and scenes you describe, on live data, and runs agents for you, each in its own worktree. On the workspace it acts without asking first, so everything it does is in its journal, and one button stops it with all its agents. When it has several questions, it puts them in a module: you answer one at a time, and your answers go back to it as a message. Once the agents it gave work to have all finished, it takes over again by itself and reports what they did (this uses your plan); stopping everything, or an agent, prevents it for what you stopped. Unfolded, it is a chat you can resize, with your MCP servers and slash commands.

</td>
<td width="50%"><img src="docs/media/workspace.gif" alt="A project's workspace: moving a module, then the orchestrator that built it"></td>
</tr>
<tr>
<td width="50%"><img src="docs/media/chat.gif" alt="A conversation with Claude in Hubkeep: actions, a diff and the test results"></td>
<td width="50%" valign="top">

### Chat, without a terminal
Pick Claude, Codex or Antigravity, a project, and its main folder or a separate copy on its own branch. Follow every action and diff, approve commands, and come back to the conversation later.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Live dashboard
The week in numbers against the one before, per day and per project, then who is working and who is waiting for you.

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
<td width="50%"><img src="docs/media/backlog.png" alt="Backlog grouped by status"></td>
<td width="50%" valign="top">

### The backlog at a glance
Filter by kind, priority, label or text. Tickets an agent has claimed are marked, and the comment thread shows what agents and you said.

</td>
</tr>
<tr>
<td width="50%"><img src="docs/media/notifications.gif" alt="Notification panel and theme switch"></td>
<td width="50%" valign="top">

### Never miss a waiting agent
The bell lists agents waiting for you and recent activity, including messages agents send you. Light and dark themes are one click away.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Tickets with a real plan
Drop a rough note. The assistant finds the project, reads its code and writes the plan: the files and lines involved, the steps, what to watch out for, how to check. It runs on the tool and model you pick, and may only read.

</td>
<td width="50%"><img src="docs/media/assistant.gif" alt="The Assistant page and a ticket with its detailed plan"></td>
</tr>
<tr>
<td width="50%"><img src="docs/media/customize.gif" alt="Choosing how the title bar and the dashboard show agents and quotas"></td>
<td width="50%" valign="top">

### Make it yours
Agents as dots, logos or a single bar, quotas as rings, bubbles or blocks. Every choice shows its real look before you pick it.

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
  AI["claude, codex or agy<br>(read only)"]
  A1 -- "hooks: POST /hooks" --> S
  A2 -- "MCP: POST /mcp" --> S
  S <--> DB
  DB <--> UI
  S -. "tickets, plans, recaps" .-> AI
```

1. **Hooks tell Hubkeep what happens.** At startup Hubkeep adds a few hooks to `~/.claude/settings.json` in your WSL distro (after a backup). Claude Code then posts its session, prompt, question, permission and stop events to `POST /hooks` ([full list](docs/hooks.md)). Hubkeep attaches each session to a project from its folder (a worktree in `<Name>.worktrees/<branch>` belongs to `<Name>`), tracks its state and warns when two agents share the main checkout. A hook never blocks an agent: it times out in 3 seconds and ignores errors when Hubkeep is closed.
2. **MCP lets agents act.** `POST /mcp` is an MCP server (streamable HTTP). Agents use it to report their task, read the backlog, claim and comment on tickets, and message you. You choose which tools they get.
3. **The assistant only reads.** For each ticket Hubkeep starts the tool you chose in the project's folder, hidden, with reading as its only permission. It answers with the ticket and its plan, and Hubkeep writes them itself.
4. **Chat runs the official command-line tools.** Hubkeep starts `claude`, `codex` and `agy` in WSL, hidden, with the account you signed in with there. It never reads or stores their credentials, and conversations use your own plan as they would in a terminal. Quitting Hubkeep stops them (it asks first when one is at work); send a message to carry on later.
5. **The orchestrator has its own tools.** Only its conversation gets them, through a separate local MCP address: modules, data queries, agents. Its built-in tools can read the project but not change its files; your other MCP servers ask before they act, as in any chat (Hubkeep's own is left out, its tools are already there). The agents it starts can, in their own worktree, and cannot start others. **Settings → Agents** limits how many work at once (3 by default). A module it writes in HTML runs in an isolated frame, without the network, the app or your files: it only receives the data it asked for.

Agents usually run in WSL. With WSL `networkingMode=mirrored` (in `%UserProfile%\.wslconfig`), `127.0.0.1` reaches Windows directly.

## Getting started

1. **Install** Hubkeep from the [latest release](../../releases/latest) and launch it. It updates itself from GitHub Releases.
2. **Hooks** install on their own. Check **Settings → Integration**: WSL, local server and hooks should all be green. Start a Claude Code session and it shows up on the dashboard.
3. **MCP** (optional, recommended): in **Settings → MCP server**, enable the server and run the command it shows once in WSL:
   ```bash
   claude mcp add --scope user --transport http hubkeep http://127.0.0.1:<port>/mcp
   ```
   Then pick which tools your agents may use.
4. **Assistant** (optional): in **Settings → Assistant**, pick the tool and the model that prepare your tickets. It uses your own plan, and stops working by itself above the usage you set.
5. **Chat** (optional): install and sign in to the tools you want in WSL ([Claude Code](https://code.claude.com/docs), [Codex](https://developers.openai.com/codex/cli), [Antigravity CLI](https://antigravity.google/docs/cli/install)), then switch the sidebar to **Chat**.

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

Everything is configurable and saves on its own: theme, accent color, language (English, French), density and text size; the colors of the agents, what the title bar and the dashboard show and how often the quotas are read; the order, look and size of each element of the bar under a conversation; start with Windows and minimize to tray; the two quick-capture shortcuts; when the assistant triages the inbox; project roots and grouping folders; what agents may do in a new conversation, whether they open in the app or in Windows Terminal, and how many the orchestrator may run at once; the terminal commands used to resume a session or launch an agent from a ticket; the tool, model and effort of the assistant; which notifications fire; recap schedule and health refresh; automatic updates.

## Your data

- Database, attachments and settings live in `%APPDATA%\fr.romainlabed.hubkeep` (SQLite).
- Hubkeep holds no API key and never sees the credentials of your tools.
- Hubkeep itself goes online only for the update check against GitHub Releases. The tools behind the chat and the assistant connect to their own services, with your account.

Hubkeep is an independent project, not affiliated with Anthropic, OpenAI or Google. Claude, Codex and Antigravity belong to their owners; their logos only show which tool is which.

## Development

Requirements: Windows, Rust (MSVC toolchain), Node 24, WebView2.

```powershell
npm install
npm run tauri dev      # run the app
npm run check          # typecheck + canvas and Rust tests
npm run tauri build    # build the installer
```

The README media come from a fictional demo workspace: `scripts/readme-media/seed-demo.py` fills an isolated database, `record.mjs` drives the app through the DevTools protocol, and `make-gifs.sh` turns the clips into the GIFs in `docs/media`.

Releases: bump the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`, commit and push, then run `scripts\release.ps1 X.Y.Z "notes"`. It builds and signs the installers locally (the signing key never leaves the machine) and publishes them with `latest.json`, which installed apps use to update themselves.

## License

[MIT](LICENSE)
