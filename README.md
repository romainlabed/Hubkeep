# Hubkeep

A Windows desktop hub for your AI coding agents and projects.

- **Live dashboard** of every Claude Code session: project, branch, current task, state (working / waiting for you / done).
- **Project registry** with full history: sessions, summaries, one-click **resume** of any past Claude session.
- **Backlog per project**: ideas, bugs with screenshots, improvements, turned into tickets and mini-plans by the built-in assistant (Claude API) or by your agents through MCP.
- **Quick capture** with a global shortcut, **Windows notifications** when an agent finishes or needs you, **launch an agent from a ticket**, daily/weekly **recaps** and **project health** (last commit, open PRs, dormant projects).
- Light / dark / system theme, and settings for everything.

Built with Tauri v2 (Rust) + React. Auto-updates from GitHub Releases.

## How it works

Hubkeep runs a small local server on `127.0.0.1` (port configurable, default `47821`):

- `POST /hooks` receives Claude Code hook events (SessionStart, UserPromptSubmit, Notification, Stop, SessionEnd).
- `POST /mcp` is an MCP server (streamable HTTP) your agents use to report their task, read project context and create tickets/plans.

Agents usually run in WSL. With WSL `networkingMode=mirrored` (in `%UserProfile%\.wslconfig`), `127.0.0.1` reaches Windows directly.

## Setup

1. Install Hubkeep from the [latest release](../../releases/latest).
2. Open **Settings → Integration** and click **Install hooks** and **Register MCP server**. This adds the hooks to `~/.claude/settings.json` in your WSL distro (a backup is written first) and runs `claude mcp add --scope user --transport http hubkeep http://127.0.0.1:<port>/mcp`.
3. Optional: add your Claude API key in **Settings → Assistant** (stored in Windows Credential Manager) to enable the assistant, session summaries and recaps.

Manual hook setup, if you prefer: see [docs/hooks.md](docs/hooks.md).

## Development

Requirements: Windows, Rust (MSVC toolchain), Node 24, WebView2.

```powershell
npm install
npm run tauri dev      # run the app
npm run check          # typecheck + rust tests
npm run tauri build    # build the installer
```

Releases: bump the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`, commit and push, then run `scripts\release.ps1 X.Y.Z "notes"`. It builds and signs the installers locally (the signing key never leaves the machine) and publishes them with `latest.json`, which installed apps use to update themselves.

## License

MIT
