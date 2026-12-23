//! Conversations with coding agents inside the app: one hidden process per conversation in use, what it says
//! kept in the database, and what it may do without asking.
use crate::agents::{self, Answer, Ask, File, Out, Proto, Start};
use crate::{db, hooks, launcher, paths, servers, terminal, toast::Toast, workspace, AppState, Shared};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

/// An unused agent is closed after this long: it takes a few hundred MB, and starts again in a few seconds.
const IDLE: Duration = Duration::from_secs(30 * 60);
const MAX_FILE: usize = 20 * 1024 * 1024;

type Queue = VecDeque<(String, Vec<File>)>;

enum Cmd {
    Prompt(String, Vec<File>),
    Answer(String, Answer),
    Interrupt,
    /// The model, effort or mode changed: the process must start again before the next message.
    Restart,
    Stop,
}

/// Text being written, not in the database yet.
struct Partial {
    key: String,
    kind: &'static str,
    text: String,
    len: usize, // in UTF-16 units, as the page counts
}

#[derive(Default)]
struct Live {
    asks: Vec<Ask>,
    partials: Vec<Partial>,
    allowed: HashSet<String>, // "always" answers
    worked: Duration, // of the turn, without the time spent waiting for the user
    since: Option<Instant>, // at work since then
}

impl Live {
    fn worked(&self) -> Duration {
        self.worked + self.since.map_or(Duration::ZERO, |s| s.elapsed())
    }

    fn clock(&mut self, on: bool) {
        self.worked = self.worked();
        self.since = on.then(Instant::now);
    }
}

struct Handle {
    tx: UnboundedSender<Cmd>,
    live: Arc<Mutex<Live>>,
}

#[derive(Default)]
pub struct Convos {
    open: Mutex<HashMap<i64, Handle>>,
    viewing: Mutex<HashSet<i64>>, // conversations on screen
    pub canvas: Mutex<HashMap<i64, i64>>, // workspace last shown, by project
    keys: Mutex<HashMap<String, i64>>, // what lets an orchestrator, by conversation, use its tools
    closing: AtomicBool, // Hubkeep is closing: no process starts any more
}

// ---------------------------------------------------------------- database

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  title TEXT NOT NULL,
  renamed INTEGER NOT NULL DEFAULT 0,
  cwd TEXT NOT NULL,
  branch TEXT,
  session TEXT,
  started INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'idle',
  unread INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  context INTEGER,
  context_window INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_session ON conversations(session);
CREATE TABLE IF NOT EXISTS conversation_entries (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE(conversation_id, key)
);
CREATE TABLE IF NOT EXISTS agent_info (
  agent TEXT PRIMARY KEY,
  models TEXT,
  limits TEXT,
  defaults TEXT,
  limits_at TEXT,
  error TEXT,
  checked_at TEXT
);
CREATE TABLE IF NOT EXISTS agent_commands (
  cwd TEXT PRIMARY KEY, -- '' = in any folder
  list TEXT NOT NULL
);
"#;

const ROW: &str = "SELECT c.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo FROM conversations c LEFT JOIN projects p ON p.id = c.project_id";

/// Nothing runs yet when Hubkeep starts: a turn cut by the shutdown is over.
pub fn recover(conn: &Connection) -> anyhow::Result<()> {
    for c in db::query(conn, "SELECT id FROM conversations WHERE state IN ('working','waiting')", &[])? {
        put(conn, c["id"].as_i64().unwrap_or(0), &format!("cut:{}", db::now()), "notice", &json!({"code": "cut"}))?;
    }
    conn.execute_batch(
        "UPDATE conversations SET state = 'idle' WHERE state IN ('working','waiting');
         UPDATE conversations SET report = 0;
         UPDATE sessions SET state = 'ended', ended_at = last_event_at WHERE state != 'ended' AND id IN (SELECT session FROM conversations);
         UPDATE conversation_entries SET data = json_set(data, '$.status', 'failed') WHERE kind = 'tool' AND json_extract(data, '$.status') = 'running';",
    )?;
    Ok(())
}

/// Add an entry, or complete the one with the same key. Returns it as the page expects it.
fn put(conn: &Connection, id: i64, key: &str, kind: &str, data: &Value) -> anyhow::Result<Value> {
    put_at(conn, id, key, kind, data, &db::now())
}

fn put_at(conn: &Connection, id: i64, key: &str, kind: &str, data: &Value, at: &str) -> anyhow::Result<Value> {
    let known: Option<String> = conn.query_row("SELECT data FROM conversation_entries WHERE conversation_id = ?1 AND key = ?2", (id, key), |r| r.get(0)).ok();
    let mut all: Value = known.and_then(|d| serde_json::from_str(&d).ok()).unwrap_or(json!({}));
    if let (Some(all), Some(new)) = (all.as_object_mut(), data.as_object()) {
        all.extend(new.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())));
    }
    conn.execute(
        "INSERT INTO conversation_entries (conversation_id, key, kind, data, at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(conversation_id, key) DO UPDATE SET data = ?4",
        (id, key, kind, all.to_string(), at),
    )?;
    Ok(json!({"key": key, "kind": kind, "data": all, "at": at}))
}

/// The conversation an agent session belongs to, with its project.
pub fn of_session(conn: &Connection, sid: &str) -> Option<(i64, Option<i64>)> {
    conn.query_row("SELECT id, project_id FROM conversations WHERE session = ?1", [sid], |r| Ok((r.get(0)?, r.get(1)?))).ok()
}

pub fn list(conn: &Connection) -> anyhow::Result<Vec<Value>> {
    db::query(conn, &format!("{ROW} ORDER BY c.updated_at DESC, c.id DESC"), &[])
}

fn row(conn: &Connection, id: i64) -> anyhow::Result<Value> {
    db::query_one(conn, &format!("{ROW} WHERE c.id = ?1"), &[&id])?.ok_or_else(|| anyhow::anyhow!("unknown conversation #{id}"))
}

pub fn agents_info(conn: &Connection) -> anyhow::Result<Vec<Value>> {
    let mut rows = db::query(conn, "SELECT * FROM agent_info", &[])?;
    for r in &mut rows {
        for k in ["models", "limits"] {
            r[k] = r[k].as_str().and_then(|t| serde_json::from_str(t).ok()).unwrap_or(json!([]));
        }
        r["defaults"] = r["defaults"].as_str().and_then(|t| serde_json::from_str(t).ok()).unwrap_or(Value::Null);
    }
    Ok(rows)
}

/// Claude's commands in a folder: its own, the user's, and the project's once it has worked there.
pub fn commands(conn: &Connection, cwd: &str) -> Value {
    let list: Option<String> = conn.query_row("SELECT list FROM agent_commands WHERE cwd IN (?1, '') ORDER BY cwd DESC LIMIT 1", [cwd], |r| r.get(0)).ok();
    list.and_then(|l| serde_json::from_str(&l).ok()).unwrap_or(json!([]))
}

fn save_commands(conn: &Connection, cwd: &str, list: &Value) -> anyhow::Result<()> {
    conn.execute("INSERT INTO agent_commands (cwd, list) VALUES (?1, ?2) ON CONFLICT(cwd) DO UPDATE SET list = ?2", (cwd, list.to_string()))?;
    Ok(())
}

