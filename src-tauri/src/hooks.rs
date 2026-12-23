//! Claude Code hook events -> sessions, events, notifications.
use crate::{assistant, convo, db, paths, settings::Settings, terminal, toast::Toast, AppState, Shared};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub fn truncate(s: &str, n: usize) -> String {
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

/// Tools that ask the user something, rather than for a permission.
const QUESTIONS: &[&str] = &["AskUserQuestion", "ExitPlanMode"];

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

/// What the agent asks with AskUserQuestion or ExitPlanMode.
fn question(tool: &str, input: &Value, en: bool) -> String {
    if tool == "ExitPlanMode" {
        let title = input["plan"].as_str().and_then(|p| p.lines().map(|l| l.trim_start_matches('#').trim()).find(|l| !l.is_empty())).unwrap_or("");
        return format!("{} {title}", if en { "Plan to approve:" } else { "Plan à valider :" }).trim_end().to_string();
    }
    let ask = |q: &Value| {
        let options: Vec<&str> = q["options"].as_array().into_iter().flatten().filter_map(|o| o["label"].as_str()).collect();
        let text = q["question"].as_str().unwrap_or("").to_string();
        if options.is_empty() { text } else { format!("{text}\n{}", options.join(" · ")) }
    };
    input["questions"].as_array().into_iter().flatten().map(ask).collect::<Vec<_>>().join("\n")
}

/// What a tool wants to do, in one line: "Bash : npm install".
fn describe(tool: &str, input: &Value) -> String {
    let detail = ["command", "file_path", "url", "query", "pattern", "description"].iter().find_map(|k| input[*k].as_str());
    detail.map_or(tool.to_string(), |d| format!("{tool} : {d}"))
}

/// Work still going on once the turn is over: background shells, subagents, scheduled wake-ups.
fn still_running(ev: &Value) -> Vec<String> {
    let text = |v: &Value, keys: [&str; 3]| keys.iter().find_map(|k| v[*k].as_str().filter(|s| !s.is_empty())).unwrap_or("?").to_string();
    let over = |t: &Value| matches!(t["status"].as_str().unwrap_or(""), "completed" | "failed" | "killed" | "stopped" | "cancelled");
    let tasks = ev["background_tasks"].as_array().into_iter().flatten().filter(|t| !over(t)).map(|t| text(t, ["description", "command", "type"]));
    let wakes = ev["session_crons"].as_array().into_iter().flatten().map(|c| text(c, ["prompt", "schedule", "id"]));
    tasks.chain(wakes).map(|t| truncate(&t, 120)).collect()
}

/// An agent's message as plain text: a notification shows Markdown marks as they are.
pub fn plain(message: &str) -> String {
    message
        .lines()
        .map(|l| l.trim().trim_start_matches('#').trim_start().replace("**", "").replace('`', ""))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The question an agent ends its message with, if any.
pub fn closing_question(message: &str) -> Option<&str> {
    message.lines().rev().find(|l| !l.trim().is_empty()).map(str::trim).filter(|l| l.ends_with('?'))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Why {
    Question,
    Permission,
    Error,
    Done,
}

impl Why {
    pub fn wanted(self, s: &Settings) -> bool {
        if self == Why::Done { s.notify_done } else { s.notify_waiting }
    }

    pub fn label(self, en: bool) -> &'static str {
        match (self, en) {
            (Why::Question, _) => "Question",
            (Why::Permission, true) => "Permission needed",
            (Why::Permission, false) => "Permission demandée",
            (Why::Error, true) => "Stopped on an error",
            (Why::Error, false) => "Arrêté sur une erreur",
            (Why::Done, true) => "Done",
            (Why::Done, false) => "Terminé",
        }
    }
}

/// Windows notification about an agent, unless the user already looks at its terminal.
fn tell(state: &Shared, ctx: &Ctx, why: Why, text: &str) {
    let s = state.settings();
    // a conversation of the app tells the user itself
    if !why.wanted(&s) || convo::of_session(&state.db.lock().unwrap(), &ctx.sid).is_some() {
        return;
    }
    let what = why.label(s.language == "en");
    let (st, sid, project, title, body) = (state.clone(), ctx.sid.clone(), ctx.project, format!("{} · {what}", ctx.project_name), truncate(text, 240));
    // looking for the terminal takes a moment: the agent must not wait for it
    std::thread::spawn(move || {
        if terminal::is_in_front(&st, &sid) {
            return;
        }
        let branch: Option<String> = st.db.lock().unwrap().query_row("SELECT branch FROM sessions WHERE id = ?1", [&sid], |r| r.get(0)).unwrap_or(None);
        st.toast(&Toast { title: &title, body: &body, session: Some(&sid), project: Some(project), footer: branch.as_deref() });
    });
}

/// The agent cannot go on without the user.
fn waiting(state: &Shared, ctx: &Ctx, why: Why, text: &str) -> anyhow::Result<()> {
    {
        let conn = state.db.lock().unwrap();
        conn.execute("UPDATE sessions SET state = 'waiting', message = ?1, last_event_at = ?2 WHERE id = ?3", (truncate(text, 1000), db::now(), &ctx.sid))?;
        db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "waiting", &truncate(text, 300))?;
    }
    tell(state, ctx, why, text);
    Ok(())
}

/// The developer deleted this project: its agents are not followed any more.
#[derive(Debug)]
struct Removed;

impl std::fmt::Display for Removed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("removed project")
    }
}

