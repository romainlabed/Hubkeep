//! Terminal modules: a real terminal (ConPTY) per module, running an agent or a shell in WSL.
//! It goes on when its module is not on screen, and ends with Hubkeep.
use crate::{convo, db, paths, AppState, Shared};
use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

const KEPT: usize = 512 * 1024; // what is written again when the module comes back on screen

const ASK_CURSOR: &[u8] = b"\x1b[6n";

#[derive(Default)]
struct Screen {
    kept: VecDeque<u8>,
    end: u64, // bytes written since the start
}

struct Pty {
    run: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    screen: Arc<Mutex<Screen>>,
    session: Option<String>,
}

#[derive(Default)]
pub struct Ptys {
    open: Mutex<HashMap<i64, Pty>>,
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Command run by the user's shell. Claude Code's session is ours to name: it is resumed after a restart.
fn script(program: &str, session: &str, settings: Option<&str>) -> String {
    match program {
        "shell" => String::new(),
        "codex" => "codex".into(),
        "antigravity" => "agy".into(),
        // a session without any message was not saved: it cannot be resumed, but its id is free
        _ => {
            let with = settings.map(|f| format!(" --settings '{f}'")).unwrap_or_default();
            format!("if find ~/.claude/projects -maxdepth 2 -name {session}.jsonl 2>/dev/null | grep -q .; then claude{with} --resume {session}; else claude{with} --session-id {session}; fi")
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(20, 500), rows: rows.clamp(5, 300), ..Default::default() }
}

pub fn open(state: &Shared, module: i64, cols: u16, rows: u16) -> anyhow::Result<Value> {
    let mut open = state.ptys.open.lock().unwrap();
    if let Some(p) = open.get(&module) {
        let _ = p.master.resize(size(cols, rows));
        let s = p.screen.lock().unwrap();
        let (a, b) = s.kept.as_slices();
        return Ok(json!({"data": b64(&[a, b].concat()), "end": s.end}));
    }
    let (cwd, program, session, project) = {
        let conn = state.db.lock().unwrap();
        let (cwd, config, project): (String, String, i64) = conn.query_row("SELECT p.path, m.config, p.id FROM modules m JOIN workspaces w ON w.id = m.workspace_id JOIN projects p ON p.id = w.project_id WHERE m.id = ?1 AND m.kind = 'terminal'",
            [module], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(|_| anyhow::anyhow!("unknown terminal #{module}"))?;
        let config: Value = serde_json::from_str(&config)?;
        let program = config["program"].as_str().unwrap_or("claude").to_string();
        let session = (program == "claude").then(|| config["session"].as_str().filter(|s| paths::safe_session_id(s)).map_or_else(convo::uuid, String::from));
        if let Some(s) = &session {
            crate::workspace::update_module(&conn, module, &json!({"config": {"session": s}}))?;
        }
        (cwd, program, session, project)
    };
    let shell = state.settings().shell;
    let settings = if session.is_some() { crate::servers::settings_file(state, Some(project))? } else { None };
    let script = script(&program, session.as_deref().unwrap_or(""), settings.as_deref());
    let mut c = CommandBuilder::new("wsl.exe");
    c.args(["-d", &state.distro(), "--cd", &cwd, "-e", &shell]);
    if script.is_empty() { c.arg("-li") } else { c.args(["-lic", &script]) };

    let pair = native_pty_system().openpty(size(cols, rows))?;
    let mut child = pair.slave.spawn_command(c)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader()?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer()?));
    let screen = Arc::new(Mutex::new(Screen::default()));
    static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let run = RUNS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let killer = child.clone_killer();
    let answers = writer.clone();
    open.insert(module, Pty { run, master: pair.master, writer, killer, screen: screen.clone(), session });
    drop(open);

    let app = state.app.clone();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 32 * 1024];
        let mut first = true;
        while let Ok(n @ 1..) = reader.read(&mut buf) {
            let mut n = n;
            // ConPTY asks where the cursor is and waits, even when no page is there to tell
            if std::mem::take(&mut first) {
                if let Some(i) = buf[..n].windows(ASK_CURSOR.len()).position(|w| w == ASK_CURSOR) {
                    buf.copy_within(i + ASK_CURSOR.len()..n, i);
                    n -= ASK_CURSOR.len();
                    let _ = answers.lock().unwrap().write_all(b"\x1b[1;1R");
                }
            }
            let end = {
                let mut s = screen.lock().unwrap();
                s.kept.extend(&buf[..n]);
                let extra = s.kept.len().saturating_sub(KEPT);
                s.kept.drain(..extra);
                s.end += n as u64;
                s.end
            };
            let _ = app.emit("hub://terminal", json!({"id": module, "data": b64(&buf[..n]), "end": end}));
        }
    });
    // ConPTY keeps its output open after the program has left: the program itself tells when it is over
    let st = state.clone();
    std::thread::spawn(move || {
        let _ = child.wait();
        std::thread::sleep(std::time::Duration::from_millis(200)); // its last words
        let mut open = st.ptys.open.lock().unwrap();
        if open.get(&module).is_some_and(|p| p.run == run) {
            let gone = open.remove(&module);
            drop(open);
            drop(gone);
            let _ = st.app.emit("hub://terminal", json!({"id": module, "over": true}));
        }
    });
    Ok(json!({"data": "", "end": 0}))
}

