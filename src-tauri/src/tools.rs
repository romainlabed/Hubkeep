//! Tools shared by the MCP server and the built-in assistant. One implementation, two transports.
use crate::{db, AppState};
use serde_json::{json, Value};

pub const KINDS: &[&str] = &["idea", "bug", "improvement", "task", "note"];
pub const STATUSES: &[&str] = &["inbox", "todo", "doing", "review", "done", "wontfix"];
pub const PRIORITIES: &[&str] = &["low", "medium", "high"];
pub const PROJECT_STATUSES: &[&str] = &["active", "paused", "archived"];
pub const SESSION_STATES: &[&str] = &["active", "working", "waiting", "background", "idle", "ended"];

/// A tool result in a transport-neutral form.
pub enum Block {
    Text(String),
    /// Images stay on disk; each transport reads the file when it serializes.
    Image { mime: String, path: String },
}

fn labels_schema() -> Value {
    json!({"type": "array", "items": {"type": "string"}, "description": "Free-form labels shown as colored tags, e.g. [\"ui\", \"backend\", \"v1.2\"]. Reuse existing labels (see list_labels) before inventing new ones."})
}

fn due_schema() -> Value {
    json!({"type": "string", "description": "Due date YYYY-MM-DD, or empty string to clear"})
}

/// Normalized JSON array of labels: trimmed, lowercase, unique, max 40 chars each.
fn labels_arg(args: &Value) -> Option<String> {
    let arr = args.get("labels")?.as_array()?;
    let mut out: Vec<String> = Vec::new();
    for l in arr.iter().filter_map(|v| v.as_str()) {
        let l: String = l.trim().to_lowercase().chars().take(40).collect();
        if !l.is_empty() && !out.contains(&l) { out.push(l); }
    }
    Some(json!(out).to_string())
}

fn due_arg(args: &Value) -> anyhow::Result<Option<Option<String>>> {
    match args.get("due_date").and_then(|v| v.as_str()).map(str::trim) {
        None => Ok(None),
        Some("") => Ok(Some(None)),
        Some(d) => {
            chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| anyhow::anyhow!("invalid due_date '{d}', expected YYYY-MM-DD"))?;
            Ok(Some(Some(d.to_string())))
        }
    }
}

fn project_ref() -> Value {
    json!({"type": ["integer", "string"], "description": "Project id or exact project name"})
}

/// A new task restarts the clock; the same one keeps its time, and its estimate unless a new one is given.
fn set_task(conn: &rusqlite::Connection, sid: &str, task: &str, estimate: Option<(i64, i64)>) -> rusqlite::Result<usize> {
    let (min, max) = estimate.unzip();
    conn.execute(
        "UPDATE sessions SET task = ?1, last_event_at = ?2,
           est_min = CASE WHEN task IS ?1 THEN coalesce(?4, est_min) ELSE ?4 END,
           est_max = CASE WHEN task IS ?1 THEN coalesce(?5, est_max) ELSE ?5 END,
           worked_s = CASE WHEN task IS ?1 THEN worked_s ELSE 0 END,
           state_since = CASE WHEN task IS ?1 THEN coalesce(state_since, unixepoch()) ELSE unixepoch() END
         WHERE id = ?3",
        (task, db::now(), sid, min, max),
    )
}