pub fn save_info(conn: &Connection, agent: &str, column: &str, value: &Value) -> anyhow::Result<()> {
    conn.execute("INSERT OR IGNORE INTO agent_info (agent) VALUES (?1)", [agent])?;
    conn.execute(&format!("UPDATE agent_info SET {column} = ?1 WHERE agent = ?2"), (value.to_string(), agent))?;
    if column == "limits" {
        conn.execute("UPDATE agent_info SET limits_at = ?1 WHERE agent = ?2", (db::now(), agent))?;
    }
    Ok(())
}

/// Everything the page needs to show a conversation, what is being written included.
pub fn get(state: &AppState, id: i64) -> anyhow::Result<Value> {
    // same order as everywhere: the open conversations, then one of them, then the database
    let open = state.convos.open.lock().unwrap();
    let live = open.get(&id).map(|h| h.live.lock().unwrap());
    let conn = state.db.lock().unwrap();
    let mut entries = db::query(&conn, "SELECT key, kind, data, at FROM conversation_entries WHERE conversation_id = ?1 ORDER BY id", &[&id])?;
    for e in &mut entries {
        e["data"] = e["data"].as_str().and_then(|d| serde_json::from_str(d).ok()).unwrap_or(json!({}));
    }
    let asks = live.as_ref().map(|l| json!(l.asks)).unwrap_or(json!([]));
    for p in live.iter().flat_map(|l| &l.partials) {
        let e = json!({"key": p.key, "kind": p.kind, "data": {"text": p.text}, "at": db::now()});
        match entries.iter_mut().find(|x| x["key"] == p.key.as_str()) {
            Some(known) => *known = e,
            None => entries.push(e),
        }
    }
    let worked = live.as_ref().map_or(0, |l| l.worked().as_millis() as u64);
    Ok(json!({"conversation": row(&conn, id)?, "entries": entries, "asks": asks, "worked_ms": worked}))
}

// ---------------------------------------------------------------- what an agent may do

/// Settings of agents and tools: writing them could give an agent more rights, or run code later.
const GUARDED: &[&str] = &[".git", ".claude", ".codex", ".gemini", ".antigravity", ".agents", ".vscode", ".mcp.json", ".envrc"];

/// Is this file plainly inside the working folder?
fn inside(cwd: &str, path: &str) -> bool {
    let rel = if path.starts_with('/') { path.strip_prefix(cwd.trim_end_matches('/')).and_then(|r| r.strip_prefix('/')) } else { Some(path) };
    rel.is_some_and(|r| !r.is_empty() && !r.contains('\\') && r.split('/').all(|s| s != ".." && !GUARDED.contains(&s)))
}

/// What "always in this conversation" covers: this exact command, this tool, or the files of the folder.
/// shortcut: exact commands only, allow families of commands if that asks too often
fn rule(ask: &Ask, cwd: &str) -> String {
    match ask.act {
        "edit" if !ask.paths.is_empty() && ask.paths.iter().all(|p| inside(cwd, p)) => "edits".into(),
        "edit" => format!("edit {}", ask.paths.join("\n")),
        "command" => format!("command {}", ask.detail),
        _ => format!("tool {}", ask.tool),
    }
}

/// A tool of the orchestrator's own server, which checks by itself what it may do.
fn own_tool(ask: &Ask) -> bool {
    ask.kind == "permission" && ask.act == "other" && (ask.tool == agents::CANVAS || ask.tool.starts_with(&format!("mcp__{}__", agents::CANVAS)))
}

/// A conversation's choice of MCP servers, with Hubkeep's own turned off.
fn without_hub(chosen: &str) -> String {
    let mut v: Value = serde_json::from_str(chosen).unwrap_or_else(|_| json!({}));
    v[agents::HUB] = json!(false);
    v.to_string()
}

/// May the agent go on without asking the user?
fn granted(ask: &Ask, mode: &str, cwd: &str, allowed: &HashSet<String>) -> bool {
    if ask.kind != "permission" {
        return false;
    }
    if mode == "bypass" {
        return true;
    }
    let rule = rule(ask, cwd);
    allowed.contains(&rule) || (mode == "edits" && rule == "edits")
}

// ---------------------------------------------------------------- events for the page

fn emit(state: &AppState, id: i64, what: Value) {
    let mut v = what;
    v["id"] = json!(id);
    let _ = state.app.emit("hub://convo", v);
}

fn emit_state(state: &AppState, id: i64, live: &Mutex<Live>) {
    let (asks, worked) = {
        let l = live.lock().unwrap();
        (json!(l.asks), l.worked().as_millis() as u64)
    };
    let conversation = row(&state.db.lock().unwrap(), id).unwrap_or(Value::Null);
    emit(state, id, json!({"conversation": conversation, "asks": asks, "worked_ms": worked}));
    state.emit_changed();
}

fn entry(state: &AppState, id: i64, key: &str, kind: &str, data: Value) {
    let saved = put(&state.db.lock().unwrap(), id, key, kind, &data);
    match saved {
        Ok(e) => emit(state, id, json!({"entry": e})),
        Err(err) => eprintln!("conversation {id}: {err}"),
    }
}

/// Change the state of a conversation, and of the session shown among the agents.
fn set_state(state: &AppState, id: i64, live: &Mutex<Live>, to: &str) {
    live.lock().unwrap().clock(to == "working");
    let done = || -> anyhow::Result<()> {
        let conn = state.db.lock().unwrap();
        conn.execute("UPDATE conversations SET state = ?1, updated_at = ?2 WHERE id = ?3", (to, db::now(), id))?;
        track(&conn, id, if to == "error" { "idle" } else { to })
    };
    if let Err(err) = done() {
        eprintln!("conversation {id}: {err}");
    }
    emit_state(state, id, live);
}

/// Keep the agent list up to date. Claude Code's hooks do it too, and add what only they know.
fn track(conn: &Connection, id: i64, to: &str) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO sessions (id, project_id, cwd, branch, state, agent, task, started_at, last_event_at)
           SELECT session, project_id, cwd, branch, ?1, agent, title, ?2, ?2 FROM conversations WHERE id = ?3 AND project_id IS NOT NULL AND session IS NOT NULL AND session != '' AND started = 1
         ON CONFLICT(id) DO UPDATE SET state = CASE WHEN ?1 = 'idle' AND sessions.state = 'background' THEN 'background' ELSE ?1 END, last_event_at = ?2, ended_at = CASE ?1 WHEN 'ended' THEN ?2 END,
           message = CASE WHEN sessions.state = 'waiting' AND ?1 != 'waiting' THEN NULL ELSE message END",
        (to, db::now(), id),
    )?;
    Ok(())
}

// ---------------------------------------------------------------- user actions

pub struct New {
    pub project: Option<i64>,
    pub agent: String,
    pub model: String,
    pub effort: String,
    pub mode: String,
    pub branch: Option<String>, // work in a new worktree on this branch
    pub role: &'static str,     // "orchestrator", or empty
    pub parent: Option<i64>,    // the orchestrator that started it
    pub mcp: Value, // MCP servers turned on or off here only, by name
}

fn check_mode(agent: &str, mode: &str) -> anyhow::Result<()> {
    anyhow::ensure!(matches!(mode, "ask" | "edits" | "auto" | "bypass") || (mode == "plan" && agent != "codex"), "invalid mode {mode}");
    Ok(())
}

