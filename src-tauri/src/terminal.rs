//! Live Claude Code sessions, read from the files Claude Code keeps in `~/.claude/sessions/<pid>.json`:
//! which process runs a session, what it is doing, and the title of its terminal tab.
//! That folder is not documented: every use falls back to what the hooks said when it cannot be read.
use crate::{db, paths, winctl, AppState, Shared};
use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Live {
    pub pid: u32,
    pub session_id: String,
    proc_start: String,
    pub name: String, // conversation title, also shown on the terminal tab
    status: String,   // busy | waiting | shell (turn over, background shells running) | idle
    status_updated_at: i64,
}

/// Start time of a process from `/proc/<pid>/stat` (field 22). The command name may contain spaces and parentheses.
fn start_time(stat: &str) -> Option<&str> {
    stat.rsplit_once(')')?.1.split_whitespace().nth(19)
}

/// Sessions whose process is running, or None when that cannot be known. Takes about 100 ms (WSL file share).
pub fn live(state: &AppState) -> Option<Vec<Live>> {
    let home = state.wsl().home;
    if home.is_empty() {
        return None;
    }
    std::fs::metadata(state.win_path("/proc/1/stat")).ok()?;
    let files = std::fs::read_dir(state.win_path(&format!("{home}/.claude/sessions"))).ok()?;
    let sessions = files
        .flatten()
        .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
        .filter_map(|f| serde_json::from_str::<Live>(&std::fs::read_to_string(f.path()).ok()?).ok())
        // the file outlives a crashed session, and its pid may belong to another process by now
        .filter(|l| {
            let stat = std::fs::read_to_string(state.win_path(&format!("/proc/{}/stat", l.pid))).unwrap_or_default();
            start_time(&stat).is_some_and(|t| t == l.proc_start)
        })
        .collect();
    Some(sessions)
}

/// Titles that identify a session's tab without doubt, most reliable first (see `winctl::matches`).
fn patterns(state: &AppState, sid: &str, name: &str) -> Vec<String> {
    let mut p = vec![];
    if !name.is_empty() {
        p.push(format!("=:{name}"));
    }
    p.push(format!("s:{}", short_sid(sid)));
    let conn = state.db.lock().unwrap();
    let claimed = db::query(&conn, "SELECT i.id, p.name FROM items i JOIN projects p ON p.id = i.project_id WHERE i.claimed_by = ?1", &[&sid]).unwrap_or_default();
    p.extend(claimed.iter().map(|i| format!("s:{} #{}", i["name"].as_str().unwrap_or(""), i["id"])));
    p
}

/// Short session id shown in the tab titles Hubkeep sets.
pub fn short_sid(sid: &str) -> &str {
    &sid[..sid.len().min(8)]
}

/// Bring the tab of a running session to the front. False when no tab could be identified.
pub fn focus(state: &AppState, live: &Live) -> anyhow::Result<bool> {
    if winctl::focus_tab(&patterns(state, &live.session_id, &live.name))? {
        return Ok(true);
    }
    // No tab, or several, with that title: put a unique one on the session's own terminal while we look for it.
    let marker = format!("hubkeep:{}", short_sid(&live.session_id));
    let before = winctl::tab_names()?;
    let script = r#"t=$(readlink "/proc/$1/fd/0"); case "$t" in /dev/pts/*) ;; *) exit 1;; esac
i=0; while [ $i -lt 100 ]; do printf '\033]0;%s\007' "$2" > "$t" || exit 1; sleep 0.02; i=$((i+1)); done"#;
    let mut writer = crate::launcher::wsl_command(state).args(["-e", "sh", "-c", script, "sh", &live.pid.to_string(), &marker]).spawn()?;
    let mut found = false;
    let start = std::time::Instant::now();
    while !found && start.elapsed().as_secs() < 4 {
        std::thread::sleep(std::time::Duration::from_millis(60));
        found = winctl::focus_tab(&[format!("s:{marker}")])?;
        if writer.try_wait()?.is_some() {
            break;
        }
    }
    // Claude Code only rewrites the title when it changes: give the tab its old one back
    let index = winctl::tab_names()?.iter().position(|n| n.contains(&marker));
    let _ = writer.kill();
    let _ = writer.wait();
    if let Some(old) = index.and_then(|i| before.get(i)) {
        let _ = crate::launcher::wsl_command(state)
            .args(["-e", "sh", "-c", r#"sleep 0.1; t=$(readlink "/proc/$1/fd/0"); case "$t" in /dev/pts/*) printf '\033]0;%s\007' "$2" > "$t";; esac"#, "sh", &live.pid.to_string(), old])
            .status();
    }
    Ok(found)
}

/// Is the user already looking at this session's tab?
pub fn is_in_front(state: &AppState, sid: &str) -> bool {
    let Some(title) = winctl::foreground_terminal_title() else { return false };
    let name = live(state).unwrap_or_default().into_iter().find(|l| l.session_id == sid).map(|l| l.name).unwrap_or_default();
    patterns(state, sid, &name).iter().any(|p| winctl::matches(&title, p))
}

/// Session state for a Claude Code status.
fn state_for(status: &str) -> Option<&'static str> {
    Some(match status {
        "busy" => "working",
        "waiting" => "waiting",
        "shell" => "background",
        "idle" => "idle",
        _ => return None,
    })
}

/// Bring the sessions table in line with what is really running. The hooks are faster, but none fires when
/// the user answers a permission, interrupts a turn or closes the terminal. Returns true when something changed.
fn sync(state: &AppState) -> anyhow::Result<bool> {
    let Some(live) = live(state) else { return Ok(false) };
    let conn = state.db.lock().unwrap();
    apply(&conn, &live, chrono::Utc::now())
}

fn apply(conn: &rusqlite::Connection, live: &[Live], now: chrono::DateTime<chrono::Utc>) -> anyhow::Result<bool> {
    // a status younger than this may be about to be overtaken by a hook, and the other way round
    const SETTLED_MS: i64 = 3000;
    let mut changed = false;
    for row in db::query(conn, "SELECT id, state, pid, last_event_at FROM sessions WHERE state != 'ended'", &[])? {
        let id = row["id"].as_str().unwrap_or("");
        let Some(l) = live.iter().find(|l| l.session_id == id) else {
            // only sessions seen running once: the others may come from a Claude Code without these files
            if !row["pid"].is_null() {
                conn.execute("UPDATE sessions SET state = 'ended', ended_at = last_event_at WHERE id = ?1", [id])?;
                changed = true;
            }
            continue;
        };
        if row["pid"].as_u64() != Some(l.pid as u64) {
            conn.execute("UPDATE sessions SET pid = ?1 WHERE id = ?2", (l.pid, id))?;
        }
        let last_event = row["last_event_at"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map_or(0, |t| t.timestamp_millis());
        let now = now.timestamp_millis();
        if let Some(s) = state_for(&l.status).filter(|s| Some(*s) != row["state"].as_str() && now - l.status_updated_at > SETTLED_MS && now - last_event > SETTLED_MS) {
            // what was asked is answered or dropped
            conn.execute("UPDATE sessions SET message = CASE WHEN state = 'waiting' THEN NULL ELSE message END, state = ?1 WHERE id = ?2", (s, id))?;
            changed = true;
        }
    }
    Ok(changed)
}

pub async fn watch(state: Shared) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        // nothing open: leave WSL alone, reading its files would start it or keep it awake
        let open: i64 = state.db.lock().unwrap().query_row("SELECT count(*) FROM sessions WHERE state != 'ended'", [], |r| r.get(0)).unwrap_or(0);
        if open == 0 {
            continue;
        }
        let st = state.clone();
        match tokio::task::spawn_blocking(move || sync(&st)).await {
            Ok(Ok(true)) => state.emit_changed(),
            Ok(Err(err)) => eprintln!("sessions: {err}"),
            _ => {}
        }
    }
}