/// (name, description, JSON schema, available to the assistant)
pub fn definitions() -> Vec<(&'static str, &'static str, Value, bool)> {
    vec![
        ("list_projects", "List all projects registered in Hubkeep with their status, open item count and active agent count.",
            json!({"type": "object", "properties": {}}), true),
        ("get_project_context", "Get a project's details, open backlog items (ideas, bugs, improvements, tasks, inbox notes) and its recent agent sessions with summaries.",
            json!({"type": "object", "properties": {"project": project_ref()}, "required": ["project"]}), true),
        ("report_task", "Tell Hubkeep what this agent session is currently working on. Call it when you start a task and whenever the task changes, with your estimate of the time it will take: the developer sees the progress. The session_id was given to you at session start.",
            json!({"type": "object", "properties": {"session_id": {"type": "string"}, "task": {"type": "string", "description": "One short sentence. Send the same text again to revise the estimate of the task under way"},
                "minutes_min": {"type": "integer", "minimum": 1, "description": "Low estimate, in minutes of your own working time (not a human's; builds and tests included, waiting for the developer excluded)"},
                "minutes_max": {"type": "integer", "minimum": 1, "description": "High estimate, same unit; send both or neither"}}, "required": ["session_id", "task"]}), false),
        ("add_item", "Create a backlog item (an issue) for a project: an idea, bug, improvement, task or note. The body is GitHub-flavored markdown and is rendered in the app: use headings, task lists (- [ ] step), tables, code blocks and links to make it clear.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "kind": {"type": "string", "enum": KINDS},
                "title": {"type": "string"},
                "body": {"type": "string", "description": "Details in GitHub-flavored markdown"},
                "priority": {"type": "string", "enum": PRIORITIES},
                "status": {"type": "string", "enum": STATUSES},
                "labels": labels_schema(),
                "due_date": due_schema()
            }, "required": ["project", "kind", "title"]}), true),
        ("update_item", "Update a backlog item: status (when you finish a ticket, set it to 'review' so the developer validates it; only they move it to 'done'), priority, kind, title, body (markdown), labels (replaces the whole list), due date, or move it to another project.",
            json!({"type": "object", "properties": {
                "id": {"type": "integer"},
                "status": {"type": "string", "enum": STATUSES},
                "priority": {"type": "string", "enum": PRIORITIES},
                "kind": {"type": "string", "enum": KINDS},
                "title": {"type": "string"},
                "body": {"type": "string"},
                "labels": labels_schema(),
                "due_date": due_schema(),
                "project": project_ref()
            }, "required": ["id"]}), true),
        ("list_items", "Search backlog items across projects, with filters. Returns id, project, kind, title, status, priority, labels, due date.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "status": {"type": "string", "enum": STATUSES},
                "label": {"type": "string"},
                "query": {"type": "string", "description": "Text searched in title and body"},
                "limit": {"type": "integer", "description": "Default 50, max 200"}
            }}), true),
        ("list_labels", "List the labels already used, with how many items carry each, optionally for one project.",
            json!({"type": "object", "properties": {"project": project_ref()}}), true),
        ("list_events", "Read the Hubkeep event log (sessions started/ended, tasks, waiting, items added/updated, captures, summaries, conflicts…), newest first, with filters.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "session_id": {"type": "string"},
                "kinds": {"type": "array", "items": {"type": "string"}, "description": "Event kinds to keep, e.g. [\"session_start\", \"waiting\"]"},
                "since": {"type": "string", "description": "ISO date or datetime, inclusive"},
                "until": {"type": "string", "description": "ISO date or datetime, exclusive"},
                "query": {"type": "string", "description": "Text searched in the event detail"},
                "limit": {"type": "integer", "description": "Default 100, max 2000"}
            }}), true),
        ("get_item", "Read one backlog item with its plan and attached screenshots.",
            json!({"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}), true),
        ("set_plan", "Attach or replace the mini-plan of a backlog item: ordered, concrete steps in markdown.",
            json!({"type": "object", "properties": {"item_id": {"type": "integer"}, "plan": {"type": "string"}}, "required": ["item_id", "plan"]}), true),
        ("get_inbox", "List raw inbox notes (quick captures, screenshots) not yet triaged, optionally for one project. Triage them with update_item (set kind, title, status 'todo') and set_plan.",
            json!({"type": "object", "properties": {"project": project_ref()}}), true),
        ("list_sessions", "List agent sessions: who works where (project, branch, folder), on what task, in which state, and which tickets each one has claimed. Check it before starting work to avoid colliding with another agent.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "state": {"type": "string", "enum": SESSION_STATES, "description": "Default 'active' (every state but ended)"},
                "limit": {"type": "integer", "description": "Default 30, max 200"}
            }}), true),
        ("claim_item", "Claim a backlog item for your session so other agents see it is taken (status moves to 'doing' if it was inbox/todo), or release it. Fails if another live session holds it, unless force is true.",
            json!({"type": "object", "properties": {
                "item_id": {"type": "integer"},
                "session_id": {"type": "string"},
                "release": {"type": "boolean", "description": "Give the item back instead of claiming it"},
                "force": {"type": "boolean", "description": "Take it even if another live session holds it"}
            }, "required": ["item_id", "session_id"]}), false),
        ("notify_user", "Send the user a short message: it appears in Hubkeep's notification panel, without a Windows notification (Hubkeep already sends one when you finish or ask something). Use it for a result worth keeping; not for routine progress.",
            json!({"type": "object", "properties": {
                "message": {"type": "string", "description": "One or two short sentences"},
                "session_id": {"type": "string"},
                "project": project_ref()
            }, "required": ["message"]}), false),
        ("add_comment", "Add a comment to a backlog item (markdown): progress, findings, questions. Comments form the item's discussion thread, shown under the item in the app.",
            json!({"type": "object", "properties": {
                "item_id": {"type": "integer"},
                "body": {"type": "string"},
                "author": {"type": "string", "description": "Who writes; default 'agent'"}
            }, "required": ["item_id", "body"]}), true),
        ("delete_item", "Permanently delete a backlog item, its comments and attachments. Prefer update_item with status 'done' or 'wontfix' unless the item is a duplicate or a mistake.",
            json!({"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}), true),
        ("get_project_health", "Read a project's health as computed by Hubkeep: git branch, uncommitted changes, ahead/behind, last commit, open pull requests, README excerpt.",
            json!({"type": "object", "properties": {"project": project_ref()}, "required": ["project"]}), true),
        ("update_project", "Update a project's name, description, status (active, paused, archived), repository URL or lidspace URL.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "name": {"type": "string"},
                "description": {"type": "string"},
                "status": {"type": "string", "enum": PROJECT_STATUSES},
                "repo_url": {"type": "string"},
                "lidspace_url": {"type": "string"}
            }, "required": ["project"]}), true),
        ("set_project_logo", "Set how a project looks in Hubkeep. If the repository has a logo (favicon, app icon in src-tauri/icons, public/, assets/…), send its path. \
Otherwise send only a color: the project's main brand/theme color (from its CSS, icon or design system), used behind the project's initial letter. Do not draw a logo. Empty string = remove.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "path": {"type": "string", "description": "Image file in the repository (WSL or Windows path): png, jpg, webp, svg or ico, 2 MB max"},
                "color": {"type": "string", "description": "Hex color #rrggbb"}
            }, "required": ["project"]}), true),
        ("list_recaps", "Read the latest daily/weekly recaps Hubkeep wrote about all projects (markdown), newest first.",
            json!({"type": "object", "properties": {
                "period": {"type": "string", "description": "e.g. daily or weekly"},
                "limit": {"type": "integer", "description": "Default 3, max 30"}
            }}), true),
        ("register_project", "Register a new project in Hubkeep (done automatically when a project is created).",
            json!({"type": "object", "properties": {
                "name": {"type": "string"},
                "path": {"type": "string", "description": "Absolute WSL path of the main checkout, e.g. /home/me/ProjectDev/App or /mnt/e/ProjectDev/App"},
                "repo_url": {"type": "string"},
                "lidspace_url": {"type": "string"},
                "description": {"type": "string"}
            }, "required": ["name", "path"]}), true),
    ]
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty())
}