/// Values that end up on a command line.
fn check_word(v: &str) -> anyhow::Result<()> {
    anyhow::ensure!(v.len() < 100 && !v.starts_with('-') && v.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:/[]".contains(c)), "invalid value {v}");
    Ok(())
}

fn title_of(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("…");
    hooks::truncate(line.trim_start_matches('#').trim(), 60)
}

/// A new worktree of the project next to it, like the ones the agents make: `<project>.worktrees/<branch>`.
fn worktree(state: &AppState, project: &str, branch: &str) -> anyhow::Result<String> {
    let git = |args: &[&str]| -> anyhow::Result<std::process::Output> { Ok(launcher::wsl_command(state).args(["-e", "git", "-C", project]).args(args).output()?) };
    anyhow::ensure!(!branch.starts_with('-') && git(&["check-ref-format", "--branch", branch])?.status.success(), "invalid branch name: {branch}");
    let cwd = format!("{project}.worktrees/{}", branch.replace('/', "-"));
    let base = if git(&["rev-parse", "--verify", "-q", "origin/HEAD"])?.status.success() { "origin/HEAD" } else { "HEAD" };
    let out = git(&["worktree", "add", "--no-track", "-b", branch, &cwd, base])?;
    anyhow::ensure!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr).trim());
    Ok(cwd)
}

/// Where an agent without a project works: "the files of the folder" must not mean the whole home.
pub fn own_folder(state: &AppState) -> anyhow::Result<String> {
    let home = state.wsl().home;
    anyhow::ensure!(!home.is_empty(), "WSL not detected: {}", state.wsl().error.unwrap_or_default());
    let dir = format!("{home}/.hubkeep/chat");
    anyhow::ensure!(launcher::wsl_command(state).args(["-e", "mkdir", "-p", &dir]).status()?.success(), "could not create {dir}");
    Ok(dir)
}

pub fn create(state: &AppState, n: New) -> anyhow::Result<i64> {
    anyhow::ensure!(agents::AGENTS.contains(&n.agent.as_str()), "unknown agent {}", n.agent);
    check_mode(&n.agent, &n.mode)?;
    check_word(&n.model)?;
    check_word(&n.effort)?;
    let cwd = match n.project {
        Some(p) => {
            let path: String = state.db.lock().unwrap().query_row("SELECT path FROM projects WHERE id = ?1", [p], |r| r.get(0))?;
            match n.branch.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
                Some(b) => worktree(state, &path, b)?,
                None => path,
            }
        }
        None => {
            own_folder(state)?
        }
    };
    let branch = hooks::git_branch(&state.win_path(&cwd), &state.distro());
    let conn = state.db.lock().unwrap();
    conn.execute(
        "INSERT INTO conversations (project_id, agent, title, cwd, branch, model, effort, mode, created_at, updated_at, role, parent, mcp) VALUES (?1,?2,'…',?3,?4,?5,?6,?7,?8,?8,?9,?10,?11)",
        (n.project, &n.agent, &cwd, &branch, &n.model, &n.effort, &n.mode, db::now(), n.role, n.parent, if n.mcp.is_object() { n.mcp.to_string() } else { "{}".into() }),
    )?;
    Ok(conn.last_insert_rowid())
}

/// Carry on in the app a session that ran in a terminal.
pub fn adopt(state: &AppState, sid: &str) -> anyhow::Result<i64> {
    anyhow::ensure!(paths::safe_session_id(sid), "invalid session id");
    if let Some((id, _)) = of_session(&state.db.lock().unwrap(), sid) {
        return Ok(id);
    }
    anyhow::ensure!(!terminal::live(state).unwrap_or_default().iter().any(|l| l.session_id == sid), "session_live");
    let s = db::query_one(&state.db.lock().unwrap(), "SELECT * FROM sessions WHERE id = ?1", &[&sid])?.ok_or_else(|| anyhow::anyhow!("unknown session"))?;
    let history = s["transcript_path"].as_str().and_then(|p| std::fs::read_to_string(state.win_path(p)).ok()).map(|t| agents::claude_history(&t)).unwrap_or_default();
    let title = title_of(s["task"].as_str().or(s["last_prompt"].as_str()).unwrap_or(""));
    let mode = state.settings().chat_mode;
    let mut conn = state.db.lock().unwrap();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO conversations (project_id, agent, title, cwd, branch, session, started, mode, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8,?9)",
        (s["project_id"].as_i64(), s["agent"].as_str(), title, s["cwd"].as_str(), s["branch"].as_str(), sid, mode, s["started_at"].as_str(), db::now()),
    )?;
    let id = tx.last_insert_rowid();
    for (key, kind, data, at) in history {
        put_at(&tx, id, &key, kind, &data, &at)?;
    }
    tx.commit()?;
    Ok(id)
}

/// Give a command to the conversation's process. False when it has none.
fn tell(state: &AppState, id: i64, cmd: Cmd) -> bool {
    state.convos.open.lock().unwrap().get(&id).is_some_and(|h| h.tx.send(cmd).is_ok())
}

pub struct Upload {
    pub name: String,
    pub mime: String,
    pub data: String,
}

pub fn send(state: &Shared, id: i64, text: String, uploads: Vec<Upload>) -> anyhow::Result<()> {
    deliver(state, id, text, uploads, false)
}

/// A message Hubkeep writes itself, shown apart from the developer's.
pub fn send_auto(state: &Shared, id: i64, text: String) -> anyhow::Result<()> {
    deliver(state, id, text, vec![], true)
}