impl std::error::Error for Removed {}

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
    // under the same lock as the creation: an agent being stopped may speak while its project is deleted
    if db::is_removed(&conn, &path) {
        return Err(Removed.into());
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
                let (title, body) = if s.language == "en" {
                    ("Conflict risk", "Several agents are working in the main checkout, not in worktrees.")
                } else {
                    ("Risque de conflit", "Plusieurs agents travaillent dans le checkout principal, pas dans des worktrees.")
                };
                state.toast(&Toast { title: &format!("{project_name} · {title}"), body, session: None, project: Some(project), footer: None });
            }
        }
    }
    Ok(Ctx { sid: sid.into(), project, project_name })
}

/// Handle one hook event. Returns text that Claude Code adds to the agent's context (SessionStart only).
pub fn handle(state: &Shared, ev: &Value) -> anyhow::Result<String> {
    match record(state, ev) {
        Err(e) if e.is::<Removed>() => Ok(String::new()),
        done => done,
    }
}

fn record(state: &Shared, ev: &Value) -> anyhow::Result<String> {
    let event = ev["hook_event_name"].as_str().unwrap_or("");
    let sid = ev["session_id"].as_str().unwrap_or("");
    anyhow::ensure!(paths::safe_session_id(sid), "invalid session_id");
    let conversation = convo::of_session(&state.db.lock().unwrap(), sid);
    if let Some((_, None)) = conversation {
        return Ok(String::new()); // talking outside any project: not a project's session
    }
    let s = state.settings();
    let mut reply = String::new();
    match event {
        "SessionStart" => {
            let ctx = ensure_session(state, ev, sid, true)?;
            if s.session_context {
                reply = format!(
                    "Hubkeep is tracking this session (session_id={}, project \"{}\", id {}). \
                     If the hubkeep MCP tools are available: call report_task with this session_id when you start a task and when it changes, with minutes_min and minutes_max, your estimate of your own working time; \
                     use get_project_context to see the backlog; record new bugs or ideas with add_item; mark items done with update_item.",
                    ctx.sid, ctx.project_name, ctx.project
                );
            }
        }
        "UserPromptSubmit" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            let prompt = ev["prompt"].as_str().unwrap_or("");
            let conn = state.db.lock().unwrap();
            conn.execute("UPDATE sessions SET message = NULL, background = NULL WHERE id = ?1", [&ctx.sid])?;
            // the task ended with the last turn; a prompt sent while the agent waits or works belongs to the same task
            conn.execute("UPDATE sessions SET est_min = NULL, est_max = NULL WHERE id = ?1 AND state = 'idle' AND NOT ?2", (&ctx.sid, is_injected(prompt)))?;
            if is_injected(prompt) {
                conn.execute("UPDATE sessions SET state = 'working', last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            } else {
                conn.execute("UPDATE sessions SET state = 'working', last_prompt = ?1, last_event_at = ?2 WHERE id = ?3", (truncate(prompt, 500), db::now(), &ctx.sid))?;
            }
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "prompt", &truncate(prompt, 300))?;
        }
        "PreToolUse" => {
            let tool = ev["tool_name"].as_str().unwrap_or("");
            if QUESTIONS.contains(&tool) {
                let ctx = ensure_session(state, ev, sid, false)?;
                state.asked.lock().unwrap().insert(ctx.sid.clone());
                waiting(state, &ctx, Why::Question, &question(tool, &ev["tool_input"], s.language == "en"))?;
            }
        }
        // Sent right away, even when the user is there to answer: only remember what is asked. The Notification
        // that follows a few seconds later, still without an answer, is what tells the user.
        "PermissionRequest" => {
            let tool = ev["tool_name"].as_str().unwrap_or("?");
            if !QUESTIONS.contains(&tool) {
                let ctx = ensure_session(state, ev, sid, false)?;
                state.asked.lock().unwrap().remove(&ctx.sid);
                let text = truncate(&describe(tool, &ev["tool_input"]), 1000);
                state.db.lock().unwrap().execute("UPDATE sessions SET message = ?1, last_event_at = ?2 WHERE id = ?3", (text, db::now(), &ctx.sid))?;
            }
        }
        "Elicitation" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            state.asked.lock().unwrap().insert(ctx.sid.clone());
            let text = format!("{} : {}", ev["mcp_server_name"].as_str().unwrap_or("MCP"), ev["message"].as_str().unwrap_or(""));
            waiting(state, &ctx, Why::Question, &text)?;
        }
        "Notification" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            // the others ("still there?" a minute after the end, sign-in, usage limits…) ask for nothing
            let needs_user = matches!(ev["notification_type"].as_str(), Some("permission_prompt" | "elicitation_dialog" | "elicitation_url_dialog" | "agent_needs_input"));
            // a question was already announced when it was asked
            if needs_user && !state.asked.lock().unwrap().remove(&ctx.sid) {
                let asked: Option<String> = state.db.lock().unwrap().query_row("SELECT message FROM sessions WHERE id = ?1", [&ctx.sid], |r| r.get(0))?;
                let text = asked.unwrap_or_else(|| ev["message"].as_str().unwrap_or("Claude needs your attention").to_string());
                waiting(state, &ctx, Why::Permission, &text)?;
            }
        }
        "Stop" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            state.asked.lock().unwrap().remove(&ctx.sid);
            let running = still_running(ev);
            let message = ev["last_assistant_message"].as_str().unwrap_or("");
            {
                let conn = state.db.lock().unwrap();
                conn.execute(
                    "UPDATE sessions SET state = ?1, message = ?2, background = ?3, last_event_at = ?4 WHERE id = ?5",
                    (
                        if running.is_empty() { "idle" } else { "background" },
                        Some(truncate(message, 1000)).filter(|m| !m.is_empty()),
                        Some(serde_json::to_string(&running)?).filter(|_| !running.is_empty()),
                        db::now(),
                        &ctx.sid,
                    ),
                )?;
                db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "stop", "")?;
            }
            // Claude Code starts a new turn by itself when the background work ends: that turn's Stop will tell
            if running.is_empty() {
                let text = plain(message);
                match closing_question(&text) {
                    Some(q) => tell(state, &ctx, Why::Question, q),
                    None if text.is_empty() => tell(state, &ctx, Why::Done, if s.language == "en" { "The agent finished its turn." } else { "L'agent a terminé son tour." }),
                    None => tell(state, &ctx, Why::Done, &text),
                }
            }
        }
        "StopFailure" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            state.asked.lock().unwrap().remove(&ctx.sid);
            let text = ["last_assistant_message", "error_details", "error"].iter().find_map(|k| ev[*k].as_str().filter(|t| !t.is_empty())).unwrap_or("?");
            {
                let conn = state.db.lock().unwrap();
                conn.execute("UPDATE sessions SET state = 'idle', message = ?1, background = NULL, last_event_at = ?2 WHERE id = ?3", (truncate(text, 1000), db::now(), &ctx.sid))?;
                db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "agent_error", &truncate(text, 300))?;
            }
            tell(state, &ctx, Why::Error, &plain(text));
        }
        "SessionEnd" => {
            let ctx = ensure_session(state, ev, sid, false)?;
            state.asked.lock().unwrap().remove(&ctx.sid);
            let conn = state.db.lock().unwrap();
            conn.execute("UPDATE sessions SET state = 'ended', ended_at = ?1, last_event_at = ?1 WHERE id = ?2", (db::now(), &ctx.sid))?;
            db::log_event(&conn, Some(&ctx.sid), Some(ctx.project), "session_end", ev["reason"].as_str().unwrap_or(""))?;
            drop(conn);
            // a conversation of the app closes and opens again many times
            if s.auto_summarize && conversation.is_none() && assistant::may_work_alone(state) {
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
    // the real size depends on the account, not only on the model
    if let Some(n) = ev["context_window"]["context_window_size"].as_i64() {
        state.db.lock().unwrap().execute("UPDATE sessions SET context_window = ?1 WHERE id = ?2", (n, sid))?;
    }
    state.emit_changed();
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_running_shell_or_wake_up_is_not_done() {
        // payload recorded from Claude Code 2.1.355
        let ev = json!({"background_tasks": [{"id": "bg1", "type": "shell", "status": "running", "description": "Sleep for 14 seconds", "command": "sleep 14"}], "session_crons": []});
        assert_eq!(still_running(&ev), ["Sleep for 14 seconds"]);
        assert!(still_running(&json!({"background_tasks": [{"type": "shell", "status": "completed"}], "session_crons": []})).is_empty());
        assert!(still_running(&json!({})).is_empty());
        assert_eq!(still_running(&json!({"session_crons": [{"id": "c", "schedule": "* * * * *", "prompt": "check the build"}]})), ["check the build"]);
    }

    #[test]
    fn shows_what_the_agent_asks() {
        let q = json!({"questions": [{"question": "Red or blue?", "options": [{"label": "Red"}, {"label": "Blue"}]}]});
        assert_eq!(question("AskUserQuestion", &q, true), "Red or blue?\nRed · Blue");
        assert_eq!(question("ExitPlanMode", &json!({"plan": "\n# Add login\n\ntext"}), true), "Plan to approve: Add login");
        assert_eq!(describe("Bash", &json!({"command": "touch x", "description": "Create x"})), "Bash : touch x");
        assert_eq!(describe("Foo", &json!({"n": 1})), "Foo");
        assert_eq!(plain("## Fini\n\n**Tout** est `vert`.\n"), "Fini\nTout est vert.");
        assert_eq!(closing_question("C'est fait.\nJe pousse ?\n"), Some("Je pousse ?"));
        assert_eq!(closing_question("Pourquoi ? Parce que."), None);
    }
}