fn check_enum(value: Option<&str>, allowed: &[&str], field: &str) -> anyhow::Result<()> {
    match value {
        Some(v) if !allowed.contains(&v) => anyhow::bail!("invalid {field} '{v}', expected one of {allowed:?}"),
        _ => Ok(()),
    }
}

fn int_arg(args: &Value, key: &str) -> anyhow::Result<i64> {
    args.get(key).and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok())).ok_or_else(|| anyhow::anyhow!("missing integer '{key}'"))
}

fn attachments_blocks(state: &AppState, item_id: i64, out: &mut Vec<Block>, budget: &mut usize) -> anyhow::Result<()> {
    let rows = {
        let conn = state.db.lock().unwrap();
        db::query(&conn, "SELECT file_name, mime, path FROM attachments WHERE item_id = ?1", &[&item_id])?
    };
    for a in rows {
        let mime = a["mime"].as_str().unwrap_or("");
        if *budget == 0 || !mime.starts_with("image/") {
            out.push(Block::Text(format!("[attachment {} ({mime}) not shown]", a["file_name"].as_str().unwrap_or(""))));
            continue;
        }
        let path = a["path"].as_str().unwrap_or("");
        if std::path::Path::new(path).exists() {
            *budget -= 1;
            out.push(Block::Text(format!("Attachment of item #{item_id}: {}", a["file_name"].as_str().unwrap_or(""))));
            out.push(Block::Image { mime: mime.into(), path: path.into() });
        }
    }
    Ok(())
}

const MAX_LOGO: usize = 2 * 1024 * 1024;

/// Image extension of a logo, checked against the file's content, not only its name.
pub fn logo_ext(name: &str, bytes: &[u8]) -> anyhow::Result<&'static str> {
    anyhow::ensure!(bytes.len() <= MAX_LOGO, "logo larger than 2 MB");
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let head = &bytes[..bytes.len().min(512)];
    let ok = match ext.as_str() {
        "png" => head.starts_with(b"\x89PNG"),
        "jpg" | "jpeg" => head.starts_with(&[0xFF, 0xD8]),
        "webp" => head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP",
        "ico" => head.starts_with(&[0, 0, 1, 0]),
        "svg" => String::from_utf8_lossy(head).contains("<svg") || String::from_utf8_lossy(bytes).contains("<svg"),
        _ => anyhow::bail!("unsupported logo format '{ext}', expected png, jpg, webp, svg or ico"),
    };
    anyhow::ensure!(ok, "the file is not a valid {ext} image");
    Ok(match ext.as_str() { "jpeg" => "jpg", "png" => "png", "jpg" => "jpg", "webp" => "webp", "ico" => "ico", _ => "svg" })
}

/// Store (or remove, with None) a project's logo under <data_dir>/logos.
pub fn store_logo(state: &AppState, pid: i64, logo: Option<(&str, &[u8])>) -> anyhow::Result<()> {
    let old: Option<String> = state.db.lock().unwrap().query_row("SELECT logo_path FROM projects WHERE id = ?1", [pid], |r| r.get(0))?;
    let new_path = match logo {
        Some((name, bytes)) => {
            let ext = logo_ext(name, bytes)?;
            let dir = state.data_dir.join("logos");
            std::fs::create_dir_all(&dir)?;
            let p = dir.join(format!("{pid}-{}.{ext}", chrono::Utc::now().timestamp_millis()));
            std::fs::write(&p, bytes)?;
            Some(p.to_string_lossy().to_string())
        }
        None => None,
    };
    state.db.lock().unwrap().execute("UPDATE projects SET logo_path = ?1 WHERE id = ?2", (&new_path, pid))?;
    if let Some(o) = old {
        let _ = std::fs::remove_file(o);
    }
    Ok(())
}