fn deliver(state: &Shared, id: i64, text: String, uploads: Vec<Upload>, auto: bool) -> anyhow::Result<()> {
    use base64::Engine;
    anyhow::ensure!(!text.trim().is_empty() || !uploads.is_empty(), "empty message");
    let mut files = vec![];
    for (i, f) in uploads.into_iter().enumerate() {
        let bytes = base64::engine::general_purpose::STANDARD.decode(&f.data)?;
        anyhow::ensure!(bytes.len() <= MAX_FILE, "{}: larger than 20 MB", f.name);
        let safe: String = f.name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_".contains(c) { c } else { '_' }).collect();
        let path = state.data_dir.join("attachments").join(format!("chat-{id}-{}-{i}-{safe}", chrono::Utc::now().timestamp_millis()));
        std::fs::write(&path, bytes)?;
        let image = matches!(f.mime.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/webp");
        files.push(File { name: f.name, mime: f.mime, path: paths::windows_to_wsl(&path.to_string_lossy()), data: if image { f.data } else { String::new() } });
    }
    let saved = {
        let conn = state.db.lock().unwrap();
        let first: bool = conn.query_row("SELECT title = '…' FROM conversations WHERE id = ?1", [id], |r| r.get(0))?;
        if first {
            conn.execute("UPDATE conversations SET title = ?1 WHERE id = ?2", (title_of(&text), id))?;
        }
        conn.execute("UPDATE conversations SET archived = 0 WHERE id = ?1", [id])?;
        conn.execute("UPDATE sessions SET last_prompt = ?1, est_min = NULL, est_max = NULL WHERE id = (SELECT session FROM conversations WHERE id = ?2)", (hooks::truncate(&text, 500), id))?;
        put(&conn, id, &format!("me:{}", chrono::Utc::now().timestamp_micros()), "user", &json!({"text": text, "files": files, "auto": auto.then_some(true)}))?
    };
    emit(state, id, json!({"entry": saved}));
    let mut cmd = Cmd::Prompt(text, files);
    let live = {
        let mut open = state.convos.open.lock().unwrap();
        // under the lock `shutdown` takes to stop them all: none is left behind
        anyhow::ensure!(!closing(state), "Hubkeep is closing");
        if let Some(h) = open.get(&id) {
            match h.tx.send(cmd) {
                Ok(()) => return Ok(()),
                Err(back) => cmd = back.0,
            }
        }
        let (tx, rx) = unbounded_channel();
        let _ = tx.send(cmd);
        let live = Arc::new(Mutex::new(Live::default()));
        open.insert(id, Handle { tx, live: live.clone() });
        tauri::async_runtime::spawn(run(state.clone(), id, rx, live.clone()));
        live
    };
    set_state(state, id, &live, "working");
    Ok(())
}

pub fn answer(state: &AppState, id: i64, ask: String, a: Answer) -> bool {
    tell(state, id, Cmd::Answer(ask, a))
}

pub fn interrupt(state: &AppState, id: i64) -> bool {
    // stopped on purpose: nothing to report about it
    let _ = state.db.lock().unwrap().execute("UPDATE conversations SET report = 0 WHERE id = ?1", [id]);
    tell(state, id, Cmd::Interrupt)
}

pub fn update(state: &AppState, id: i64, patch: &Value) -> anyhow::Result<()> {
    let restart = {
        let conn = state.db.lock().unwrap();
        let agent: String = conn.query_row("SELECT agent FROM conversations WHERE id = ?1", [id], |r| r.get(0))?;
        if let Some(t) = patch["title"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
            conn.execute("UPDATE conversations SET title = ?1, renamed = 1 WHERE id = ?2", (hooks::truncate(t, 120), id))?;
        }
        if let Some(a) = patch["archived"].as_bool() {
            conn.execute("UPDATE conversations SET archived = ?1, report = report AND NOT ?1 WHERE id = ?2", (a, id))?;
        }
        let mut restart = false;
        for k in ["model", "effort", "mode"] {
            if let Some(v) = patch[k].as_str() {
                if k == "mode" { check_mode(&agent, v)? } else { check_word(v)? }
                restart |= conn.execute(&format!("UPDATE conversations SET {k} = ?1 WHERE id = ?2 AND {k} != ?1"), (v, id))? > 0;
            }
        }
        if patch["mcp"].is_object() {
            restart |= conn.execute("UPDATE conversations SET mcp = ?1 WHERE id = ?2 AND mcp != ?1", (patch["mcp"].to_string(), id))? > 0;
        }
        restart || patch["restart"] == true
    };
    if restart {
        tell(state, id, Cmd::Restart);
    }
    if patch["archived"] == true {
        tell(state, id, Cmd::Stop);
    }
    let conversation = row(&state.db.lock().unwrap(), id)?;
    emit(state, id, json!({"conversation": conversation}));
    state.emit_changed();
    Ok(())
}

/// Forget a conversation. The agent keeps its own copy of it.
pub fn delete(state: &Shared, id: i64) -> anyhow::Result<()> {
    tell(state, id, Cmd::Stop);
    let conn = state.db.lock().unwrap();
    let parent = parent_of(&conn, id);
    // ids are used again: what its own agents owe must not go to the next conversation
    conn.execute("UPDATE conversations SET report = 0 WHERE parent = ?1", [id])?;
    for e in db::query(&conn, "SELECT data FROM conversation_entries WHERE conversation_id = ?1 AND kind = 'user'", &[&id])? {
        let data: Value = e["data"].as_str().and_then(|d| serde_json::from_str(d).ok()).unwrap_or_default();
        for f in data["files"].as_array().into_iter().flatten() {
            let name = f["path"].as_str().and_then(|p| p.rsplit('/').next()).unwrap_or("");
            if name.starts_with(&format!("chat-{id}-")) {
                let _ = std::fs::remove_file(state.data_dir.join("attachments").join(name));
            }
        }
    }
    track(&conn, id, "ended")?;
    // ids are used again: the answers must not go to the next conversation
    conn.execute("UPDATE modules SET config = json_remove(config, '$.conversation_id') WHERE kind = 'questions' AND json_extract(config, '$.conversation_id') = ?1", [id])?;
    conn.execute("DELETE FROM conversations WHERE id = ?1", [id])?;
    drop(conn);
    if let Some(o) = parent {
        workspace::report(state, o); // it may have been the last one waited for
    }
    state.emit_changed();
    Ok(())
}

fn parent_of(conn: &Connection, id: i64) -> Option<i64> {
    conn.query_row("SELECT parent FROM conversations WHERE id = ?1", [id], |r| r.get(0)).unwrap_or(None)
}

/// An agent has stopped working: its orchestrator may be owed a report.
fn report_to_parent(state: &Shared, id: i64) {
    let parent = parent_of(&state.db.lock().unwrap(), id);
    if let Some(o) = parent {
        workspace::report(state, o);
    }
}

/// The page shows these conversations now.
pub fn view(state: &AppState, ids: Vec<i64>) {
    let read = state.db.lock().unwrap().execute("UPDATE conversations SET unread = 0 WHERE unread = 1 AND id IN (SELECT value FROM json_each(?1))", [json!(ids).to_string()]).unwrap_or(0);
    *state.convos.viewing.lock().unwrap() = ids.into_iter().collect();
    if read > 0 {
        state.emit_changed();
    }
}

/// The orchestrator a key was given to.
pub fn of_key(state: &AppState, key: &str) -> Option<i64> {
    state.convos.keys.lock().unwrap().get(key).copied()
}

fn on_screen(state: &AppState, id: i64) -> bool {
    use tauri::Manager;
    state.convos.viewing.lock().unwrap().contains(&id) && state.app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false))
}

/// Agents in the middle of something.
pub fn busy(conn: &Connection) -> i64 {
    conn.query_row("SELECT count(*) FROM conversations WHERE state IN ('working','waiting')", [], |r| r.get(0)).unwrap_or(0)
}

pub fn closing(state: &AppState) -> bool {
    state.convos.closing.load(Ordering::SeqCst)
}

