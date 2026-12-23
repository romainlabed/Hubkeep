use rusqlite::{params_from_iter, types::ValueRef, Connection, ToSql};
use serde_json::{json, Map, Value};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  repo_url TEXT,
  lidspace_url TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  last_activity TEXT,
  health TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  branch TEXT,
  state TEXT NOT NULL,
  task TEXT,
  last_prompt TEXT,
  summary TEXT,
  transcript_path TEXT,
  started_at TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  session_id TEXT,
  project_id INTEGER,
  kind TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_hours (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  model TEXT NOT NULL,
  cost REAL NOT NULL,
  sub_cost REAL NOT NULL,
  saved REAL NOT NULL,
  unpriced INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  output INTEGER NOT NULL,
  thinking INTEGER NOT NULL,
  work_ms INTEGER NOT NULL,
  turns INTEGER NOT NULL,
  PRIMARY KEY (session_id, day, hour, model)
);
CREATE INDEX IF NOT EXISTS session_hours_day ON session_hours(day);
CREATE TABLE IF NOT EXISTS session_tools (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  tool TEXT NOT NULL,
  uses INTEGER NOT NULL,
  PRIMARY KEY (session_id, day, tool)
);
CREATE INDEX IF NOT EXISTS events_project ON events(project_id, at);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'medium',
  plan TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_copies (
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  PRIMARY KEY (name, source, target)
);
CREATE TABLE IF NOT EXISTS recaps (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL,
  content TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_runs (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  parent_item INTEGER,
  kind TEXT NOT NULL,
  prompt TEXT,
  state TEXT NOT NULL,
  step TEXT,
  result TEXT,
  error TEXT,
  before TEXT,
  after TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS assistant_runs_item ON assistant_runs(item_id);
-- deleted by the developer: hooks and the import must not bring them back
CREATE TABLE IF NOT EXISTS removed_projects (path TEXT PRIMARY KEY, at TEXT NOT NULL);
"#;

pub fn open(path: &std::path::Path) -> anyhow::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn migrate(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(crate::convo::SCHEMA)?;
    conn.execute_batch(crate::workspace::SCHEMA)?;
    // columns added after the first release: ALTER fails when they already exist, which is fine
    for sql in ["ALTER TABLE items ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'", "ALTER TABLE items ADD COLUMN due_date TEXT", "ALTER TABLE items ADD COLUMN claimed_by TEXT",
        "ALTER TABLE projects ADD COLUMN logo_path TEXT", "ALTER TABLE projects ADD COLUMN color TEXT",
        "ALTER TABLE sessions ADD COLUMN pid INTEGER", "ALTER TABLE sessions ADD COLUMN message TEXT", "ALTER TABLE sessions ADD COLUMN background TEXT",
        "ALTER TABLE sessions ADD COLUMN context_window INTEGER", "ALTER TABLE sessions ADD COLUMN counted_at TEXT",
        "ALTER TABLE sessions ADD COLUMN est_min INTEGER", "ALTER TABLE sessions ADD COLUMN est_max INTEGER",
        "ALTER TABLE sessions ADD COLUMN worked_s INTEGER NOT NULL DEFAULT 0", "ALTER TABLE sessions ADD COLUMN state_since INTEGER",
        "ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude'", "ALTER TABLE agent_info ADD COLUMN defaults TEXT",
        "ALTER TABLE conversations ADD COLUMN role TEXT NOT NULL DEFAULT ''", "ALTER TABLE conversations ADD COLUMN parent INTEGER",
        "ALTER TABLE projects ADD COLUMN mcp_off TEXT", "ALTER TABLE projects ADD COLUMN grp TEXT", "ALTER TABLE conversations ADD COLUMN mcp TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE conversations ADD COLUMN report INTEGER NOT NULL DEFAULT 0"] { // 1: its orchestrator is owed a report
        let _ = conn.execute(sql, []);
    }
    // time worked on the current task; a trigger because the state changes in many places
    conn.execute_batch("CREATE TRIGGER IF NOT EXISTS sessions_worked AFTER UPDATE OF state ON sessions WHEN old.state != new.state BEGIN
        UPDATE sessions SET state_since = unixepoch(),
          worked_s = worked_s + CASE WHEN old.state IN ('working','background') THEN max(0, unixepoch() - coalesce(old.state_since, unixepoch())) ELSE 0 END
        WHERE id = new.id; END;")?;
    Ok(())
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn to_json(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
        ValueRef::Blob(_) => Value::Null,
    }
}

/// Run a SELECT and return rows as JSON objects keyed by column name.
pub fn query(conn: &Connection, sql: &str, params: &[&dyn ToSql]) -> anyhow::Result<Vec<Value>> {
    let mut stmt = conn.prepare(sql)?;
    let cols: Vec<String> = stmt.column_names().map(|c| c.to_string()).collect();
    let rows = stmt.query_map(params_from_iter(params.iter()), |row| {
        let mut m = Map::new();
        for (i, c) in cols.iter().enumerate() {
            m.insert(c.clone(), to_json(row.get_ref(i)?));
        }
        Ok(Value::Object(m))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn query_one(conn: &Connection, sql: &str, params: &[&dyn ToSql]) -> anyhow::Result<Option<Value>> {
    Ok(query(conn, sql, params)?.into_iter().next())
}

/// Find or create the project for a main-checkout path.
pub fn ensure_project(conn: &Connection, path: &str, name: &str) -> anyhow::Result<i64> {
    if let Some(id) = conn
        .query_row("SELECT id FROM projects WHERE path = ?1", [path], |r| r.get(0))
        .ok()
    {
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO projects (name, path, created_at, last_activity) VALUES (?1, ?2, ?3, ?3)",
        (name, path, now()),
    )?;
    Ok(conn.last_insert_rowid())
}

/// Erase a project and everything about it, and remember its path. Its folder is not touched.
pub fn remove_project(conn: &Connection, id: i64) -> anyhow::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("INSERT OR REPLACE INTO removed_projects (path, at) SELECT path, ?1 FROM projects WHERE id = ?2", (now(), id))?;
    tx.execute("DELETE FROM events WHERE project_id = ?1", [id])?;
    // ids are used again: these links must not go to the next project
    tx.execute("DELETE FROM skill_copies WHERE source = ?1 OR target = ?1", [id.to_string()])?;
    tx.execute("DELETE FROM projects WHERE id = ?1", [id])?;
    Ok(tx.commit()?)
}

pub fn is_removed(conn: &Connection, path: &str) -> bool {
    conn.query_row("SELECT 1 FROM removed_projects WHERE path = ?1", [path], |_| Ok(())).is_ok()
}

/// The developer adds the path again.
pub fn restore_path(conn: &Connection, path: &str) -> anyhow::Result<()> {
    conn.execute("DELETE FROM removed_projects WHERE path = ?1", [path])?;
    Ok(())
}

/// Resolve a project reference from a tool call: numeric id or case-insensitive name.
pub fn find_project(conn: &Connection, reference: &Value) -> anyhow::Result<i64> {
    let found: Option<i64> = match reference {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => match s.parse::<i64>() {
            Ok(id) => Some(id),
            Err(_) => conn
                .query_row("SELECT id FROM projects WHERE lower(name) = lower(?1) ORDER BY last_activity DESC", [s], |r| r.get(0))
                .ok(),
        },
        _ => None,
    };
    let id = found.ok_or_else(|| anyhow::anyhow!("unknown project: {reference}"))?;
    conn.query_row("SELECT id FROM projects WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|_| anyhow::anyhow!("unknown project: {reference}"))
}

pub fn log_event(conn: &Connection, session: Option<&str>, project: Option<i64>, kind: &str, detail: &str) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO events (session_id, project_id, kind, detail, at) VALUES (?1, ?2, ?3, ?4, ?5)",
        (session, project, kind, detail, now()),
    )?;
    if let Some(p) = project {
        conn.execute("UPDATE projects SET last_activity = ?1 WHERE id = ?2", (now(), p))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_lifecycle() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA).unwrap();
        let a = ensure_project(&c, "/p/App", "App").unwrap();
        assert_eq!(ensure_project(&c, "/p/App", "App").unwrap(), a);
        assert_eq!(find_project(&c, &json!("app")).unwrap(), a);
        assert_eq!(find_project(&c, &json!(a)).unwrap(), a);
        assert!(find_project(&c, &json!("nope")).is_err());
        assert!(find_project(&c, &json!(999)).is_err());
        let rows = query(&c, "SELECT name, id FROM projects", &[]).unwrap();
        assert_eq!(rows[0]["name"], "App");
    }

    #[test]
    fn a_removed_project_is_erased_and_remembered() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        migrate(&c).unwrap();
        let p = ensure_project(&c, "/p/App", "App").unwrap();
        c.execute("INSERT INTO items (project_id, kind, title, created_at, updated_at) VALUES (?1,'bug','x','t','t')", [p]).unwrap();
        c.execute("INSERT INTO sessions (id, project_id, cwd, state, started_at, last_event_at) VALUES ('a',?1,'/p/App','ended','t','t')", [p]).unwrap();
        c.execute("INSERT INTO conversations (project_id, agent, title, cwd, mode, created_at, updated_at) VALUES (?1,'claude','t','/p/App','ask','t','t')", [p]).unwrap();
        c.execute("INSERT INTO events (project_id, kind, at) VALUES (?1,'task','t')", [p]).unwrap();
        remove_project(&c, p).unwrap();
        for table in ["projects", "items", "sessions", "conversations", "events"] {
            assert!(query(&c, &format!("SELECT * FROM {table}"), &[]).unwrap().is_empty(), "{table}");
        }
        assert!(is_removed(&c, "/p/App"));
        restore_path(&c, "/p/App").unwrap();
        assert!(!is_removed(&c, "/p/App"));
    }

    #[test]
    fn labels_and_event_filters() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        migrate(&c).unwrap(); // idempotent
        let p = ensure_project(&c, "/p/App", "App").unwrap();
        c.execute("INSERT INTO items (project_id, kind, title, labels, created_at, updated_at) VALUES (?1,'bug','x','[\"ui\",\"v2\"]','t','t')", [p]).unwrap();
        c.execute("INSERT INTO items (project_id, kind, title, created_at, updated_at) VALUES (?1,'bug','y','t','t')", [p]).unwrap();
        let labels = query(&c, "SELECT j.value AS label, count(*) AS items FROM items i, json_each(i.labels) j GROUP BY j.value ORDER BY label", &[]).unwrap();
        assert_eq!(labels.len(), 2);
        assert_eq!(labels[0]["label"], "ui");
        c.execute("INSERT INTO events (project_id, kind, at) VALUES (?1,'waiting','2026-12-10T10:00:00Z'), (?1,'task','2026-12-12T10:00:00Z')", [p]).unwrap();
        let kinds = json!(["waiting"]).to_string();
        let since = "2026-12-01";
        let rows = query(&c, "SELECT kind FROM events WHERE kind IN (SELECT value FROM json_each(?1)) AND datetime(at) >= datetime(?2)", &[&kinds, &since]).unwrap();
        assert_eq!(rows.len(), 1);
        let until = "2026-12-11";
        let rows = query(&c, "SELECT kind FROM events WHERE datetime(at) < datetime(?1)", &[&until]).unwrap();
        assert_eq!(rows[0]["kind"], "waiting");
    }

    #[test]
    fn sessions_claims_and_comments() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        let p = ensure_project(&c, "/p/App", "App").unwrap();
        c.execute("INSERT INTO sessions (id, project_id, cwd, state, started_at, last_event_at) VALUES ('a',?1,'/p/App','working','t','t'), ('b',?1,'/p/App','ended','t','t')", [p]).unwrap();
        c.execute("INSERT INTO items (project_id, kind, title, claimed_by, created_at, updated_at) VALUES (?1,'bug','x','a','t','t')", [p]).unwrap();
        let sql = "SELECT s.id, (SELECT json_group_array(json_object('id', i.id, 'title', i.title)) FROM items i WHERE i.claimed_by = s.id) AS claimed
            FROM sessions s WHERE CASE ?1 WHEN 'active' THEN s.state != 'ended' ELSE s.state = ?1 END";
        let active = query(&c, sql, &[&"active"]).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0]["claimed"], r#"[{"id":1,"title":"x"}]"#);
        assert_eq!(query(&c, sql, &[&"ended"]).unwrap()[0]["claimed"], "[]");
        c.execute("INSERT INTO comments (item_id, author, body, at) VALUES (1,'agent','hi','t')", []).unwrap();
        c.execute("DELETE FROM items WHERE id = 1", []).unwrap();
        assert!(query(&c, "SELECT * FROM comments", &[]).unwrap().is_empty(), "comments go with their item");
    }
}