pub fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// Execute a tool. Errors become tool errors for the caller, never panics.
pub fn call(state: &AppState, name: &str, args: &Value) -> anyhow::Result<Vec<Block>> {
    let changed = || state.emit_changed();
    match name {
        "list_projects" => {
            let conn = state.db.lock().unwrap();
            let rows = db::query(&conn, "SELECT p.id, p.name, p.path, p.status, p.description, p.last_activity,
                (SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.status NOT IN ('done','wontfix')) AS open_items,
                (SELECT count(*) FROM sessions s WHERE s.project_id = p.id AND s.state != 'ended') AS active_sessions
                FROM projects p ORDER BY p.last_activity DESC", &[])?;
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "get_project_context" => {
            let conn = state.db.lock().unwrap();
            let id = db::find_project(&conn, args.get("project").unwrap_or(&Value::Null))?;
            let project = db::query_one(&conn, "SELECT * FROM projects WHERE id = ?1", &[&id])?;
            let items = db::query(&conn, "SELECT id, kind, title, body, status, priority, labels, due_date, plan IS NOT NULL AS has_plan, updated_at FROM items
                WHERE project_id = ?1 AND status NOT IN ('done','wontfix') ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, updated_at DESC", &[&id])?;
            let sessions = db::query(&conn, "SELECT id, branch, state, task, summary, started_at, ended_at FROM sessions
                WHERE project_id = ?1 ORDER BY started_at DESC LIMIT 10", &[&id])?;
            Ok(vec![Block::Text(pretty(&json!({"project": project, "open_items": items, "recent_sessions": sessions})))])
        }
        "report_task" => {
            let sid = str_arg(args, "session_id").ok_or_else(|| anyhow::anyhow!("missing session_id"))?;
            let task = str_arg(args, "task").ok_or_else(|| anyhow::anyhow!("missing task"))?;
            let estimate = match (args["minutes_min"].as_i64(), args["minutes_max"].as_i64()) {
                (Some(a), Some(b)) if 1 <= a && a <= b => Some((a, b)),
                (None, None) => None,
                _ => anyhow::bail!("send both minutes_min and minutes_max, with 1 <= minutes_min <= minutes_max"),
            };
            let conn = state.db.lock().unwrap();
            let project: i64 = conn
                .query_row("SELECT project_id FROM sessions WHERE id = ?1", [sid], |r| r.get(0))
                .map_err(|_| anyhow::anyhow!("unknown session_id {sid}"))?;
            set_task(&conn, sid, task, estimate)?;
            db::log_event(&conn, Some(sid), Some(project), "task", task)?;
            drop(conn);
            changed();
            Ok(vec![Block::Text("ok".into())])
        }
        "add_item" => {
            let kind = str_arg(args, "kind").unwrap_or("task");
            let title = str_arg(args, "title").ok_or_else(|| anyhow::anyhow!("missing title"))?;
            let priority = str_arg(args, "priority").unwrap_or("medium");
            let status = str_arg(args, "status").unwrap_or("todo");
            check_enum(Some(kind), KINDS, "kind")?;
            check_enum(Some(priority), PRIORITIES, "priority")?;
            check_enum(Some(status), STATUSES, "status")?;
            let conn = state.db.lock().unwrap();
            let pid = db::find_project(&conn, args.get("project").unwrap_or(&Value::Null))?;
            let labels = labels_arg(args).unwrap_or_else(|| "[]".into());
            let due = due_arg(args)?.flatten();
            conn.execute("INSERT INTO items (project_id, kind, title, body, status, priority, labels, due_date, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
                (pid, kind, title, str_arg(args, "body").unwrap_or(""), status, priority, labels, due, db::now()))?;
            let id = conn.last_insert_rowid();
            db::log_event(&conn, None, Some(pid), "item_added", &format!("#{id} {kind}: {title}"))?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("created item #{id}"))])
        }
        "update_item" => {
            let id = int_arg(args, "id")?;
            check_enum(str_arg(args, "status"), STATUSES, "status")?;
            check_enum(str_arg(args, "priority"), PRIORITIES, "priority")?;
            check_enum(str_arg(args, "kind"), KINDS, "kind")?;
            let conn = state.db.lock().unwrap();
            // project_id is NULL for global inbox notes: the outer Option says whether the item exists
            let exists: Option<Option<i64>> = conn.query_row("SELECT project_id FROM items WHERE id = ?1", [id], |r| r.get(0)).ok();
            let pid = exists.ok_or_else(|| anyhow::anyhow!("unknown item #{id}"))?;
            for field in ["status", "priority", "kind", "title"] {
                if let Some(v) = str_arg(args, field) {
                    conn.execute(&format!("UPDATE items SET {field} = ?1 WHERE id = ?2"), (v, id))?;
                }
            }
            if let Some(v) = args.get("body").and_then(|v| v.as_str()) {
                conn.execute("UPDATE items SET body = ?1 WHERE id = ?2", (v, id))?;
            }
            if let Some(v) = labels_arg(args) {
                conn.execute("UPDATE items SET labels = ?1 WHERE id = ?2", (v, id))?;
            }
            if let Some(v) = due_arg(args)? {
                conn.execute("UPDATE items SET due_date = ?1 WHERE id = ?2", (v, id))?;
            }
            let mut target = pid;
            if let Some(p) = args.get("project").filter(|v| !v.is_null()) {
                target = Some(db::find_project(&conn, p)?);
                conn.execute("UPDATE items SET project_id = ?1 WHERE id = ?2", (target, id))?;
            }
            conn.execute("UPDATE items SET updated_at = ?1 WHERE id = ?2", (db::now(), id))?;
            db::log_event(&conn, None, target, "item_updated", &format!("#{id} {}", str_arg(args, "status").unwrap_or("")))?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("updated item #{id}"))])
        }
        "get_item" => {
            let id = int_arg(args, "id")?;
            let item = {
                let conn = state.db.lock().unwrap();
                db::query_one(&conn, "SELECT i.*, p.name AS project_name FROM items i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id = ?1", &[&id])?
            }
            .ok_or_else(|| anyhow::anyhow!("unknown item #{id}"))?;
            let mut item = item;
            item["comments"] = json!(db::query(&state.db.lock().unwrap(), "SELECT id, author, body, at FROM comments WHERE item_id = ?1 ORDER BY id", &[&id])?);
            let mut out = vec![Block::Text(pretty(&item))];
            attachments_blocks(state, id, &mut out, &mut 5)?;
            Ok(out)
        }
        "set_plan" => {
            let id = int_arg(args, "item_id")?;
            let plan = str_arg(args, "plan").ok_or_else(|| anyhow::anyhow!("missing plan"))?;
            let conn = state.db.lock().unwrap();
            let n = conn.execute("UPDATE items SET plan = ?1, updated_at = ?2 WHERE id = ?3", (plan, db::now(), id))?;
            anyhow::ensure!(n == 1, "unknown item #{id}");
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("plan saved on item #{id}"))])
        }
        "get_inbox" => {
            let rows = {
                let conn = state.db.lock().unwrap();
                match args.get("project").filter(|v| !v.is_null()) {
                    Some(p) => {
                        let pid = db::find_project(&conn, p)?;
                        db::query(&conn, "SELECT i.id, i.project_id, p.name AS project_name, i.title, i.body, i.created_at FROM items i LEFT JOIN projects p ON p.id = i.project_id WHERE i.status = 'inbox' AND i.project_id = ?1 ORDER BY i.created_at", &[&pid])?
                    }
                    None => db::query(&conn, "SELECT i.id, i.project_id, p.name AS project_name, i.title, i.body, i.created_at FROM items i LEFT JOIN projects p ON p.id = i.project_id WHERE i.status = 'inbox' ORDER BY i.created_at", &[])?,
                }
            };
            let mut out = vec![Block::Text(pretty(&json!(rows)))];
            let mut budget = 8;
            for r in &rows {
                attachments_blocks(state, r["id"].as_i64().unwrap_or(0), &mut out, &mut budget)?;
            }
            Ok(out)
        }
        "list_items" => {
            let conn = state.db.lock().unwrap();
            let pid = match args.get("project").filter(|v| !v.is_null()) { Some(p) => Some(db::find_project(&conn, p)?), None => None };
            let status = str_arg(args, "status");
            check_enum(status, STATUSES, "status")?;
            let label = str_arg(args, "label").map(|l| format!("%\"{}\"%", l.to_lowercase()));
            let q = str_arg(args, "query").map(|q| format!("%{q}%"));
            let limit = args.get("limit").and_then(|v| v.as_i64()).unwrap_or(50).clamp(1, 200);
            let rows = db::query(&conn, "SELECT i.id, i.project_id, p.name AS project_name, i.kind, i.title, i.status, i.priority, i.labels, i.due_date, i.claimed_by, i.updated_at
                FROM items i LEFT JOIN projects p ON p.id = i.project_id
                WHERE (?1 IS NULL OR i.project_id = ?1) AND (?2 IS NULL OR i.status = ?2) AND (?3 IS NULL OR i.labels LIKE ?3)
                  AND (?4 IS NULL OR i.title LIKE ?4 OR i.body LIKE ?4)
                ORDER BY i.updated_at DESC LIMIT ?5", &[&pid, &status, &label, &q, &limit])?;
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "list_labels" => {
            let conn = state.db.lock().unwrap();
            let pid = match args.get("project").filter(|v| !v.is_null()) { Some(p) => Some(db::find_project(&conn, p)?), None => None };
            let rows = db::query(&conn, "SELECT j.value AS label, count(*) AS items FROM items i, json_each(i.labels) j
                WHERE ?1 IS NULL OR i.project_id = ?1 GROUP BY j.value ORDER BY items DESC, label", &[&pid])?;
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "list_events" => {
            let conn = state.db.lock().unwrap();
            let pid = match args.get("project").filter(|v| !v.is_null()) { Some(p) => Some(db::find_project(&conn, p)?), None => None };
            let kinds = args.get("kinds").and_then(|v| v.as_array()).map(|a| json!(a).to_string());
            let sid = str_arg(args, "session_id");
            let since = str_arg(args, "since");
            let until = str_arg(args, "until");
            let q = str_arg(args, "query").map(|q| format!("%{q}%"));
            let limit = args.get("limit").and_then(|v| v.as_i64()).unwrap_or(100).clamp(1, 2000);
            // dates compare as ISO text; datetime() normalizes a bare date or an offset to UTC like stored values
            let rows = db::query(&conn, "SELECT e.id, e.at, e.kind, e.detail, e.session_id, e.project_id, p.name AS project_name
                FROM events e LEFT JOIN projects p ON p.id = e.project_id
                WHERE (?1 IS NULL OR e.project_id = ?1) AND (?2 IS NULL OR e.kind IN (SELECT value FROM json_each(?2)))
                  AND (?3 IS NULL OR e.session_id = ?3) AND (?4 IS NULL OR datetime(e.at) >= datetime(?4)) AND (?5 IS NULL OR datetime(e.at) < datetime(?5))
                  AND (?6 IS NULL OR e.detail LIKE ?6)
                ORDER BY e.id DESC LIMIT ?7", &[&pid, &kinds, &sid, &since, &until, &q, &limit])?;
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "list_sessions" => {
            let state_arg = str_arg(args, "state").unwrap_or("active");
            check_enum(Some(state_arg), SESSION_STATES, "state")?;
            let conn = state.db.lock().unwrap();
            let pid = match args.get("project").filter(|v| !v.is_null()) { Some(p) => Some(db::find_project(&conn, p)?), None => None };
            let limit = args.get("limit").and_then(|v| v.as_i64()).unwrap_or(30).clamp(1, 200);
            let rows = db::query(&conn, "SELECT s.id, s.project_id, p.name AS project_name, s.cwd, s.branch, s.state, s.task, s.started_at, s.last_event_at, s.ended_at,
                (SELECT json_group_array(json_object('id', i.id, 'title', i.title)) FROM items i WHERE i.claimed_by = s.id) AS claimed_items
                FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
                WHERE (?1 IS NULL OR s.project_id = ?1) AND (CASE ?2 WHEN 'active' THEN s.state != 'ended' ELSE s.state = ?2 END)
                ORDER BY s.last_event_at DESC LIMIT ?3", &[&pid, &state_arg, &limit])?;
            let rows: Vec<Value> = rows.into_iter().map(|mut r| {
                r["claimed_items"] = r["claimed_items"].as_str().and_then(|j| serde_json::from_str(j).ok()).unwrap_or(json!([]));
                r
            }).collect();
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "claim_item" => {
            let id = int_arg(args, "item_id")?;
            let sid = str_arg(args, "session_id").ok_or_else(|| anyhow::anyhow!("missing session_id"))?;
            let flag = |k: &str| args.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
            let conn = state.db.lock().unwrap();
            let (pid, holder): (Option<i64>, Option<String>) = conn
                .query_row("SELECT project_id, claimed_by FROM items WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|_| anyhow::anyhow!("unknown item #{id}"))?;
            if flag("release") {
                anyhow::ensure!(holder.as_deref() == Some(sid) || flag("force"), "item #{id} is not claimed by this session");
                conn.execute("UPDATE items SET claimed_by = NULL, updated_at = ?1 WHERE id = ?2", (db::now(), id))?;
                db::log_event(&conn, Some(sid), pid, "item_released", &format!("#{id}"))?;
            } else {
                anyhow::ensure!(conn.query_row("SELECT 1 FROM sessions WHERE id = ?1", [sid], |_| Ok(())).is_ok(), "unknown session_id {sid}");
                if let Some(h) = holder.as_deref().filter(|h| *h != sid) {
                    // a claim by an ended session no longer blocks anyone
                    let live = conn.query_row("SELECT state != 'ended' FROM sessions WHERE id = ?1", [h], |r| r.get::<_, bool>(0)).unwrap_or(false);
                    anyhow::ensure!(!live || flag("force"), "item #{id} is already claimed by live session {h}");
                }
                conn.execute("UPDATE items SET claimed_by = ?1, status = CASE WHEN status IN ('inbox','todo') THEN 'doing' ELSE status END, updated_at = ?2 WHERE id = ?3", (sid, db::now(), id))?;
                db::log_event(&conn, Some(sid), pid, "item_claimed", &format!("#{id}"))?;
            }
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("item #{id} {}", if flag("release") { "released" } else { "claimed" }))])
        }
        "notify_user" => {
            let message = str_arg(args, "message").ok_or_else(|| anyhow::anyhow!("missing message"))?;
            let message: String = message.chars().take(500).collect();
            let sid = str_arg(args, "session_id");
            let conn = state.db.lock().unwrap();
            let pid = match args.get("project").filter(|v| !v.is_null()) {
                Some(p) => Some(db::find_project(&conn, p)?),
                None => sid.and_then(|s| conn.query_row("SELECT project_id FROM sessions WHERE id = ?1", [s], |r| r.get(0)).ok()),
            };
            db::log_event(&conn, sid, pid, "agent_message", &message)?;
            drop(conn);
            changed();
            Ok(vec![Block::Text("sent".into())])
        }
        "add_comment" => {
            let id = int_arg(args, "item_id")?;
            let body = str_arg(args, "body").ok_or_else(|| anyhow::anyhow!("missing body"))?;
            let author = str_arg(args, "author").unwrap_or("agent");
            let conn = state.db.lock().unwrap();
            let pid: Option<i64> = conn.query_row("SELECT project_id FROM items WHERE id = ?1", [id], |r| r.get(0)).map_err(|_| anyhow::anyhow!("unknown item #{id}"))?;
            conn.execute("INSERT INTO comments (item_id, author, body, at) VALUES (?1,?2,?3,?4)", (id, author, body, db::now()))?;
            conn.execute("UPDATE items SET updated_at = ?1 WHERE id = ?2", (db::now(), id))?;
            db::log_event(&conn, None, pid, "item_commented", &format!("#{id} {author}"))?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("comment added on item #{id}"))])
        }
        "delete_item" => {
            let id = int_arg(args, "id")?;
            let files = {
                let conn = state.db.lock().unwrap();
                let (pid, title): (Option<i64>, String) = conn
                    .query_row("SELECT project_id, title FROM items WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map_err(|_| anyhow::anyhow!("unknown item #{id}"))?;
                let files = db::query(&conn, "SELECT path FROM attachments WHERE item_id = ?1", &[&id])?;
                conn.execute("DELETE FROM items WHERE id = ?1", [id])?;
                db::log_event(&conn, None, pid, "item_deleted", &format!("#{id} {title}"))?;
                files
            };
            for f in files {
                let _ = std::fs::remove_file(f["path"].as_str().unwrap_or(""));
            }
            changed();
            Ok(vec![Block::Text(format!("deleted item #{id}"))])
        }
        "get_project_health" => {
            let conn = state.db.lock().unwrap();
            let id = db::find_project(&conn, args.get("project").unwrap_or(&Value::Null))?;
            let mut p = db::query_one(&conn, "SELECT id, name, path, status, last_activity, health FROM projects WHERE id = ?1", &[&id])?.unwrap_or_default();
            p["health"] = p["health"].as_str().and_then(|h| serde_json::from_str(h).ok()).unwrap_or(Value::Null);
            Ok(vec![Block::Text(pretty(&p))])
        }
        "update_project" => {
            check_enum(str_arg(args, "status"), PROJECT_STATUSES, "status")?;
            let conn = state.db.lock().unwrap();
            let id = db::find_project(&conn, args.get("project").unwrap_or(&Value::Null))?;
            let mut changed_fields = vec![];
            for field in ["name", "status"] {
                if let Some(v) = str_arg(args, field) {
                    conn.execute(&format!("UPDATE projects SET {field} = ?1 WHERE id = ?2"), (v, id))?;
                    changed_fields.push(field);
                }
            }
            // these may be cleared with an empty string
            for field in ["description", "repo_url", "lidspace_url"] {
                if let Some(v) = args.get(field).and_then(|v| v.as_str()) {
                    let v = v.trim();
                    conn.execute(&format!("UPDATE projects SET {field} = ?1 WHERE id = ?2"), (Some(v).filter(|v| !v.is_empty()), id))?;
                    changed_fields.push(field);
                }
            }
            anyhow::ensure!(!changed_fields.is_empty(), "nothing to update");
            db::log_event(&conn, None, Some(id), "project_updated", &changed_fields.join(", "))?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("project #{id} updated"))])
        }
        "set_project_logo" => {
            let pid = db::find_project(&state.db.lock().unwrap(), args.get("project").unwrap_or(&Value::Null))?;
            let path = args.get("path").and_then(|v| v.as_str()).map(str::trim);
            let color = args.get("color").and_then(|v| v.as_str()).map(str::trim);
            anyhow::ensure!(path.is_some() || color.is_some(), "give a path or a color");
            if let Some(c) = color {
                anyhow::ensure!(c.is_empty() || valid_color(c), "invalid color '{c}', expected #rrggbb");
            }
            match path {
                Some("") => store_logo(state, pid, None)?,
                Some(p) => {
                    let file = if p.starts_with('/') { state.win_path(p) } else { p.to_string() };
                    let meta = std::fs::metadata(&file).map_err(|e| anyhow::anyhow!("cannot read {p}: {e}"))?;
                    anyhow::ensure!(meta.is_file() && meta.len() as usize <= MAX_LOGO, "{p} is not a file of 2 MB or less");
                    store_logo(state, pid, Some((p, &std::fs::read(&file)?)))?;
                }
                None => {}
            }
            let conn = state.db.lock().unwrap();
            if let Some(c) = color {
                conn.execute("UPDATE projects SET color = ?1 WHERE id = ?2", (Some(c).filter(|c| !c.is_empty()), pid))?;
            }
            db::log_event(&conn, None, Some(pid), "project_updated", "logo")?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("project #{pid} logo updated"))])
        }
        "list_recaps" => {
            let conn = state.db.lock().unwrap();
            let period = str_arg(args, "period");
            let limit = args.get("limit").and_then(|v| v.as_i64()).unwrap_or(3).clamp(1, 30);
            let rows = db::query(&conn, "SELECT id, period, content, at FROM recaps WHERE ?1 IS NULL OR period = ?1 ORDER BY id DESC LIMIT ?2", &[&period, &limit])?;
            Ok(vec![Block::Text(pretty(&json!(rows)))])
        }
        "register_project" => {
            let name = str_arg(args, "name").ok_or_else(|| anyhow::anyhow!("missing name"))?;
            let path = str_arg(args, "path").ok_or_else(|| anyhow::anyhow!("missing path"))?;
            anyhow::ensure!(path.starts_with('/'), "path must be an absolute WSL path");
            let conn = state.db.lock().unwrap();
            let id = db::ensure_project(&conn, path.trim_end_matches('/'), name)?;
            for field in ["repo_url", "lidspace_url", "description"] {
                if let Some(v) = str_arg(args, field) {
                    conn.execute(&format!("UPDATE projects SET {field} = ?1 WHERE id = ?2"), (v, id))?;
                }
            }
            conn.execute("UPDATE projects SET name = ?1 WHERE id = ?2", (name, id))?;
            db::log_event(&conn, None, Some(id), "project_registered", name)?;
            drop(conn);
            changed();
            Ok(vec![Block::Text(format!("project #{id} registered"))])
        }
        _ => anyhow::bail!("unknown tool {name}"),
    }
}