/// Hubkeep is closing: stop every agent, and give them a moment to save their session.
pub fn shutdown(state: &AppState) {
    state.convos.closing.store(true, Ordering::SeqCst);
    for h in state.convos.open.lock().unwrap().values() {
        let _ = h.tx.send(Cmd::Stop);
    }
    let start = Instant::now();
    while !state.convos.open.lock().unwrap().is_empty() && start.elapsed() < Duration::from_secs(6) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

// ---------------------------------------------------------------- processes

/// PATH of the user's own shell: the agents are often installed where only its startup files point to.
static PATH: OnceLock<Mutex<Option<String>>> = OnceLock::new();

pub fn user_path(state: &AppState) -> anyhow::Result<String> {
    let mut known = PATH.get_or_init(Default::default).lock().unwrap();
    if let Some(p) = &*known {
        return Ok(p.clone());
    }
    let shell = state.settings().shell;
    let out = launcher::wsl_command(state).args(["-e", &shell, "-lic", r#"printf '\n<<%s>>\n' "$PATH""#]).stdin(Stdio::null()).output()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let path = text.rsplit_once("<<").and_then(|(_, r)| r.split_once(">>")).map(|(p, _)| p.to_string());
    let path = path.ok_or_else(|| anyhow::anyhow!("could not start {shell} in WSL: {}", String::from_utf8_lossy(&out.stderr).trim()))?;
    *known = Some(path.clone());
    Ok(path)
}

fn forget_path() {
    *PATH.get_or_init(Default::default).lock().unwrap() = None;
}

/// Run an agent's program in WSL, without a window. It writes its process id first, then says "missing" if it is not installed.
pub fn command(state: &AppState, path: &str, cwd: Option<&str>, program: &str, args: &[String]) -> Command {
    let mut c = launcher::wsl_command(state);
    if let Some(d) = cwd {
        c.args(["--cd", d]);
    }
    c.args(["-e", "env", &format!("PATH={path}"), "sh", "-c", r#"echo "$$" >&2; command -v "$1" >/dev/null || exit 127; exec "$@""#, "sh", program]).args(args);
    let mut c = Command::from(c);
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    c
}

pub struct Process {
    child: Child,
    stdin: Option<ChildStdin>,
    pub lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    errors: Arc<Mutex<String>>, // first line: the process id in WSL
}

impl Process {
    pub fn spawn(mut c: Command) -> anyhow::Result<Self> {
        let mut child = c.spawn()?;
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let errors = Arc::new(Mutex::new(String::new()));
        let (mut stderr, kept) = (child.stderr.take().unwrap(), errors.clone());
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n @ 1..) = stderr.read(&mut buf).await {
                let mut k = kept.lock().unwrap();
                if k.len() < 100_000 {
                    k.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
        });
        Ok(Self { stdin: child.stdin.take(), child, lines, errors })
    }

    pub async fn write(&mut self, v: &Value) -> bool {
        let Some(stdin) = &mut self.stdin else { return false };
        stdin.write_all(format!("{v}\n").as_bytes()).await.is_ok() && stdin.flush().await.is_ok()
    }

    /// Why it stopped, from what it wrote.
    pub fn reason(&self) -> String {
        let e = self.errors.lock().unwrap();
        let lines: Vec<&str> = e.lines().skip(1).filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(8)..].join("\n")
    }

    /// Once it has stopped: the program is not installed.
    pub async fn missing(&mut self) -> bool {
        let code = tokio::time::timeout(Duration::from_secs(3), self.child.wait()).await;
        let missing = matches!(code, Ok(Ok(s)) if s.code() == Some(127));
        if missing {
            forget_path();
        }
        missing
    }

    /// Close it properly, by force after a few seconds.
    pub async fn stop(mut self, state: &AppState) -> Option<i32> {
        self.stdin = None; // the end of its input tells it to leave
        // nobody reads what it still writes: drain it, or it would block
        let out = tokio::time::timeout(Duration::from_secs(3), async {
            while let Ok(Some(_)) = self.lines.next_line().await {}
            self.child.wait().await
        });
        if let Ok(Ok(status)) = out.await {
            return status.code();
        }
        let pid = self.errors.lock().unwrap().lines().next().unwrap_or("").trim().to_string();
        if pid.parse::<u32>().is_ok_and(|p| p > 1) {
            let _ = Command::from(launcher::wsl_command(state)).args(["-e", "kill", "-TERM", &pid]).status().await;
        }
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
        let _ = self.child.kill().await;
        None
    }
}

/// Everything about one conversation while it has a process, or is about to.
async fn run(state: Shared, id: i64, mut rx: UnboundedReceiver<Cmd>, live: Arc<Mutex<Live>>) {
    let mut queue = Queue::new();
    loop {
        // wait for the first message only as long as nothing else can bring one
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                Cmd::Prompt(t, f) => queue.push_back((t, f)),
                Cmd::Stop | Cmd::Interrupt => queue.clear(), // stopped before it could start
                _ => {}
            }
        }
        if !queue.is_empty() {
            let mut error = session(&state, id, &mut rx, &mut queue, &live).await.err().map(|e| e.to_string());
            flush(&state, id, &live);
            clear(&live);
            if let Some(e) = error.take() {
                queue.clear();
                entry(&state, id, &format!("error:{}", chrono::Utc::now().timestamp_millis()), "error", json!({"text": e}));
                finish(&state, id, &live, Some(e));
            }
        }
        // a message may arrive right now: checked and removed under the same lock as `send`
        let mut open = state.convos.open.lock().unwrap();
        if queue.is_empty() && rx.is_empty() {
            let conn = state.db.lock().unwrap();
            let _ = conn.execute("UPDATE conversations SET state = 'idle' WHERE id = ?1 AND state IN ('working','waiting')", [id]);
            let _ = track(&conn, id, "ended");
            open.remove(&id);
            break;
        }
    }
    emit_state(&state, id, &live);
    report_to_parent(&state, id);
}

/// Store the text being written. It is kept in memory: more may come under the same key.
fn flush(state: &AppState, id: i64, live: &Mutex<Live>) {
    let texts: Vec<_> = live.lock().unwrap().partials.iter().filter(|p| !p.text.trim().is_empty()).map(|p| (p.key.clone(), p.kind, p.text.clone())).collect();
    for (key, kind, text) in texts {
        entry(state, id, &key, kind, json!({"text": text}));
    }
}

/// Nothing is asked or written any more.
fn clear(live: &Mutex<Live>) {
    let mut l = live.lock().unwrap();
    l.asks.clear();
    l.partials.clear();
    (l.worked, l.since) = (Duration::ZERO, None);
}

/// End of a turn: tell the page, and the user if they are elsewhere.
fn finish(state: &Shared, id: i64, live: &Mutex<Live>, error: Option<String>) {
    let seen = on_screen(state, id);
    let _ = state.db.lock().unwrap().execute("UPDATE conversations SET unread = ?1 WHERE id = ?2", (!seen, id));
    set_state(state, id, live, if error.is_some() { "error" } else { "idle" });
    // still at work in the background: the agent starts a turn by itself when that ends
    if seen || (error.is_none() && in_background(state, id)) {
        return;
    }
    let last: Option<String> = state.db.lock().unwrap()
        .query_row("SELECT json_extract(data, '$.text') FROM conversation_entries WHERE conversation_id = ?1 AND kind = 'text' ORDER BY id DESC LIMIT 1", [id], |r| r.get(0)).unwrap_or(None);
    match error {
        Some(e) => announce(state, id, hooks::Why::Error, &e),
        None => {
            let text = hooks::plain(&last.unwrap_or_default());
            match hooks::closing_question(&text) {
                Some(q) => announce(state, id, hooks::Why::Question, q),
                None => announce(state, id, hooks::Why::Done, &text),
            }
        }
    }
}

/// A shell or a subagent of the agent still runs (Claude Code's hooks say so).
fn in_background(state: &AppState, id: i64) -> bool {
    state.db.lock().unwrap().query_row("SELECT s.state = 'background' FROM sessions s JOIN conversations c ON c.session = s.id WHERE c.id = ?1", [id], |r| r.get(0)).unwrap_or(false)
}

fn announce(state: &Shared, id: i64, why: hooks::Why, text: &str) {
    let Ok(c) = row(&state.db.lock().unwrap(), id) else { return };
    let s = state.settings();
    if !why.wanted(&s) {
        return;
    }
    let name = c["project_name"].as_str().or(c["title"].as_str()).unwrap_or("Hubkeep");
    let title = format!("{name} · {}", why.label(s.language == "en"));
    let link = format!("chat-{id}");
    state.toast(&Toast { title: &title, body: &hooks::truncate(text, 240), session: Some(&link), project: c["project_id"].as_i64(), footer: c["title"].as_str() });
}

/// A click on a notification of a conversation ("chat-<id>").
pub fn clicked(state: &AppState, link: &str) -> bool {
    let Some(id) = link.strip_prefix("chat-").and_then(|i| i.parse::<i64>().ok()) else { return false };
    crate::show_main(&state.app);
    let _ = state.app.emit("hub://open-chat", id);
    true
}

async fn session(state: &Shared, id: i64, rx: &mut UnboundedReceiver<Cmd>, queue: &mut Queue, live: &Mutex<Live>) -> anyhow::Result<()> {
    let c = row(&state.db.lock().unwrap(), id)?;
    let s = |k: &str| c[k].as_str().unwrap_or("").to_string();
    let (agent, cwd) = (s("agent"), s("cwd"));
    let resume = c["started"] == 1;
    let mut start = Start { agent: agent.clone(), cwd: cwd.clone(), session: s("session"), resume, model: s("model"), effort: s("effort"), mode: s("mode"), ..Default::default() };
    let orchestrator = c["role"] == "orchestrator";
    if orchestrator {
        let key = format!("{}{}", uuid(), uuid());
        let mut keys = state.convos.keys.lock().unwrap();
        keys.retain(|_, of| *of != id);
        // another program on the port would leave it without its tools
        if let Some(e) = state.server_error.read().unwrap().as_ref() {
            anyhow::bail!("the orchestrator needs Hubkeep's local server, which is stopped ({e}): change its port in the settings");
        }
        start.tools_url = format!("http://127.0.0.1:{}/canvas/{key}", state.settings().port);
        keys.insert(key, id);
    }
    let st = state.clone();
    let (branch, sid) = (c["branch"].as_str().map(String::from), start.session.clone());
    let (project, mut mcp, ai) = (c["project_id"].as_i64(), s("mcp"), agent.clone());
    if orchestrator {
        mcp = without_hub(&mcp); // the workspace server has the same tools, and runs them without asking
    }
    let (path, mcp_off) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        launcher::ensure_cwd(&st, &cwd, branch)?;
        // two processes on the same conversation would mix it up
        let elsewhere = resume && terminal::live(&st).unwrap_or_default().iter().any(|l| l.session_id == sid);
        anyhow::ensure!(!elsewhere, "session_live");
        Ok((user_path(&st)?, servers::off_for(&st, &ai, project, &mcp)?))
    })
    .await??;
    start.mcp_off = mcp_off;
    if agent == "claude" && !resume {
        start.session = uuid();
        state.db.lock().unwrap().execute("UPDATE conversations SET session = ?1 WHERE id = ?2", (&start.session, id))?;
    }
    let cwd = start.cwd.clone();
    let mut proto = Proto::new(start);
    let mut p = Process::spawn(command(state, &path, Some(&cwd), agents::program(&agent), &proto.args()))?;
    for m in proto.hello() {
        p.write(&m).await;
    }

    let (mut ready, mut working, mut restart) = (false, false, false);
    let mut used = json!({});
    let mut last_used = tokio::time::Instant::now();
    let ended = loop {
        if ready && !working {
            if restart && !queue.is_empty() {
                break Ok(()); // with the new model or mode, then the message
            }
            if let Some((text, files)) = queue.pop_front() {
                working = true;
                for m in proto.prompt(&text, &files) {
                    p.write(&m).await;
                }
                set_state(state, id, live, "working");
            } else if restart {
                break Ok(());
            }
        }
        tokio::select! {
            line = p.lines.next_line() => {
                let line = match line {
                    Ok(Some(l)) => l,
                    _ => break Err(()),
                };
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                last_used = tokio::time::Instant::now();
                for out in proto.read(&v) {
                    match out {
                        Out::Write(m) => { p.write(&m).await; }
                        Out::Ready => ready = true,
                        // a turn the agent starts by itself, when its background work ends
                        Out::Busy => if !working {
                            working = true;
                            set_state(state, id, live, "working");
                        },
                        Out::Session(sid) => {
                            {
                                let conn = state.db.lock().unwrap();
                                conn.execute("UPDATE conversations SET session = ?1, started = 1 WHERE id = ?2", (&sid, id))?;
                                track(&conn, id, "working")?;
                            }
                            state.emit_changed();
                        }
                        Out::Ask(ask) => {
                            let mode: String = state.db.lock().unwrap().query_row("SELECT mode FROM conversations WHERE id = ?1", [id], |r| r.get(0))?;
                            if (orchestrator && own_tool(&ask)) || granted(&ask, &mode, &cwd, &live.lock().unwrap().allowed) {
                                let m = proto.answer(&ask, &Answer { allow: true, ..Default::default() });
                                p.write(&m).await;
                                continue;
                            }
                            let (why, text) = match ask.kind {
                                "question" => (hooks::Why::Question, ask.questions[0]["question"].as_str().unwrap_or("").to_string()),
                                "plan" => (hooks::Why::Question, title_of(&ask.detail)),
                                _ => (hooks::Why::Permission, format!("{} : {}", ask.tool, ask.detail)),
                            };
                            live.lock().unwrap().asks.push(ask);
                            let _ = state.db.lock().unwrap().execute("UPDATE sessions SET message = ?1 WHERE id = (SELECT session FROM conversations WHERE id = ?2)", (hooks::truncate(&text, 1000), id));
                            set_state(state, id, live, "waiting");
                            if !on_screen(state, id) {
                                announce(state, id, why, &text);
                            }
                        }
                        Out::Answered(ask) => forget(state, id, live, &ask),
                        Out::Entry { key, kind, data } => {
                            {
                                let mut l = live.lock().unwrap();
                                l.partials.retain(|p| p.key != key);
                            }
                            if kind == "tool" {
                                flush(state, id, live); // what was said before comes first
                            }
                            entry(state, id, &key, kind, data);
                        }
                        Out::Delta { key, kind, text } => {
                            let at = {
                                let mut l = live.lock().unwrap();
                                let i = l.partials.iter().position(|p| p.key == key).unwrap_or_else(|| {
                                    l.partials.push(Partial { key: key.clone(), kind, text: String::new(), len: 0 });
                                    l.partials.len() - 1
                                });
                                let part = &mut l.partials[i];
                                let at = part.len;
                                part.text.push_str(&text);
                                part.len += text.encode_utf16().count();
                                at
                            };
                            emit(state, id, json!({"delta": {"key": key, "kind": kind, "text": text, "at": at}}));
                        }
                        Out::Title(t) => {
                            let t = hooks::truncate(t.trim(), 80);
                            if !t.is_empty() && state.db.lock().unwrap().execute("UPDATE conversations SET title = ?1 WHERE id = ?2 AND renamed = 0", (t, id))? > 0 {
                                emit_state(state, id, live);
                            }
                        }
                        Out::Context(used, window) => {
                            let conn = state.db.lock().unwrap();
                            conn.execute("UPDATE conversations SET context = CASE WHEN ?1 > 0 THEN ?1 ELSE context END, context_window = coalesce(?2, context_window) WHERE id = ?3", (used, window, id))?;
                            let conversation = row(&conn, id)?;
                            drop(conn);
                            emit(state, id, json!({"conversation": conversation}));
                        }
                        Out::Models(m) => save_info(&state.db.lock().unwrap(), &agent, "models", &m)?,
                        Out::Defaults(_) => {} // only asked without a conversation
                        Out::Commands(l) => {
                            save_commands(&state.db.lock().unwrap(), &cwd, &l)?;
                            let _ = state.app.emit("hub://agents", ());
                        }
                        Out::Used(u) => used = u,
                        Out::Limits(l) => {
                            save_info(&state.db.lock().unwrap(), &agent, "limits", &l)?;
                            let _ = state.app.emit("hub://agents", ());
                        }
                        Out::Done(error) => {
                            working = false;
                            flush(state, id, live);
                            let worked = live.lock().unwrap().worked().as_millis() as u64;
                            clear(live);
                            let mut turn = std::mem::replace(&mut used, json!({}));
                            if worked >= 1000 || turn["tokens"].is_number() {
                                turn["ms"] = json!(worked);
                                entry(state, id, &format!("turn:{}", chrono::Utc::now().timestamp_millis()), "turn", turn);
                            }
                            if let Some(e) = &error {
                                entry(state, id, &format!("error:{}", chrono::Utc::now().timestamp_millis()), "error", json!({"text": e}));
                            }
                            if agent == "antigravity" {
                                tauri::async_runtime::spawn(antigravity_usage(state.clone(), path.clone()));
                            }
                            if !ready {
                                // refused before the conversation could start: not signed in, unknown session…
                                queue.clear();
                                finish(state, id, live, error);
                                p.stop(state).await;
                                return Ok(());
                            }
                            if queue.is_empty() || error.is_some() {
                                queue.clear();
                                finish(state, id, live, error);
                                if rx.is_empty() {
                                    report_to_parent(state, id); // its process stays: `run` does not end yet
                                }
                            }
                        }
                    }
                }
            }
            cmd = rx.recv() => {
                last_used = tokio::time::Instant::now();
                match cmd {
                    Some(Cmd::Prompt(t, f)) => queue.push_back((t, f)),
                    Some(Cmd::Answer(key, a)) => {
                        let ask = live.lock().unwrap().asks.iter().find(|x| x.id == key).cloned();
                        if let Some(ask) = ask {
                            let m = proto.answer(&ask, &a);
                            p.write(&m).await;
                            if a.allow && a.always {
                                live.lock().unwrap().allowed.insert(rule(&ask, &cwd));
                            }
                            if a.allow && ask.kind == "plan" {
                                // the plan is accepted: go on with the usual rights
                                state.db.lock().unwrap().execute("UPDATE conversations SET mode = 'edits' WHERE id = ?1", [id])?;
                                restart = true;
                            }
                            forget(state, id, live, &key);
                        }
                    }
                    Some(Cmd::Interrupt) => {
                        queue.clear();
                        // nothing to stop on the agent's side before it has started
                        if !ready {
                            break Ok(());
                        }
                        if working {
                            for m in proto.interrupt() {
                                p.write(&m).await;
                            }
                            flush(state, id, live);
                            entry(state, id, &format!("stop:{}", chrono::Utc::now().timestamp_millis()), "notice", json!({"code": "interrupted"}));
                        }
                    }
                    Some(Cmd::Restart) => {
                        restart = true;
                        if working && !orchestrator {
                            // fewer rights must not wait for the end of the turn
                            let mode: String = state.db.lock().unwrap().query_row("SELECT mode FROM conversations WHERE id = ?1", [id], |r| r.get(0))?;
                            if let Some(m) = proto.set_mode(&mode) {
                                p.write(&m).await;
                            }
                        }
                    }
                    Some(Cmd::Stop) | None => {
                        queue.clear();
                        if working && ready {
                            for m in proto.interrupt() {
                                p.write(&m).await;
                            }
                            flush(state, id, live);
                            entry(state, id, &format!("cut:{}", chrono::Utc::now().timestamp_millis()), "notice", json!({"code": "cut"}));
                            // it saves the turn when it is told, then leaves
                            tokio::time::sleep(Duration::from_millis(300)).await;
                        }
                        break Ok(());
                    }
                }
            }
            _ = tokio::time::sleep_until(last_used + IDLE), if !working => {
                if !in_background(state, id) {
                    break Ok(());
                }
                last_used = tokio::time::Instant::now();
            }
        }
    };
    let reason = p.reason();
    let code = p.stop(state).await;
    if ended.is_err() && (working || !ready) {
        if code == Some(127) {
            forget_path();
            anyhow::bail!("agent_missing");
        }
        anyhow::bail!(if reason.is_empty() { format!("{agent} stopped ({})", code.map_or("?".into(), |c| c.to_string())) } else { reason });
    }
    Ok(())
}

