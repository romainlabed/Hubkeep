//! Tools shared by the MCP server and the built-in assistant. One implementation, two transports.
use crate::{db, AppState};
use serde_json::{json, Value};

pub const KINDS: &[&str] = &["idea", "bug", "improvement", "task", "note"];
pub const STATUSES: &[&str] = &["inbox", "todo", "doing", "done", "wontfix"];
pub const PRIORITIES: &[&str] = &["low", "medium", "high"];

/// A tool result in a transport-neutral form.
pub enum Block {
    Text(String),
    /// Images stay on disk; each transport reads the file when it serializes.
    Image { mime: String, path: String },
}

fn project_ref() -> Value {
    json!({"type": ["integer", "string"], "description": "Project id or exact project name"})
}

/// (name, description, JSON schema, available to the assistant)
pub fn definitions() -> Vec<(&'static str, &'static str, Value, bool)> {
    vec![
        ("list_projects", "List all projects registered in Hubkeep with their status, open item count and active agent count.",
            json!({"type": "object", "properties": {}}), true),
        ("get_project_context", "Get a project's details, open backlog items (ideas, bugs, improvements, tasks, inbox notes) and its recent agent sessions with summaries.",
            json!({"type": "object", "properties": {"project": project_ref()}, "required": ["project"]}), true),
        ("report_task", "Tell Hubkeep what this agent session is currently working on. Call it when you start a task and whenever the task changes. The session_id was given to you at session start.",
            json!({"type": "object", "properties": {"session_id": {"type": "string"}, "task": {"type": "string", "description": "One short sentence"}}, "required": ["session_id", "task"]}), false),
        ("add_item", "Create a backlog item for a project: an idea, bug, improvement, task or note.",
            json!({"type": "object", "properties": {
                "project": project_ref(),
                "kind": {"type": "string", "enum": KINDS},
                "title": {"type": "string"},
                "body": {"type": "string", "description": "Details in markdown"},
                "priority": {"type": "string", "enum": PRIORITIES},
                "status": {"type": "string", "enum": STATUSES}
            }, "required": ["project", "kind", "title"]}), true),
        ("update_item", "Update a backlog item: status, priority, kind, title, body or move it to another project.",
            json!({"type": "object", "properties": {
                "id": {"type": "integer"},
                "status": {"type": "string", "enum": STATUSES},
                "priority": {"type": "string", "enum": PRIORITIES},
                "kind": {"type": "string", "enum": KINDS},
                "title": {"type": "string"},
                "body": {"type": "string"},
                "project": project_ref()
            }, "required": ["id"]}), true),
        ("get_item", "Read one backlog item with its plan and attached screenshots.",
            json!({"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}), true),
        ("set_plan", "Attach or replace the mini-plan of a backlog item: ordered, concrete steps in markdown.",
            json!({"type": "object", "properties": {"item_id": {"type": "integer"}, "plan": {"type": "string"}}, "required": ["item_id", "plan"]}), true),
        ("get_inbox", "List raw inbox notes (quick captures, screenshots) not yet triaged, optionally for one project. Triage them with update_item (set kind, title, status 'todo') and set_plan.",
            json!({"type": "object", "properties": {"project": project_ref()}}), true),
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
            let items = db::query(&conn, "SELECT id, kind, title, body, status, priority, plan IS NOT NULL AS has_plan, updated_at FROM items
                WHERE project_id = ?1 AND status NOT IN ('done','wontfix') ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, updated_at DESC", &[&id])?;
            let sessions = db::query(&conn, "SELECT id, branch, state, task, summary, started_at, ended_at FROM sessions
                WHERE project_id = ?1 ORDER BY started_at DESC LIMIT 10", &[&id])?;
            Ok(vec![Block::Text(pretty(&json!({"project": project, "open_items": items, "recent_sessions": sessions})))])
        }
        "report_task" => {
            let sid = str_arg(args, "session_id").ok_or_else(|| anyhow::anyhow!("missing session_id"))?;
            let task = str_arg(args, "task").ok_or_else(|| anyhow::anyhow!("missing task"))?;
            let conn = state.db.lock().unwrap();
            let project: i64 = conn
                .query_row("SELECT project_id FROM sessions WHERE id = ?1", [sid], |r| r.get(0))
                .map_err(|_| anyhow::anyhow!("unknown session_id {sid}"))?;
            conn.execute("UPDATE sessions SET task = ?1, last_event_at = ?2 WHERE id = ?3", (task, db::now(), sid))?;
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
            conn.execute("INSERT INTO items (project_id, kind, title, body, status, priority, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?7)",
                (pid, kind, title, str_arg(args, "body").unwrap_or(""), status, priority, db::now()))?;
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
            let exists: Option<i64> = conn.query_row("SELECT project_id FROM items WHERE id = ?1", [id], |r| r.get(0)).ok();
            let pid = exists.ok_or_else(|| anyhow::anyhow!("unknown item #{id}"))?;
            for field in ["status", "priority", "kind", "title"] {
                if let Some(v) = str_arg(args, field) {
                    conn.execute(&format!("UPDATE items SET {field} = ?1 WHERE id = ?2"), (v, id))?;
                }
            }
            if let Some(v) = args.get("body").and_then(|v| v.as_str()) {
                conn.execute("UPDATE items SET body = ?1 WHERE id = ?2", (v, id))?;
            }
            let mut target = pid;
            if let Some(p) = args.get("project").filter(|v| !v.is_null()) {
                target = db::find_project(&conn, p)?;
                conn.execute("UPDATE items SET project_id = ?1 WHERE id = ?2", (target, id))?;
            }
            conn.execute("UPDATE items SET updated_at = ?1 WHERE id = ?2", (db::now(), id))?;
            db::log_event(&conn, None, Some(target), "item_updated", &format!("#{id} {}", str_arg(args, "status").unwrap_or("")))?;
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