/// A click on a notification: the agent's tab, or Hubkeep itself when there is no tab to show.
pub fn clicked(state: &AppState, sid: &str) {
    if crate::convo::clicked(state, sid) || crate::pty::show(state, sid) {
        return;
    }
    let shown = paths::safe_session_id(sid)
        && live(state).unwrap_or_default().iter().find(|l| l.session_id == sid).is_some_and(|l| {
            focus(state, l).unwrap_or_else(|err| {
                eprintln!("focus tab: {err}");
                false
            })
        });
    if !shown {
        crate::show_main(&state.app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_start_time() {
        let stat = "49852 (my (odd) name) S 48737 49852 48737 34818 49852 4194304 443962 459218 25 856 19161 9079 3130 2823 20 0 34 0 96463 75076571136 79205";
        assert_eq!(start_time(stat), Some("96463"));
        assert_eq!(start_time(""), None);
    }

    #[test]
    fn follows_what_is_really_running() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        let p = db::ensure_project(&c, "/p/App", "App").unwrap();
        for (id, st, pid, at) in [
            ("answered", "waiting", Some(1), "2026-01-01T10:00:00Z"),
            ("closed", "idle", Some(2), "2026-01-01T10:00:00Z"),
            ("never-seen", "working", None, "2026-01-01T10:00:00Z"),
            ("just-asked", "waiting", Some(4), "2026-01-01T10:00:59Z"),
            ("shell", "working", None, "2026-01-01T10:00:00Z"),
        ] {
            c.execute("INSERT INTO sessions (id, project_id, cwd, state, pid, started_at, last_event_at) VALUES (?1,?2,'/p',?3,?4,?5,?5)", (id, p, st, pid, at)).unwrap();
        }
        c.execute("UPDATE sessions SET message = 'Bash : rm x'", []).unwrap();
        let now = chrono::DateTime::parse_from_rfc3339("2026-01-01T10:01:00Z").unwrap().to_utc();
        let l = |id: &str, pid, status: &str| Live { pid, session_id: id.into(), status: status.into(), status_updated_at: now.timestamp_millis() - 10_000, ..Default::default() };
        let live = [l("answered", 1, "busy"), l("just-asked", 4, "busy"), l("shell", 5, "shell")];
        assert!(apply(&c, &live, now).unwrap());
        let state = |id: &str| c.query_row("SELECT state FROM sessions WHERE id = ?1", [id], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!(state("answered"), "working");
        assert_eq!(c.query_row("SELECT message FROM sessions WHERE id = 'answered'", [], |r| r.get::<_, Option<String>>(0)).unwrap(), None);
        assert_eq!(state("closed"), "ended");
        assert_eq!(state("never-seen"), "working");
        assert_eq!(state("just-asked"), "waiting"); // the hook is more recent than the file
        assert_eq!(state("shell"), "background");
        assert!(!apply(&c, &live, now).unwrap());
    }
}