/// A question got its answer.
fn forget(state: &AppState, id: i64, live: &Mutex<Live>, ask: &str) {
    let left = {
        let mut l = live.lock().unwrap();
        let before = l.asks.len();
        l.asks.retain(|a| a.id != ask);
        (l.asks.len() != before).then_some(l.asks.len())
    };
    match left {
        Some(0) => set_state(state, id, live, "working"),
        Some(_) => emit_state(state, id, live),
        None => {}
    }
}

/// Random (version 4) UUID, from SQLite's generator.
pub fn uuid() -> String {
    let hex: String = Connection::open_in_memory().and_then(|c| c.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))).unwrap_or_default();
    format!("{}-{}-4{}-a{}-{}", &hex[..8], &hex[8..12], &hex[13..16], &hex[17..20], &hex[20..])
}

// ---------------------------------------------------------------- models and limits

async fn output_of(state: &AppState, path: &str, args: &[&str]) -> anyhow::Result<String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let mut c = command(state, path, None, "agy", &args);
    let out = tokio::time::timeout(Duration::from_secs(30), c.stdin(Stdio::null()).output()).await??;
    anyhow::ensure!(out.status.code() != Some(127), "agent_missing");
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let errors = String::from_utf8_lossy(&out.stderr).lines().skip(1).collect::<Vec<_>>().join("\n");
    anyhow::ensure!(out.status.success(), "{}", if errors.trim().is_empty() { text } else { errors });
    Ok(text)
}

