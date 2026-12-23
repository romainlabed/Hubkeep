//! Tauri commands called by the UI. Errors are returned as strings for display.
use crate::{agents, assistant, convo, db, health, integration, launcher, pty, runs, servers, settings::Settings, skills, toast, tools, usage, widget, workspace, Shared};
use base64::Engine;
use serde_json::{json, Value};
use tauri::{Emitter, State};

type R<T> = Result<T, String>;

fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

fn with_win_paths(state: &Shared, mut rows: Vec<Value>) -> Vec<Value> {
    for r in rows.iter_mut() {
        if let Some(p) = r["path"].as_str() {
            r["win_path"] = json!(state.win_path(p));
        }
        if let Some(h) = r["health"].as_str() {
            r["health"] = serde_json::from_str(h).unwrap_or(Value::Null);
        }
    }
    rows
}

#[tauri::command]
pub fn get_settings(state: State<Shared>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn default_settings() -> Settings {
    Settings::default()
}

#[tauri::command]
pub fn item_comments(state: State<Shared>, id: i64) -> R<Vec<Value>> {
    db::query(&state.db.lock().unwrap(), "SELECT id, author, body, at FROM comments WHERE item_id = ?1 ORDER BY id", &[&id]).map_err(e)
}

/// Every tool the MCP server can expose, for the per-tool switches in Settings.
#[tauri::command]
pub fn mcp_tools() -> Vec<serde_json::Value> {
    tools::definitions().into_iter().map(|(name, description, _)| serde_json::json!({"name": name, "description": description})).collect()
}

/// Save and apply. Returns warnings (e.g. a shortcut already taken, a restart needed).
#[tauri::command]
pub fn save_settings(state: State<Shared>, settings: Settings) -> R<Vec<String>> {
    let old = state.settings();
    settings.save(&state.settings_path()).map_err(e)?;
    *state.settings.write().unwrap() = settings.clone();
    let mut warnings = vec![];
    if old.capture_shortcut != settings.capture_shortcut || old.capture_screenshot_shortcut != settings.capture_screenshot_shortcut {
        warnings.extend(crate::apply_shortcuts(&state.app, &settings).into_iter().map(|k| format!("shortcut:{k}")));
    }
    if old.autostart != settings.autostart {
        crate::apply_autostart(&state.app, settings.autostart);
    }
    if old.widget != settings.widget {
        widget::sync(&state);
    }
    if old.port != settings.port {
        warnings.push("restart".into());
    }
    if old.hooks_enabled != settings.hooks_enabled {
        if let Err(err) = integration::sync_hooks(&state) {
            warnings.push(format!("hooks: {err}"));
        }
    }
    if old.wsl_distro != settings.wsl_distro {
        let s = state.inner().clone();
        std::thread::spawn(move || integration::detect_and_store(&s));
    }
    state.emit_changed();
    Ok(warnings)
}

#[tauri::command]
pub fn dashboard(state: State<Shared>) -> R<Value> {
    let conn = state.db.lock().unwrap();
    let sessions = db::query(&conn, "SELECT s.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo,
        (SELECT json_group_array(json_object('id', i.id, 'title', i.title)) FROM items i WHERE i.claimed_by = s.id) AS claimed,
        (SELECT max(c.id) FROM conversations c WHERE c.session = s.id) AS conversation_id FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.state != 'ended' ORDER BY CASE s.state WHEN 'waiting' THEN 0 WHEN 'working' THEN 1 WHEN 'background' THEN 2 ELSE 3 END, s.last_event_at DESC", &[]).map_err(e)?;
    let recent = db::query(&conn, "SELECT s.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo,
        (SELECT json_group_array(json_object('id', i.id, 'title', i.title)) FROM items i WHERE i.claimed_by = s.id) AS claimed,
        (SELECT max(c.id) FROM conversations c WHERE c.session = s.id) AS conversation_id FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.state = 'ended' ORDER BY s.ended_at DESC LIMIT 8", &[]).map_err(e)?;
    let events = db::query(&conn, "SELECT e.*, p.name AS project_name FROM events e LEFT JOIN projects p ON p.id = e.project_id
        WHERE e.kind NOT IN ('prompt','stop') ORDER BY e.id DESC LIMIT 30", &[]).map_err(e)?;
    let stats = db::query_one(&conn, "SELECT count(*) AS inbox FROM items WHERE status = 'inbox'", &[]).map_err(e)?;
    let recap = db::query_one(&conn, "SELECT * FROM recaps ORDER BY id DESC LIMIT 1", &[]).map_err(e)?;
    let backlog = db::query_one(&conn, "SELECT
        (SELECT count(*) FROM items WHERE status = 'inbox') AS inbox,
        (SELECT count(*) FROM items WHERE status = 'todo') AS todo,
        (SELECT count(*) FROM items WHERE status = 'doing') AS doing,
        (SELECT count(*) FROM items WHERE status = 'review') AS review,
        (SELECT count(*) FROM items WHERE status = 'done') AS done", &[]).map_err(e)?;
    Ok(json!({"sessions": sessions, "recent": recent, "events": events, "stats": stats, "recap": recap, "backlog": backlog, "server_error": *state.server_error.read().unwrap()}))
}

/// `from` and `to`: local days, both included.
#[tauri::command]
pub fn stats(state: State<Shared>, from: String, to: String, project: Option<i64>) -> R<Value> {
    usage::stats(&state.db.lock().unwrap(), &from, &to, project).map_err(e)
}

#[tauri::command]
pub fn list_projects(state: State<Shared>) -> R<Vec<Value>> {
    let rows = {
        let conn = state.db.lock().unwrap();
        db::query(&conn, "SELECT p.*,
            (SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.status IN ('todo','doing','review')) AS open_items,
            (SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.status = 'inbox') AS inbox,
            (SELECT count(*) FROM sessions s WHERE s.project_id = p.id AND s.state != 'ended') AS active_sessions,
            (SELECT count(*) FROM sessions s WHERE s.project_id = p.id) AS total_sessions
            FROM projects p ORDER BY p.last_activity DESC", &[]).map_err(e)?
    };
    Ok(with_win_paths(&state, rows))
}

#[tauri::command]
pub fn get_project(state: State<Shared>, id: i64) -> R<Value> {
    let (project, sessions, events) = {
        let conn = state.db.lock().unwrap();
        let project = db::query(&conn, "SELECT p.*,
            (SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.status IN ('todo','doing','review')) AS open_items,
            (SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.status = 'inbox') AS inbox
            FROM projects p WHERE p.id = ?1", &[&id]).map_err(e)?;
        let sessions = db::query(&conn, "SELECT s.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo,
            (SELECT max(c.id) FROM conversations c WHERE c.session = s.id) AS conversation_id FROM sessions s JOIN projects p ON p.id = s.project_id
            WHERE s.project_id = ?1 ORDER BY s.started_at DESC", &[&id]).map_err(e)?;
        let events = db::query(&conn, "SELECT * FROM events WHERE project_id = ?1 ORDER BY id DESC LIMIT 200", &[&id]).map_err(e)?;
        (project, sessions, events)
    };
    let project = with_win_paths(&state, project).into_iter().next().ok_or("project not found")?;
    Ok(json!({"project": project, "sessions": sessions, "events": events}))
}

#[tauri::command]
pub fn create_project(state: State<Shared>, name: String, path: String) -> R<i64> {
    let path = path.trim().trim_end_matches('/').to_string();
    if !path.starts_with('/') {
        return Err("path must be an absolute WSL path (e.g. /home/me/Project or /mnt/e/Project)".into());
    }
    let conn = state.db.lock().unwrap();
    db::restore_path(&conn, &path).map_err(e)?;
    let id = db::ensure_project(&conn, &path, name.trim()).map_err(e)?;
    drop(conn);
    state.emit_changed();
    Ok(id)
}

#[tauri::command]
pub fn update_project(state: State<Shared>, id: i64, patch: Value) -> R<()> {
    let conn = state.db.lock().unwrap();
    for field in ["name", "repo_url", "lidspace_url", "description", "status", "color", "grp"] {
        if let Some(v) = patch.get(field) {
            // an empty color or group goes back to the one derived from the project
            let v = v.as_str().map(str::trim).filter(|s| !matches!(field, "color" | "grp") || !s.is_empty());
            if field == "status" && !matches!(v, Some("active" | "paused" | "archived")) {
                return Err("invalid status".into());
            }
            if field == "color" && v.is_some_and(|c| !tools::valid_color(c)) {
                return Err("invalid color, expected #rrggbb".into());
            }
            conn.execute(&format!("UPDATE projects SET {field} = ?1 WHERE id = ?2"), (v, id)).map_err(e)?;
        }
    }
    drop(conn);
    state.emit_changed();
    Ok(())
}

#[tauri::command]
pub fn delete_project(state: State<Shared>, id: i64) -> R<()> {
    let conversations = db::query(&state.db.lock().unwrap(), "SELECT id FROM conversations WHERE project_id = ?1", &[&id]).map_err(e)?;
    // nothing is reported while they go: an orchestrator must not wake up
    state.db.lock().unwrap().execute("UPDATE conversations SET report = 0 WHERE project_id = ?1", [id]).map_err(e)?;
    // stops their agents and removes their files; it takes the database lock itself
    for c in conversations {
        convo::delete(&state, c["id"].as_i64().unwrap_or(0)).map_err(e)?;
    }
    let files = {
        let conn = state.db.lock().unwrap();
        let files = db::query(&conn, "SELECT a.path FROM attachments a JOIN items i ON i.id = a.item_id WHERE i.project_id = ?1
            UNION ALL SELECT logo_path FROM projects WHERE id = ?1 AND logo_path IS NOT NULL", &[&id]).map_err(e)?;
        db::remove_project(&conn, id).map_err(e)?;
        files
    };
    for f in files {
        let _ = std::fs::remove_file(f["path"].as_str().unwrap_or(""));
    }
    pty::prune(&state);
    state.emit_changed();
    Ok(())
}

#[tauri::command]
pub fn list_items(state: State<Shared>, project_id: Option<i64>, status: Option<String>) -> R<Vec<Value>> {
    let conn = state.db.lock().unwrap();
    let mut items = db::query(&conn, "SELECT i.*, p.name AS project_name, (SELECT count(*) FROM comments c WHERE c.item_id = i.id) AS comment_count FROM items i LEFT JOIN projects p ON p.id = i.project_id
        WHERE (?1 IS NULL OR i.project_id = ?1) AND (?2 IS NULL OR i.status = ?2)
        ORDER BY CASE i.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, i.updated_at DESC", &[&project_id, &status]).map_err(e)?;
    for it in items.iter_mut() {
        let id = it["id"].as_i64().unwrap_or(0);
        it["attachments"] = json!(db::query(&conn, "SELECT id, file_name, mime FROM attachments WHERE item_id = ?1", &[&id]).map_err(e)?);
        it["labels"] = it["labels"].as_str().and_then(|l| serde_json::from_str(l).ok()).unwrap_or(json!([]));
    }
    Ok(items)
}

/// Same code path as MCP and the assistant, so the UI cannot drift from what agents can do.
#[tauri::command]
pub fn run_tool(state: State<Shared>, name: String, args: Value) -> R<String> {
    let blocks = tools::call(&state, &name, &args).map_err(e)?;
    runs::after_tool(&state, &name, &args, &blocks);
    Ok(blocks.into_iter().filter_map(|b| if let tools::Block::Text(t) = b { Some(t) } else { None }).collect::<Vec<_>>().join("\n"))
}

#[tauri::command]
pub fn delete_item(state: State<Shared>, id: i64) -> R<()> {
    tools::call(&state, "delete_item", &json!({"id": id})).map(|_| ()).map_err(e)
}

const MAX_ATTACHMENT: usize = 20 * 1024 * 1024;

fn save_attachment(state: &Shared, item_id: i64, file_name: &str, mime: &str, data_b64: &str) -> R<String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64).map_err(e)?;
    if bytes.len() > MAX_ATTACHMENT {
        return Err("attachment larger than 20 MB".into());
    }
    let safe: String = file_name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' }).collect();
    let path = state.data_dir.join("attachments").join(format!("{}-{}", chrono::Utc::now().timestamp_millis(), safe));
    std::fs::write(&path, bytes).map_err(e)?;
    let p = path.to_string_lossy().to_string();
    let conn = state.db.lock().unwrap();
    conn.execute("INSERT INTO attachments (item_id, file_name, mime, path, created_at) VALUES (?1,?2,?3,?4,?5)", (item_id, file_name, mime, &p, db::now())).map_err(e)?;
    Ok(p)
}

#[tauri::command]
pub fn add_attachment(state: State<Shared>, item_id: i64, file_name: String, mime: String, data: String) -> R<()> {
    save_attachment(&state, item_id, &file_name, &mime, &data)?;
    state.emit_changed();
    Ok(())
}

#[tauri::command]
pub fn delete_attachment(state: State<Shared>, id: i64) -> R<()> {
    let conn = state.db.lock().unwrap();
    if let Ok(p) = conn.query_row("SELECT path FROM attachments WHERE id = ?1", [id], |r| r.get::<_, String>(0)) {
        let _ = std::fs::remove_file(p);
    }
    conn.execute("DELETE FROM attachments WHERE id = ?1", [id]).map_err(e)?;
    drop(conn);
    state.emit_changed();
    Ok(())
}

/// Returns a data URL for display.
#[tauri::command]
pub fn read_attachment(state: State<Shared>, id: i64) -> R<String> {
    let (path, mime) = {
        let conn = state.db.lock().unwrap();
        conn.query_row("SELECT path, mime FROM attachments WHERE id = ?1", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(e)?
    };
    let bytes = std::fs::read(path).map_err(e)?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// The project's logo as a data URL, or None (the UI then shows its letter).
#[tauri::command]
pub fn project_logo(state: State<Shared>, id: i64) -> R<Option<String>> {
    let path: Option<String> = state.db.lock().unwrap().query_row("SELECT logo_path FROM projects WHERE id = ?1", [id], |r| r.get(0)).map_err(e)?;
    let Some(path) = path else { return Ok(None) };
    let Ok(bytes) = std::fs::read(&path) else { return Ok(None) };
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "png" => "image/png", "jpg" => "image/jpeg", "webp" => "image/webp", "ico" => "image/x-icon", _ => "image/svg+xml",
    };
    Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
}

/// The project's logo or letter tile as the UI draws it, for the notifications.
#[tauri::command]
pub fn save_project_icon(state: State<Shared>, id: i64, png: String) -> R<()> {
    toast::save_icon(&state, id, &base64::engine::general_purpose::STANDARD.decode(png).map_err(e)?).map_err(e)
}

/// Logo picked or dropped in the UI; None removes it.
#[tauri::command]
pub fn set_project_logo(state: State<Shared>, id: i64, file: Option<Upload>) -> R<()> {
    match file {
        Some(f) => {
            let bytes = base64::engine::general_purpose::STANDARD.decode(&f.data).map_err(e)?;
            tools::store_logo(&state, id, Some((&f.name, &bytes))).map_err(e)?;
        }
        None => tools::store_logo(&state, id, None).map_err(e)?,
    }
    state.emit_changed();
    Ok(())
}

fn project_dir(state: &Shared, id: i64) -> Result<std::path::PathBuf, String> {
    let path: String = state.db.lock().unwrap().query_row("SELECT path FROM projects WHERE id = ?1", [id], |r| r.get(0)).map_err(e)?;
    std::fs::canonicalize(state.win_path(&path)).map_err(e)
}

/// The project's README (README.md, readme.md…), or None.
#[tauri::command]
pub fn project_readme(state: State<Shared>, id: i64) -> R<Option<String>> {
    let dir = project_dir(&state, id)?;
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(None) };
    let found = entries.flatten().map(|en| en.path()).find(|p| {
        p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("readme.md"))
    });
    Ok(found.and_then(|p| std::fs::read_to_string(p).ok()))
}

/// An image referenced by the README, as a data URL. Only images, only inside the project folder.
#[tauri::command]
pub fn project_image(state: State<Shared>, id: i64, path: String) -> R<String> {
    let dir = project_dir(&state, id)?;
    let file = std::fs::canonicalize(dir.join(path.trim_start_matches(['/', '\\']))).map_err(e)?;
    if !file.starts_with(&dir) {
        return Err("path outside the project".into());
    }
    let ext = file.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "svg" => "image/svg+xml", "ico" => "image/x-icon",
        _ => return Err("not an image".into()),
    };
    if std::fs::metadata(&file).map_err(e)?.len() > 15 * 1024 * 1024 {
        return Err("image too large".into());
    }
    let bytes = std::fs::read(file).map_err(e)?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[derive(serde::Deserialize)]
pub struct Upload {
    name: String,
    mime: String,
    data: String,
}

/// Quick capture: a note and screenshots land in the inbox of a project (or the global inbox).
#[tauri::command]
pub fn capture(state: State<Shared>, project_id: Option<i64>, note: String, files: Vec<Upload>) -> R<i64> {
    let note = note.trim();
    if note.is_empty() && files.is_empty() {
        return Err("empty capture".into());
    }
    let title: String = note.lines().next().unwrap_or("").chars().take(80).collect();
    let title = if title.is_empty() { "Screenshot".to_string() } else { title };
    let id = {
        let conn = state.db.lock().unwrap();
        conn.execute("INSERT INTO items (project_id, kind, title, body, status, priority, created_at, updated_at) VALUES (?1,'note',?2,?3,'inbox','medium',?4,?4)",
            (project_id, &title, note, db::now())).map_err(e)?;
        let id = conn.last_insert_rowid();
        db::log_event(&conn, None, project_id, "captured", &title).map_err(e)?;
        id
    };
    for f in files {
        save_attachment(&state, id, &f.name, &f.mime, &f.data)?;
    }
    // the raw capture is already saved: triage runs in the background and can only improve it
    runs::note_arrived(&state, id);
    state.emit_changed();
    Ok(id)
}

#[tauri::command]
pub async fn resume_session(state: State<'_, Shared>, id: String) -> R<&'static str> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || launcher::resume(&s, &id)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub async fn session_usage(state: State<'_, Shared>, id: String) -> R<Option<Value>> {
    let s = state.inner().clone();
    // a long session's transcript weighs up to 100 MB
    tokio::task::spawn_blocking(move || usage::session(&s, &id)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub fn launch_item(state: State<Shared>, id: i64) -> R<()> {
    launcher::launch_item(&state, id).map_err(e)?;
    state.emit_changed();
    Ok(())
}

#[tauri::command]
pub fn delete_session(state: State<Shared>, id: String) -> R<()> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM events WHERE session_id = ?1", [&id]).map_err(e)?;
    conn.execute("DELETE FROM sessions WHERE id = ?1", [&id]).map_err(e)?;
    drop(conn);
    state.emit_changed();
    Ok(())
}

#[tauri::command]
pub async fn summarize_session(state: State<'_, Shared>, id: String) -> R<String> {
    let r = assistant::summarize_session(&state, &id).await.map_err(e);
    state.emit_changed();
    r
}

#[tauri::command]
pub fn triage_inbox(state: State<Shared>, project_id: Option<i64>) -> R<usize> {
    let n = runs::enqueue_inbox(&state.db.lock().unwrap(), project_id, false).map_err(e)?;
    state.runs_wake.notify_one();
    state.emit_changed();
    Ok(n)
}

/// The Assistant page: latest run of each ticket.
#[tauri::command]
pub fn assistant_runs(state: State<Shared>) -> R<Vec<Value>> {
    runs::list(&state.db.lock().unwrap()).map_err(e)
}

fn start_run(state: &Shared, id: i64, kind: &str, prompt: Option<&str>) -> R<()> {
    if !runs::enqueue(&state.db.lock().unwrap(), id, kind, prompt).map_err(e)? {
        return Err(format!("the assistant is already working on item #{id}"));
    }
    state.runs_wake.notify_one();
    state.emit_changed();
    Ok(())
}

/// Ask the assistant to correct a ticket. Without a prompt, triage it again.
#[tauri::command]
pub fn revise_item(state: State<Shared>, id: i64, prompt: Option<String>) -> R<()> {
    let prompt = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty());
    start_run(&state, id, if prompt.is_some() { "revise" } else { "triage" }, prompt)
}

/// Ask the assistant for a plan, from the project's code.
#[tauri::command]
pub fn plan_item(state: State<Shared>, id: i64) -> R<()> {
    start_run(&state, id, "plan", None)
}

/// False when the ticket changed after the run: the UI then asks before forcing.
#[tauri::command]
pub fn undo_run(state: State<Shared>, id: i64, force: bool) -> R<bool> {
    let done = runs::undo(&state.db.lock().unwrap(), id, force).map_err(e)?;
    state.emit_changed();
    Ok(done)
}

#[tauri::command]
pub async fn generate_recap(state: State<'_, Shared>, period: String) -> R<String> {
    let days = if period == "weekly" { 7 } else { 1 };
    let since = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let r = assistant::recap(&state, &period, &since).await.map_err(e);
    state.emit_changed();
    r
}

#[tauri::command]
pub fn list_recaps(state: State<Shared>) -> R<Vec<Value>> {
    let conn = state.db.lock().unwrap();
    db::query(&conn, "SELECT * FROM recaps ORDER BY id DESC LIMIT 30", &[]).map_err(e)
}

#[tauri::command]
pub async fn refresh_health(state: State<'_, Shared>) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || health::refresh_all(&s)).await.map_err(e)
}

#[tauri::command]
pub fn integration_status(state: State<Shared>) -> Value {
    json!({
        "wsl": state.wsl(),
        "hooks_installed": integration::hooks_installed(&state),
        "port": state.settings().port,
        "server_error": *state.server_error.read().unwrap(),
        "mcp_url": format!("http://127.0.0.1:{}/mcp", state.settings().port),
        "hook_command": integration::hook_command(state.settings().port),
        "data_dir": state.data_dir.to_string_lossy(),
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
pub fn import_projects(state: State<Shared>) -> R<usize> {
    let n = integration::import_projects(&state).map_err(e)?;
    state.emit_changed();
    Ok(n)
}

#[tauri::command]
pub async fn redetect_wsl(state: State<'_, Shared>) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || integration::detect_and_store(&s)).await.map_err(e)
}

#[tauri::command]
pub fn list_conversations(state: State<Shared>) -> R<Vec<Value>> {
    convo::list(&state.db.lock().unwrap()).map_err(e)
}

#[tauri::command]
pub fn get_conversation(state: State<Shared>, id: i64) -> R<Value> {
    convo::get(&state, id).map_err(e)
}

#[derive(serde::Deserialize)]
pub struct NewConversation {
    project_id: Option<i64>,
    agent: String,
    model: String,
    effort: String,
    mode: String,
    branch: Option<String>,
    #[serde(default)]
    mcp: Value,
    text: String,
    files: Vec<Upload>,
}

fn uploads(files: Vec<Upload>) -> Vec<convo::Upload> {
    files.into_iter().map(|f| convo::Upload { name: f.name, mime: f.mime, data: f.data }).collect()
}

/// Start a conversation with its first message.
#[tauri::command]
pub async fn create_conversation(state: State<'_, Shared>, new: NewConversation) -> R<i64> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let id = convo::create(&s, convo::New { project: new.project_id, agent: new.agent, model: new.model, effort: new.effort, mode: new.mode, branch: new.branch, mcp: new.mcp, role: "", parent: None })?;
        if let Err(err) = convo::send(&s, id, new.text, uploads(new.files)) {
            let _ = convo::delete(&s, id);
            return Err(err);
        }
        Ok(id)
    })
    .await
    .map_err(e)?
    .map_err(e)
}

#[tauri::command]
pub async fn send_message(state: State<'_, Shared>, id: i64, text: String, files: Vec<Upload>) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || convo::send(&s, id, text, uploads(files))).await.map_err(e)?.map_err(e)
}

/// False when the agent no longer waits for this answer.
#[tauri::command]
pub fn answer_ask(state: State<Shared>, id: i64, ask: String, answer: agents::Answer) -> bool {
    convo::answer(&state, id, ask, answer)
}

#[tauri::command]
pub fn interrupt_conversation(state: State<Shared>, id: i64) -> bool {
    convo::interrupt(&state, id)
}

#[tauri::command]
pub fn update_conversation(state: State<Shared>, id: i64, patch: Value) -> R<()> {
    convo::update(&state, id, &patch).map_err(e)
}

#[tauri::command]
pub fn delete_conversation(state: State<Shared>, id: i64) -> R<()> {
    convo::delete(&state, id).map_err(e)
}

#[tauri::command]
pub fn view_conversations(state: State<Shared>, ids: Vec<i64>) {
    convo::view(&state, ids);
}

#[tauri::command]
pub async fn adopt_session(state: State<'_, Shared>, id: String) -> R<i64> {
    let s = state.inner().clone();
    let id = tokio::task::spawn_blocking(move || convo::adopt(&s, &id)).await.map_err(e)?.map_err(e)?;
    state.emit_changed();
    Ok(id)
}

#[tauri::command]
pub fn agents_info(state: State<Shared>) -> R<Vec<Value>> {
    convo::agents_info(&state.db.lock().unwrap()).map_err(e)
}

#[tauri::command]
pub fn agent_commands(state: State<Shared>, cwd: String) -> Value {
    convo::commands(&state.db.lock().unwrap(), &cwd)
}

#[tauri::command]
pub async fn refresh_agents(state: State<'_, Shared>) -> R<()> {
    convo::refresh(state.inner().clone()).await.map_err(e)
}

#[tauri::command]
pub fn item_prompt(state: State<Shared>, id: i64) -> R<Value> {
    let (prompt, item) = launcher::item_prompt(&state, id).map_err(e)?;
    Ok(json!({"prompt": prompt, "project_id": item["project_id"]}))
}

/// The user confirmed that the agents at work may be stopped.
#[tauri::command]
pub fn quit_app(state: State<Shared>) {
    state.app.exit(0);
}

#[tauri::command]
pub fn widget_fit(state: State<Shared>, width: f64, height: f64) {
    widget::fit(&state.app, width, height);
}

/// A click in the widget: Hubkeep comes up on that page.
#[tauri::command]
pub fn widget_open(state: State<Shared>, page: Value) -> R<()> {
    crate::show_main(&state.app);
    state.app.emit_to("main", "hub://go", page).map_err(e)
}

/// The list of agents over the widget: opens it, or closes it.
#[tauri::command]
pub async fn widget_agents(state: State<'_, Shared>) -> R<()> {
    let app = state.app.clone();
    tokio::task::spawn_blocking(move || widget::agents(&app)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub fn taskbar_light() -> bool {
    widget::taskbar_light()
}

// ---------------------------------------------------------------- workspaces

/// Run on the database, then tell the page.
fn change<T>(state: &Shared, f: impl FnOnce(&rusqlite::Connection) -> anyhow::Result<T>) -> R<T> {
    let done = f(&state.db.lock().unwrap()).map_err(e)?;
    state.emit_changed();
    Ok(done)
}

#[tauri::command]
pub fn list_workspaces(state: State<Shared>, project: i64) -> R<Vec<Value>> {
    workspace::list(&state.db.lock().unwrap(), project).map_err(e)
}

/// The workspace on screen: where the orchestrator works unless told otherwise.
#[tauri::command]
pub fn show_workspace(state: State<Shared>, project: i64, id: i64) {
    state.convos.canvas.lock().unwrap().insert(project, id);
}

#[tauri::command]
pub fn create_workspace(state: State<Shared>, project: i64, name: String, template: Option<i64>) -> R<i64> {
    change(&state, |c| workspace::create(c, project, &name, template, false))
}

#[tauri::command]
pub fn rename_workspace(state: State<Shared>, id: i64, name: String) -> R<()> {
    change(&state, |c| Ok(c.execute("UPDATE workspaces SET name = ?1 WHERE id = ?2 AND ?1 != ''", (name.trim(), id)).map(|_| ())?))
}

#[tauri::command]
pub fn delete_workspace(state: State<Shared>, id: i64) -> R<()> {
    change(&state, |c| Ok(c.execute("DELETE FROM workspaces WHERE id = ?1", [id]).map(|_| ())?))?;
    pty::prune(&state);
    Ok(())
}

#[tauri::command]
pub fn add_module(state: State<Shared>, workspace: i64, module: Value) -> R<i64> {
    change(&state, |c| workspace::add_module(c, workspace, &module))
}

#[tauri::command]
pub fn update_module(state: State<Shared>, id: i64, patch: Value) -> R<()> {
    change(&state, |c| workspace::update_module(c, id, &patch))
}

#[tauri::command]
pub fn delete_module(state: State<Shared>, id: i64) -> R<()> {
    change(&state, |c| Ok(c.execute("DELETE FROM modules WHERE id = ?1", [id]).map(|_| ())?))?;
    pty::prune(&state);
    Ok(())
}

#[tauri::command]
pub async fn send_answers(state: State<'_, Shared>, module: i64, answers: std::collections::HashMap<String, workspace::Reply>) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || workspace::send_answers(&s, module, answers)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub fn query_data(state: State<Shared>, project: i64, query: Value) -> R<Vec<Value>> {
    workspace::query(&state.db.lock().unwrap(), project, &query).map_err(e)
}

#[tauri::command]
pub fn list_templates(state: State<Shared>) -> R<Vec<Value>> {
    workspace::templates(&state.db.lock().unwrap()).map_err(e)
}

#[tauri::command]
pub fn save_template(state: State<Shared>, workspace: i64, name: String) -> R<i64> {
    change(&state, |c| workspace::save_template(c, workspace, &name))
}

/// Projects opened for the first time start from this template; None: from Hubkeep's own layout.
#[tauri::command]
pub fn default_template(state: State<Shared>, id: Option<i64>) -> R<()> {
    change(&state, |c| Ok(c.execute("UPDATE templates SET is_default = (id IS ?1)", [id]).map(|_| ())?))
}

#[tauri::command]
pub fn delete_template(state: State<Shared>, id: i64) -> R<()> {
    change(&state, |c| Ok(c.execute("DELETE FROM templates WHERE id = ?1", [id]).map(|_| ())?))
}

#[tauri::command]
pub fn orchestrator(state: State<Shared>, project: i64) -> R<Value> {
    workspace::orchestrator(&state.db.lock().unwrap(), project).map_err(e)
}

/// A new conversation with the orchestrator, which replaces the one before.
#[tauri::command]
pub async fn start_orchestrator(state: State<'_, Shared>, project: i64, agent: String, model: String, effort: String, mcp: Value, text: String, files: Vec<Upload>) -> R<i64> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let id = convo::create(&s, convo::New { project: Some(project), agent, model, effort, mode: "ask".into(), branch: None, mcp, role: "orchestrator", parent: None })?;
        if let Err(err) = convo::send(&s, id, text, uploads(files)) {
            let _ = convo::delete(&s, id);
            return Err(err);
        }
        Ok(id)
    })
    .await
    .map_err(e)?
    .map_err(e)
}

#[tauri::command]
pub async fn stop_orchestrator(state: State<'_, Shared>, project: i64) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || workspace::stop_all(&s, project)).await.map_err(e)?.map_err(e)
}

/// Show a terminal module, starting its program if it does not run: what it wrote so far, and where that ends.
#[tauri::command]
pub async fn open_terminal(state: State<'_, Shared>, module: i64, cols: u16, rows: u16) -> R<Value> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || pty::open(&s, module, cols, rows)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub async fn write_terminal(state: State<'_, Shared>, module: i64, data: String) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || pty::write(&s, module, &data)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub fn resize_terminal(state: State<Shared>, module: i64, cols: u16, rows: u16) {
    pty::resize(&state, module, cols, rows);
}

#[tauri::command]
pub fn close_terminal(state: State<Shared>, module: i64) {
    pty::close(&state, module);
}

/// Reading folders of WSL from Windows takes a while: never on the thread that draws the window.
async fn off_thread<T: Send + 'static>(state: State<'_, Shared>, f: impl FnOnce(&Shared) -> anyhow::Result<T> + Send + 'static) -> R<T> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || f(&s)).await.map_err(e)?.map_err(e)
}

#[tauri::command]
pub async fn list_skills(state: State<'_, Shared>, convo: Option<i64>) -> R<Value> {
    off_thread(state, move |s| skills::list(s, convo)).await
}

#[tauri::command]
pub async fn read_skill(state: State<'_, Shared>, at: skills::At) -> R<Value> {
    off_thread(state, move |s| skills::read(s, &at)).await
}

#[tauri::command]
pub async fn save_skill(state: State<'_, Shared>, at: skills::At, before: String, text: String) -> R<()> {
    off_thread(state, move |s| skills::save(s, &at, &before, &text)).await
}

#[tauri::command]
pub async fn create_skill(state: State<'_, Shared>, owner: String, name: String, description: String, body: String) -> R<()> {
    off_thread(state, move |s| skills::create(s, &owner, &name, &description, &body)).await
}

#[tauri::command]
pub async fn copy_skill(state: State<'_, Shared>, from: skills::At, to: Vec<skills::At>, overwrite: bool) -> R<()> {
    off_thread(state, move |s| skills::copy(s, &from, &to, overwrite)).await
}

#[tauri::command]
pub async fn delete_skill(state: State<'_, Shared>, places: Vec<skills::At>) -> R<()> {
    off_thread(state, move |s| skills::delete(s, &places)).await
}

#[tauri::command]
pub async fn compare_skills(state: State<'_, Shared>, a: skills::At, b: skills::At) -> R<Vec<Value>> {
    off_thread(state, move |s| skills::compare(s, &a, &b)).await
}

#[tauri::command]
pub async fn list_servers(state: State<'_, Shared>) -> R<Value> {
    off_thread(state, |s| Ok(servers::list(s))).await
}

#[tauri::command]
pub async fn switch_server(state: State<'_, Shared>, id: String, targets: Vec<servers::Target>, on: bool) -> R<Vec<Value>> {
    off_thread(state, move |s| servers::switch(s, &id, &targets, on)).await
}

#[tauri::command]
pub async fn add_server(state: State<'_, Shared>, new: servers::New) -> R<()> {
    off_thread(state, move |s| servers::add(s, &new)).await
}

#[tauri::command]
pub async fn remove_server(state: State<'_, Shared>, id: String) -> R<()> {
    off_thread(state, move |s| servers::remove(s, &id)).await
}

#[tauri::command]
pub fn login_server(state: State<Shared>, side: String, agent: String, name: String) -> R<()> {
    servers::login(&state, &side, &agent, &name).map_err(e)
}

/// `project`: null for a conversation without one.
#[tauri::command]
pub async fn project_servers(state: State<'_, Shared>, project: Option<i64>) -> R<Vec<Value>> {
    off_thread(state, move |s| servers::for_project(s, project)).await
}

#[tauri::command]
pub async fn set_project_server(state: State<'_, Shared>, projects: Vec<i64>, name: String, on: bool) -> R<()> {
    off_thread(state, move |s| servers::set_project(s, &projects, &name, on)).await
}