#[cfg(test)]
mod tests {
    use super::{db, set_task};
    use serde_json::json;

    #[test]
    fn normalizes_labels_and_due_dates() {
        assert_eq!(super::labels_arg(&json!({"labels": [" UI ", "ui", "", "Back end"]})).unwrap(), r#"["ui","back end"]"#);
        assert!(super::labels_arg(&json!({})).is_none());
        assert_eq!(super::due_arg(&json!({"due_date": "2026-12-31"})).unwrap(), Some(Some("2026-12-31".into())));
        assert_eq!(super::due_arg(&json!({"due_date": ""})).unwrap(), Some(None));
        assert!(super::due_arg(&json!({"due_date": "31/12"})).is_err());
    }

    #[test]
    fn counts_the_time_worked_on_a_task() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        c.execute_batch("INSERT INTO projects (id, name, path, created_at) VALUES (1,'P','/p','x');
            INSERT INTO sessions (id, project_id, cwd, state, started_at, last_event_at) VALUES ('s', 1, '/p', 'working', 'x', 'x')").unwrap();
        let get = || c.query_row("SELECT worked_s, est_min, est_max FROM sessions", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?))).unwrap();
        // the current state has lasted 60 s, then changes
        let after_a_minute = |state: &str| {
            c.execute("UPDATE sessions SET state_since = state_since - 60", []).unwrap();
            c.execute("UPDATE sessions SET state = ?1", [state]).unwrap();
        };
        set_task(&c, "s", "a", Some((5, 10))).unwrap();
        after_a_minute("waiting");
        after_a_minute("working"); // waiting for the developer does not count
        after_a_minute("background");
        after_a_minute("idle");
        let (worked, min, max) = get();
        assert!((180..=182).contains(&worked), "{worked}");
        assert_eq!((min, max), (Some(5), Some(10)));
        set_task(&c, "s", "a", Some((8, 12))).unwrap();
        assert_eq!(get(), (worked, Some(8), Some(12)));
        set_task(&c, "s", "a", None).unwrap();
        assert_eq!(get(), (worked, Some(8), Some(12)));
        set_task(&c, "s", "b", None).unwrap();
        assert_eq!(get(), (0, None, None));
    }

    #[test]
    fn checks_logos_and_colors() {
        assert_eq!(super::logo_ext("a/icon.PNG", b"\x89PNG\r\n").unwrap(), "png");
        assert_eq!(super::logo_ext("logo.svg", b"<?xml?><svg xmlns='x'/>").unwrap(), "svg");
        assert!(super::logo_ext("fake.png", b"<svg/>").is_err());
        assert!(super::logo_ext("x.exe", b"MZ").is_err());
        assert!(super::logo_ext("big.png", &vec![0u8; 3 * 1024 * 1024]).is_err());
        assert!(super::valid_color("#7c5cFF") && !super::valid_color("red") && !super::valid_color("#12345"));
    }
}