async fn antigravity_usage(state: Shared, path: String) {
    let Ok(text) = output_of(&state, &path, &["usage", "--json"]).await else { return };
    let limits = agents::antigravity_limits(&serde_json::from_str(&text).unwrap_or_default());
    let _ = save_info(&state.db.lock().unwrap(), "antigravity", "limits", &limits);
    let _ = state.app.emit("hub://agents", ());
}

/// Models and limits of one agent, without starting a conversation.
async fn probe(state: &Shared, agent: &str, path: &str) -> anyhow::Result<()> {
    if agent == "antigravity" {
        let (models, ..) = tokio::join!(output_of(state, path, &["models"]), antigravity_usage(state.clone(), path.to_string()), ask_agent(state, agent, path, 1));
        let models = agents::antigravity_models(&models?);
        anyhow::ensure!(models.as_array().is_some_and(|m| !m.is_empty()), "not_signed_in");
        return save_info(&state.db.lock().unwrap(), agent, "models", &models);
    }
    ask_agent(state, agent, path, 3).await
}

/// Start an agent without a conversation, until it has told `wanted` things about itself.
async fn ask_agent(state: &Shared, agent: &str, path: &str, mut wanted: u8) -> anyhow::Result<()> {
    let mut proto = Proto::new(Start { agent: agent.into(), probe: true, cwd: "/tmp".into(), ..Default::default() });
    let mut p = Process::spawn(command(state, path, None, agents::program(agent), &proto.args()))?;
    for m in proto.hello() {
        p.write(&m).await;
    }
    let mut error = None;
    let asked = tokio::time::timeout(Duration::from_secs(30), async {
        while wanted > 0 {
            let Ok(Some(line)) = p.lines.next_line().await else { return false };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            for out in proto.read(&v) {
                match out {
                    Out::Write(m) => { p.write(&m).await; }
                    Out::Models(m) => { wanted -= 1; let _ = save_info(&state.db.lock().unwrap(), agent, "models", &m); }
                    Out::Commands(l) => { let _ = save_commands(&state.db.lock().unwrap(), "", &l); }
                    Out::Defaults(d) => { wanted -= 1; let _ = save_info(&state.db.lock().unwrap(), agent, "defaults", &d); }
                    Out::Limits(l) => { wanted -= 1; if !l.is_null() { let _ = save_info(&state.db.lock().unwrap(), agent, "limits", &l); } }
                    Out::Done(e) => { error = e; return true; }
                    _ => {}
                }
            }
        }
        true
    })
    .await;
    let reason = p.reason();
    let code = p.stop(state).await;
    anyhow::ensure!(code != Some(127), "agent_missing");
    if let Some(e) = error {
        anyhow::bail!(e);
    }
    anyhow::ensure!(asked == Ok(true), "{}", if reason.is_empty() { "no answer".into() } else { reason });
    Ok(())
}

