//! Claude Code hook events -> sessions, events, notifications.
use crate::{assistant, db, paths, AppState, Shared};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n { s.to_string() } else { format!("{}…", s.chars().take(n).collect::<String>()) }
}

/// Messages Claude Code injects as a "prompt" (<task-notification>, <agent-message>, …) are not what the user asked.
fn is_injected(prompt: &str) -> bool {
    let p = prompt.trim_start();
    p.starts_with('<') && p[1..].starts_with(|c: char| c.is_ascii_lowercase())
}

#[test]
fn spots_injected_prompts() {
    assert!(is_injected("<task-notification> <task-id>x</task-id>"));
    assert!(is_injected("  <agent-message from=\"a\">"));
    assert!(!is_injected("fix the <Select> component"));
    assert!(!is_injected("< 3 items"));
    assert!(!is_injected(""));
}

/// Read the current branch from `.git` (directory or worktree `gitdir:` file), searching upward.
pub fn git_branch(win_cwd: &str, distro: &str) -> Option<String> {
    let mut dir: Option<PathBuf> = Some(PathBuf::from(win_cwd));
    while let Some(d) = dir {
        let git = d.join(".git");
        let head_path = if git.is_dir() {
            Some(git.join("HEAD"))
        } else if git.is_file() {
            let content = std::fs::read_to_string(&git).ok()?;
            let gitdir = content.strip_prefix("gitdir:")?.trim().to_string();
            let gitdir = if gitdir.starts_with('/') { paths::wsl_to_windows(&gitdir, distro) } else { d.join(gitdir).to_string_lossy().into() };
            Some(Path::new(&gitdir).join("HEAD"))
        } else {
            None
        };
        if let Some(h) = head_path {
            let head = std::fs::read_to_string(h).ok()?;
            let head = head.trim();
            return Some(head.strip_prefix("ref: refs/heads/").map(str::to_string).unwrap_or_else(|| head.chars().take(8).collect()));
        }
        dir = d.parent().map(Path::to_path_buf);
    }
    None
}

struct Ctx {
    sid: String,
    project: i64,
    project_name: String,
}

