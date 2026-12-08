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
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recaps (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL,
  content TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  day TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0
);
"#;

pub fn open(path: &std::path::Path) -> anyhow::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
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

pub fn add_usage(conn: &Connection, input: u64, output: u64) -> anyhow::Result<()> {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    conn.execute(
        "INSERT INTO usage (day, input_tokens, output_tokens) VALUES (?1, ?2, ?3)
         ON CONFLICT(day) DO UPDATE SET input_tokens = input_tokens + ?2, output_tokens = output_tokens + ?3",
        (day, input as i64, output as i64),
    )?;
    Ok(())
}

pub fn usage_today(conn: &Connection) -> u64 {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    conn.query_row("SELECT input_tokens + output_tokens FROM usage WHERE day = ?1", [day], |r| r.get::<_, i64>(0))
        .map(|v| v as u64)
        .unwrap_or(0)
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
        add_usage(&c, 10, 5).unwrap();
        add_usage(&c, 1, 1).unwrap();
        assert_eq!(usage_today(&c), 17);
    }
}