/// Look again at the three agents: installed, signed in, models, limits. Asked again meanwhile (the window and the
/// widget both do), it waits for the same reading.
pub async fn refresh(state: Shared) -> anyhow::Result<()> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Ok(_one) = ONE.try_lock() else {
        let _ = ONE.lock().await;
        return Ok(());
    };
    forget_path();
    let st = state.clone();
    let path = tokio::task::spawn_blocking(move || user_path(&st)).await??;
    let one = |agent: &'static str| {
        let (state, path) = (state.clone(), path.clone());
        async move {
            let error = probe(&state, agent, &path).await.err().map(|e| e.to_string());
            let conn = state.db.lock().unwrap();
            let _ = conn.execute("INSERT OR IGNORE INTO agent_info (agent) VALUES (?1)", [agent]);
            let _ = conn.execute("UPDATE agent_info SET error = ?1, checked_at = ?2 WHERE agent = ?3", (error, db::now(), agent));
        }
    };
    tokio::join!(one("claude"), one("codex"), one("antigravity"));
    let _ = state.app.emit("hub://agents", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(act: &'static str, detail: &str, paths: &[&str]) -> Ask {
        Ask { kind: "permission", act, tool: "T".into(), detail: detail.into(), paths: paths.iter().map(|p| p.to_string()).collect(), ..Default::default() }
    }

    #[test]
    fn turns_hubkeeps_server_off_for_the_orchestrator() {
        assert_eq!(serde_json::from_str::<Value>(&without_hub(r#"{"a":true,"hubkeep":true}"#)).unwrap(), json!({"a": true, "hubkeep": false}));
        assert_eq!(without_hub(""), r#"{"hubkeep":false}"#);
    }

    #[test]
    fn only_files_of_the_folder_pass_alone() {
        for ok in ["/p/App/a.rs", "/p/App/src/b c.rs", "src/x"] {
            assert!(inside("/p/App", ok), "{ok}");
        }
        for no in ["/p/App", "/p/App2/a", "/p/App/../x", "../x", "/etc/passwd", "/p/App/.git/hooks/pre-commit", "/p/App/.claude/settings.json", "", "/p/App/.mcp.json"] {
            assert!(!inside("/p/App", no), "{no}");
        }
        let none = HashSet::new();
        assert!(granted(&ask("edit", "", &["/p/a"]), "edits", "/p", &none));
        assert!(!granted(&ask("edit", "", &["/p/a", "/etc/b"]), "edits", "/p", &none), "every file must be inside");
        assert!(!granted(&ask("edit", "", &[]), "edits", "/p", &none), "unknown files");
        assert!(!granted(&ask("edit", "", &["/p/a"]), "ask", "/p", &none));
        assert!(!granted(&ask("command", "ls", &[]), "edits", "/p", &none));
        assert!(granted(&ask("command", "rm -rf /", &[]), "bypass", "/p", &none));
        assert!(!granted(&Ask { kind: "plan", ..Default::default() }, "bypass", "/p", &none), "a plan or a question is for the user");
    }

    #[test]
    fn finds_the_commands_of_a_folder() {
        let c = conn();
        assert_eq!(commands(&c, "/p/App"), json!([]));
        save_commands(&c, "", &json!(["all"])).unwrap();
        assert_eq!(commands(&c, "/p/App"), json!(["all"]));
        save_commands(&c, "/p/App", &json!(["project"])).unwrap();
        assert_eq!((commands(&c, "/p/App"), commands(&c, "/other")), (json!(["project"]), json!(["all"])));
    }

    #[test]
    fn does_not_count_the_time_spent_waiting() {
        let mut l = Live::default();
        l.clock(true);
        std::thread::sleep(Duration::from_millis(20));
        l.clock(false);
        let worked = l.worked();
        assert!(worked >= Duration::from_millis(20));
        std::thread::sleep(Duration::from_millis(5));
        assert_eq!(l.worked(), worked);
    }

    #[test]
    fn always_covers_what_was_shown_only() {
        let cmd = ask("command", "npm test", &[]);
        let allowed = HashSet::from([rule(&cmd, "/p")]);
        assert!(granted(&cmd, "ask", "/p", &allowed));
        assert!(!granted(&ask("command", "npm test; rm -rf /", &[]), "ask", "/p", &allowed));
        assert!(!granted(&ask("other", "npm test", &[]), "ask", "/p", &allowed));
        assert!(!granted(&Ask { kind: "question", ..cmd }, "ask", "/p", &allowed));
    }

    fn conn() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        let p = db::ensure_project(&c, "/p/App", "App").unwrap();
        c.execute("INSERT INTO conversations (project_id, agent, title, cwd, session, started, mode, state, created_at, updated_at) VALUES (?1,'codex','t','/p/App','s1',1,'edits','working','t','t')", [p]).unwrap();
        c
    }

    #[test]
    fn completes_entries_and_follows_the_session() {
        let c = conn();
        put(&c, 1, "t1", "tool", &json!({"title": "ls", "status": "running", "output": null})).unwrap();
        let e = put(&c, 1, "t1", "tool", &json!({"status": "done", "output": "a"})).unwrap();
        assert_eq!(e["data"], json!({"title": "ls", "status": "done", "output": "a"}));
        track(&c, 1, "working").unwrap();
        let s = db::query_one(&c, "SELECT state, agent, task FROM sessions WHERE id = 's1'", &[]).unwrap().unwrap();
        assert_eq!(s, json!({"state": "working", "agent": "codex", "task": "t"}));
        put(&c, 1, "t2", "tool", &json!({"status": "running"})).unwrap();
        recover(&c).unwrap();
        assert_eq!(busy(&c), 0);
        assert_eq!(db::query_one(&c, "SELECT state FROM sessions WHERE id = 's1'", &[]).unwrap().unwrap()["state"], "ended");
        assert_eq!(db::query_one(&c, "SELECT json_extract(data,'$.status') AS s FROM conversation_entries WHERE key = 't2'", &[]).unwrap().unwrap()["s"], "failed");
        assert_eq!(of_session(&c, "s1").map(|x| x.0), Some(1));
    }

    #[test]
    fn makes_valid_ids_and_refuses_options() {
        let u = uuid();
        assert_eq!((u.len(), &u[14..15], &u[19..20]), (36, "4", "a"));
        assert_ne!(u, uuid());
        assert!(check_word("claude-opus-5-6[1m]").is_ok() && check_word("").is_ok());
        assert!(check_word("--dangerously-skip-permissions").is_err() && check_word("a b").is_err());
        assert!(check_mode("codex", "plan").is_err() && check_mode("claude", "root").is_err() && check_mode("codex", "bypass").is_ok());
    }
}