/// Create or refresh the session row. Used by SessionStart, and lazily by any event
/// for sessions that began before Hubkeep was running.
fn ensure_session(state: &AppState, ev: &Value, sid: &str, fresh: bool) -> anyhow::Result<Ctx> {
    let cwd = ev["cwd"].as_str().unwrap_or("/").to_string();
    let s = state.settings();
    let (path, name) = paths::resolve_project(&cwd, &s.roots, &s.group_folders);
    let distro = state.distro();
    let branch = git_branch(&paths::wsl_to_windows(&cwd, &distro), &distro);
    let conn = state.db.lock().unwrap();
    let exists: Option<(i64, String)> = conn
        .query_row("SELECT s.project_id, p.name FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?1", [sid], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    if let (Some((project, project_name)), false) = (&exists, fresh) {
        return Ok(Ctx { sid: sid.into(), project: *project, project_name: project_name.clone() });
    }
    let project = db::ensure_project(&conn, &path, &name)?;
    let project_name: String = conn.query_row("SELECT name FROM projects WHERE id = ?1", [project], |r| r.get(0))?;
    conn.execute(
        "INSERT INTO sessions (id, project_id, cwd, branch, state, transcript_path, started_at, last_event_at)
         VALUES (?1, ?2, ?3, ?4, 'idle', ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET cwd = ?3, branch = ?4, state = 'idle', transcript_path = coalesce(?5, transcript_path), last_event_at = ?6, ended_at = NULL",
        (sid, project, &cwd, &branch, ev["transcript_path"].as_str(), db::now()),
    )?;
    let source = ev["source"].as_str().unwrap_or("startup");
    db::log_event(&conn, Some(sid), Some(project), "session_start", &format!("{source} {}", branch.as_deref().unwrap_or("")))?;

    // Two live sessions in the same main checkout step on each other's files.
    if fresh && !paths::is_worktree(&cwd) {
        let cutoff = (chrono::Utc::now() - chrono::Duration::minutes(s.stale_minutes as i64)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let others: i64 = conn.query_row(
            "SELECT count(*) FROM sessions WHERE project_id = ?1 AND id != ?2 AND state != 'ended' AND cwd NOT LIKE '%.worktrees%' AND last_event_at > ?3",
            (project, sid, cutoff),
            |r| r.get(0),
        )?;
        if others > 0 {
            db::log_event(&conn, Some(sid), Some(project), "conflict", "several agents in the main checkout")?;
            if s.notify_conflict {
                state.notify(&format!("{project_name}: conflict risk"), "Several agents are working in the main checkout, not in worktrees.");
            }
        }
    }
    Ok(Ctx { sid: sid.into(), project, project_name })
}

/// Handle one hook event. Returns text that Claude Code adds to the agent's context (SessionStart only).
pub fn handle(state: &Shared, ev: &Value) -> anyhow::Result<String> {
    let event = ev["hook_event_name"].as_str().unwrap_or("");
    let sid = ev["session_id"].as_str().unwrap_or("");
    anyhow::ensure!(paths::safe_session_id(sid), "invalid session_id");
    let s = state.settings();
    let mut reply = String::new();
    match event {
        "SessionStart" => {
            let ctx = ensure_session(state, ev, sid, true)?;
            if s.session_context {
                reply = format!(
                    "Hubkeep is tracking this session (session_id={}, project \"{}\", id {}). \
                     If the hubkeep MCP tools are available: call report_task with this session_id when you start a task and when it changes; \
                     use get_project_context to see the backlog; record new bugs or ideas with add_item; mark items done with update_item.",
                    ctx.sid, ctx.project_name, ctx.project
                );
            }
        }
        "UserPromptSubmit" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            let prompt = ev["prompt"].as_str().unwrap_or("");
            let conn = state.db.lock().unwrap();
            if is_injected(prompt) {
                conn.execute("UPDATE sessions SET state = 'working', last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            } else {
                conn.execute("UPDATE sessions SET state = 'working', last_prompt = ?1, last_event_at = ?2 WHERE id = ?3", (truncate(prompt, 500), db::now(), &ctx.sid))?;
            }
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "prompt", &truncate(prompt, 300))?;
        }
        "Notification" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            let message = ev["message"].as_str().unwrap_or("Claude needs your attention");
            let conn = state.db.lock().unwrap();
            conn.execute("UPDATE sessions SET state = 'waiting', last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "waiting", message)?;
            drop(conn);
            if s.notify_waiting {
                state.notify(&format!("{} is waiting for you", ctx.project_name), message);
            }
        }
        "Stop" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            let conn = state.db.lock().unwrap();
            let (prev, task): (String, Option<String>) = conn.query_row("SELECT state, coalesce(task, last_prompt) FROM sessions WHERE id = ?1", [&ctx.sid], |r| Ok((r.get(0)?, r.get(1)?)))?;
            conn.execute("UPDATE sessions SET state = 'idle', last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "stop", "")?;
            drop(conn);
            if s.notify_done && prev == "working" {
                state.notify(&format!("{}: done", ctx.project_name), &truncate(task.as_deref().unwrap_or("The agent finished its turn."), 120));
            }
        }
        "SessionEnd" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            let conn = state.db.lock().unwrap();
            conn.execute("UPDATE sessions SET state = 'ended', ended_at = ?1, last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "session_end", ev["reason"].as_str().unwrap_or(""))?;
            drop(conn);
            if s.auto_summarize {
                let st = state.clone();
                let id = ctx.sid.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = assistant::summarize_session(&st, &id).await {
                        let conn = st.db.lock().unwrap();
                        let _ = db::log_event(&conn, Some(&id), None, "summary_skipped", &e.to_string());
                    }
                    st.emit_changed();
                });
            }
        }
        _ => {}
    }
    state.emit_changed();
    Ok(reply)
}
