//! Tauri commands called by the UI. Errors are returned as strings for display.
use crate::{assistant, db, health, integration, launcher, runs, settings::Settings, toast, tools, usage, Shared};
use base64::Engine;
use serde_json::{json, Value};
use tauri::State;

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
    tools::definitions().into_iter().map(|(name, description, _, _)| serde_json::json!({"name": name, "description": description})).collect()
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
    let sessions = db::query(&conn, "SELECT s.*, p.name AS project_name FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.state != 'ended' ORDER BY CASE s.state WHEN 'waiting' THEN 0 WHEN 'working' THEN 1 ELSE 2 END, s.last_event_at DESC", &[]).map_err(e)?;
    let recent = db::query(&conn, "SELECT s.*, p.name AS project_name FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.state = 'ended' ORDER BY s.ended_at DESC LIMIT 8", &[]).map_err(e)?;
    let events = db::query(&conn, "SELECT e.*, p.name AS project_name FROM events e LEFT JOIN projects p ON p.id = e.project_id
        WHERE e.kind NOT IN ('prompt','stop') ORDER BY e.id DESC LIMIT 30", &[]).map_err(e)?;
    let stats = db::query_one(&conn, "SELECT
        (SELECT count(*) FROM projects WHERE status = 'active') AS projects,
        (SELECT count(*) FROM items WHERE status IN ('todo','doing','review')) AS open_items,
        (SELECT count(*) FROM items WHERE status = 'inbox') AS inbox,
        (SELECT count(*) FROM items WHERE status = 'done' AND updated_at >= date('now','-7 day')) AS done_week", &[]).map_err(e)?;
    let recap = db::query_one(&conn, "SELECT * FROM recaps ORDER BY id DESC LIMIT 1", &[]).map_err(e)?;
    // charts: last 14 local days, backlog by status, busiest projects this week
    let daily = db::query(&conn, "WITH RECURSIVE d(day) AS (SELECT date('now','localtime','-13 day') UNION ALL SELECT date(day,'+1 day') FROM d WHERE day < date('now','localtime'))
        SELECT d.day,
          (SELECT count(*) FROM sessions s WHERE date(s.started_at,'localtime') = d.day) AS sessions,
          (SELECT count(*) FROM items i WHERE i.status = 'done' AND date(i.updated_at,'localtime') = d.day) AS done
        FROM d ORDER BY d.day", &[]).map_err(e)?;
    let backlog = db::query_one(&conn, "SELECT
        (SELECT count(*) FROM items WHERE status = 'inbox') AS inbox,
        (SELECT count(*) FROM items WHERE status = 'todo') AS todo,
        (SELECT count(*) FROM items WHERE status = 'doing') AS doing,
        (SELECT count(*) FROM items WHERE status = 'review') AS review,
        (SELECT count(*) FROM items WHERE status = 'done') AS done", &[]).map_err(e)?;
    let top = db::query(&conn, "SELECT p.id, p.name, p.color, p.logo_path, count(*) AS sessions FROM sessions s JOIN projects p ON p.id = s.project_id
        WHERE s.started_at >= datetime('now','-7 day') GROUP BY p.id ORDER BY sessions DESC LIMIT 5", &[]).map_err(e)?;
    Ok(json!({"sessions": sessions, "recent": recent, "events": events, "stats": stats, "recap": recap, "daily": daily, "backlog": backlog, "top": top, "server_error": *state.server_error.read().unwrap()}))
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
        let sessions = db::query(&conn, "SELECT s.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo FROM sessions s JOIN projects p ON p.id = s.project_id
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
    let id = db::ensure_project(&conn, &path, name.trim()).map_err(e)?;
    drop(conn);
    state.emit_changed();
    Ok(id)
}

#[tauri::command]
pub fn update_project(state: State<Shared>, id: i64, patch: Value) -> R<()> {
    let conn = state.db.lock().unwrap();
    for field in ["name", "repo_url", "lidspace_url", "description", "status", "color"] {
        if let Some(v) = patch.get(field) {
            // an empty color goes back to the color derived from the name
            let v = v.as_str().map(str::trim).filter(|s| field != "color" || !s.is_empty());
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
    let files = {
        let conn = state.db.lock().unwrap();
        let files = db::query(&conn, "SELECT a.path FROM attachments a JOIN items i ON i.id = a.item_id WHERE i.project_id = ?1
            UNION ALL SELECT logo_path FROM projects WHERE id = ?1 AND logo_path IS NOT NULL", &[&id]).map_err(e)?;
        conn.execute("DELETE FROM events WHERE project_id = ?1", [id]).map_err(e)?;
        conn.execute("DELETE FROM projects WHERE id = ?1", [id]).map_err(e)?;
        files
    };
    for f in files {
        let _ = std::fs::remove_file(f["path"].as_str().unwrap_or(""));
    }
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
pub fn list_chats(state: State<Shared>, project_id: Option<i64>) -> R<Vec<Value>> {
    let conn = state.db.lock().unwrap();
    db::query(&conn, "SELECT * FROM chats WHERE (?1 IS NULL AND project_id IS NULL) OR project_id = ?1 ORDER BY id DESC", &[&project_id]).map_err(e)
}

#[tauri::command]
pub fn create_chat(state: State<Shared>, project_id: Option<i64>, title: String) -> R<i64> {
    let conn = state.db.lock().unwrap();
    conn.execute("INSERT INTO chats (project_id, title, created_at) VALUES (?1, ?2, ?3)", (project_id, title, db::now())).map_err(e)?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn delete_chat(state: State<Shared>, id: i64) -> R<()> {
    let conn = state.db.lock().unwrap();
    conn.execute("DELETE FROM chats WHERE id = ?1", [id]).map_err(e)?;
    Ok(())
}

/// Messages for display: text, images (as attachment-free placeholders) and tool calls.
#[tauri::command]
pub fn get_chat(state: State<Shared>, id: i64) -> R<Vec<Value>> {
    let conn = state.db.lock().unwrap();
    let rows = db::query(&conn, "SELECT role, content, at FROM chat_messages WHERE chat_id = ?1 ORDER BY id", &[&id]).map_err(e)?;
    let mut out = vec![];
    for r in rows {
        let content: Value = serde_json::from_str(r["content"].as_str().unwrap_or("null")).unwrap_or(Value::Null);
        let mut text = vec![];
        let mut tools_used = vec![];
        let mut images = 0;
        match &content {
            Value::String(s) => text.push(s.clone()),
            Value::Array(blocks) => {
                for b in blocks {
                    match b["type"].as_str() {
                        Some("text") => text.push(b["text"].as_str().unwrap_or("").to_string()),
                        Some("image") => images += 1,
                        Some("tool_use") => tools_used.push(b["name"].clone()),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        let is_tool_result = content.as_array().map_or(false, |a| a.iter().all(|b| b["type"] == "tool_result"));
        if is_tool_result {
            continue;
        }
        out.push(json!({"role": r["role"], "text": text.join("\n"), "tools": tools_used, "images": images, "at": r["at"]}));
    }
    Ok(out)
}

#[tauri::command]
pub async fn send_chat(state: State<'_, Shared>, chat_id: i64, text: String, files: Vec<Upload>) -> R<String> {
    let s: Shared = state.inner().clone();
    let (project, mut messages) = {
        let conn = s.db.lock().unwrap();
        let project: Option<(i64, String)> = conn
            .query_row("SELECT p.id, p.name FROM chats c JOIN projects p ON p.id = c.project_id WHERE c.id = ?1", [chat_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .ok();
        let rows = db::query(&conn, "SELECT role, content FROM chat_messages WHERE chat_id = ?1 ORDER BY id", &[&chat_id]).map_err(e)?;
        let msgs: Vec<Value> = rows.iter().map(|r| json!({"role": r["role"], "content": serde_json::from_str::<Value>(r["content"].as_str().unwrap_or("null")).unwrap_or(Value::Null)})).collect();
        (project, msgs)
    };
    let mut content = vec![];
    for f in files {
        if !f.mime.starts_with("image/") {
            return Err("only images can be attached to the assistant".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD.decode(&f.data).map_err(e)?;
        let path = s.data_dir.join("attachments").join(format!("chat-{}-{}", chrono::Utc::now().timestamp_millis(), f.name.replace(['/', '\\'], "_")));
        std::fs::write(&path, bytes).map_err(e)?;
        content.push(assistant::image_ref(&path.to_string_lossy(), &f.mime));
    }
    content.push(json!({"type": "text", "text": text}));
    let user = json!({"role": "user", "content": content});
    let persist = |m: &Value| {
        let conn = s.db.lock().unwrap();
        let _ = conn.execute("INSERT INTO chat_messages (chat_id, role, content, at) VALUES (?1, ?2, ?3, ?4)", (chat_id, m["role"].as_str(), m["content"].to_string(), db::now()));
    };
    persist(&user);
    messages.push(user);
    let system = assistant::system_prompt(&s, project);
    let r = assistant::run_loop(&s, &system, &mut messages, persist).await.map_err(e);
    s.emit_changed();
    r
}

#[tauri::command]
pub fn triage_inbox(state: State<Shared>, project_id: Option<i64>) -> R<usize> {
    assistant::active_key(&state).map_err(e)?;
    let n = runs::enqueue_inbox(&state.db.lock().unwrap(), project_id, false).map_err(e)?;
    state.runs_wake.notify_one();
    state.emit_changed();
    Ok(n)
}

/// The Assistant page: latest run of each ticket and the key in use (never its secret).
#[tauri::command]
pub fn assistant_runs(state: State<Shared>) -> R<Value> {
    runs::overview(&state).map_err(e)
}

/// Ask the assistant to correct a ticket. Without a prompt, triage it again.
#[tauri::command]
pub fn revise_item(state: State<Shared>, id: i64, prompt: Option<String>) -> R<()> {
    assistant::active_key(&state).map_err(e)?;
    let prompt = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty());
    let queued = runs::enqueue(&state.db.lock().unwrap(), id, if prompt.is_some() { "revise" } else { "triage" }, prompt).map_err(e)?;
    if !queued {
        return Err(format!("the assistant is already working on item #{id}"));
    }
    state.runs_wake.notify_one();
    state.emit_changed();
    Ok(())
}

/// False when the ticket changed after the run: the UI then asks before forcing.
#[tauri::command]
pub fn undo_run(state: State<Shared>, id: i64, force: bool) -> R<bool> {
    let done = runs::undo(&state.db.lock().unwrap(), id, force).map_err(e)?;
    state.emit_changed();
    Ok(done)
}

#[tauri::command]
pub async fn plan_item(state: State<'_, Shared>, id: i64) -> R<String> {
    let instruction = format!("Read item #{id} with get_item and the project context with get_project_context, then write a concrete mini-plan for it with set_plan. Reply with the plan.");
    let r = assistant::one_shot(&state, None, instruction).await.map_err(e);
    state.emit_changed();
    r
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

/// Secrets of the named keys listed in settings.ai_keys. They never go through settings.json.
#[tauri::command]
pub fn set_ai_key_secret(id: String, secret: String) -> R<()> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err("empty key".into());
    }
    assistant::key_entry(&id).map_err(e)?.set_password(secret).map_err(e)
}

#[tauri::command]
pub fn delete_ai_key_secret(id: String) -> R<()> {
    let _ = assistant::key_entry(&id).map_err(e)?.delete_credential();
    Ok(())
}

/// Shown only when the user clicks the eye button.
#[tauri::command]
pub fn reveal_ai_key(id: String) -> R<Option<String>> {
    Ok(assistant::key_entry(&id).map_err(e)?.get_password().ok())
}

/// Whether the assistant can run (an active key with its secret).
#[tauri::command]
pub fn has_api_key(state: State<Shared>) -> bool {
    assistant::has_active_key(&state)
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
pub fn usage_stats(state: State<Shared>) -> R<Vec<Value>> {
    let conn = state.db.lock().unwrap();
    db::query(&conn, "SELECT * FROM usage ORDER BY day DESC LIMIT 30", &[]).map_err(e)
}

#[tauri::command]
pub async fn redetect_wsl(state: State<'_, Shared>) -> R<()> {
    let s = state.inner().clone();
    tokio::task::spawn_blocking(move || integration::detect_and_store(&s)).await.map_err(e)
}