pub fn write(state: &AppState, module: i64, data: &str) -> anyhow::Result<()> {
    // not under the lock of all terminals: a program that reads nothing blocks its writer
    let writer = state.ptys.open.lock().unwrap().get(&module).map(|p| p.writer.clone());
    let Some(writer) = writer else { return Ok(()) };
    let mut w = writer.lock().unwrap();
    w.write_all(data.as_bytes())?;
    Ok(w.flush()?)
}

pub fn resize(state: &AppState, module: i64, cols: u16, rows: u16) {
    if let Some(p) = state.ptys.open.lock().unwrap().get(&module) {
        let _ = p.master.resize(size(cols, rows));
    }
}

pub fn close(state: &AppState, module: i64) {
    let gone = state.ptys.open.lock().unwrap().remove(&module);
    if let Some(mut p) = gone {
        let _ = p.killer.kill();
    }
}

/// Close the terminals whose module was removed, with its workspace or its project.
pub fn prune(state: &AppState) {
    let open: Vec<i64> = state.ptys.open.lock().unwrap().keys().copied().collect();
    let gone: Vec<i64> = {
        let conn = state.db.lock().unwrap();
        open.into_iter().filter(|id| conn.query_row("SELECT 1 FROM modules WHERE id = ?1", [id], |_| Ok(())).is_err()).collect()
    };
    for id in gone {
        close(state, id);
    }
}

pub fn shutdown(state: &AppState) {
    let all: Vec<i64> = state.ptys.open.lock().unwrap().keys().copied().collect();
    for id in all {
        close(state, id);
    }
}

fn sessions(state: &AppState) -> Vec<(i64, String)> {
    state.ptys.open.lock().unwrap().iter().filter_map(|(id, p)| Some((*id, p.session.clone()?))).collect()
}

/// Agents at work in a terminal of the app, as far as their hooks tell.
pub fn busy(state: &AppState) -> i64 {
    let all = sessions(state);
    let conn = state.db.lock().unwrap();
    all.iter().filter(|(_, sid)| conn.query_row("SELECT state IN ('working','waiting') FROM sessions WHERE id = ?1", [sid], |r| r.get(0)).unwrap_or(false)).count() as i64
}

/// Bring the module that runs this session on screen. False when none does.
pub fn show(state: &AppState, sid: &str) -> bool {
    let Some((module, _)) = sessions(state).into_iter().find(|(_, s)| s == sid) else { return false };
    let place = db::query_one(&state.db.lock().unwrap(), "SELECT m.id AS module, w.id AS workspace, w.project_id AS project FROM modules m JOIN workspaces w ON w.id = m.workspace_id WHERE m.id = ?1", &[&module]);
    let Ok(Some(place)) = place else { return false };
    crate::show_main(&state.app);
    let _ = state.app.emit("hub://open-module", place);
    true
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_claude_session_is_resumed_or_started() {
        let s = super::script("claude", "abc-1", None);
        assert!(s.contains("claude --resume abc-1") && s.contains("claude --session-id abc-1"));
        assert_eq!(super::script("shell", "", None), "");
    }
}
