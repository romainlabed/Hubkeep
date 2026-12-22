//! What the assistant does on tickets: a persisted queue, handled one ticket at a time, and its history.
use crate::{assistant, db, tools, AppState, Shared};
use rusqlite::Connection;
use serde_json::{json, Value};

/// Automatic attempts per note; after that only the user starts it again.
const MAX_TRIES: i64 = 3;
const FIELDS: &str = "project_id, kind, title, body, status, priority, labels, due_date, plan";

/// Runs cut by a shutdown can no longer finish. Queued ones are kept and start again.
pub fn recover(conn: &Connection) -> anyhow::Result<()> {
    conn.execute("UPDATE assistant_runs SET state = 'failed', error = 'interrupted', ended_at = ?1 WHERE state = 'running'", [db::now()])?;
    Ok(())
}

/// Queue a run. False when the ticket already has one waiting or running.
pub fn enqueue(conn: &Connection, item_id: i64, kind: &str, prompt: Option<&str>) -> anyhow::Result<bool> {
    let n = conn.execute(
        "INSERT INTO assistant_runs (item_id, kind, prompt, state, created_at) SELECT ?1, ?2, ?3, 'queued', ?4
         WHERE NOT EXISTS (SELECT 1 FROM assistant_runs WHERE item_id = ?1 AND state IN ('queued','running'))",
        (item_id, kind, prompt, db::now()),
    )?;
    Ok(n == 1)
}

/// Queue the inbox notes. `auto` leaves out those already triaged (even without finding a project) or failed too often.
pub fn enqueue_inbox(conn: &Connection, project: Option<i64>, auto: bool) -> anyhow::Result<usize> {
    let rows = db::query(conn, "SELECT i.id FROM items i WHERE i.status = 'inbox' AND (?1 IS NULL OR i.project_id = ?1)
        AND (NOT ?2 OR ((SELECT count(*) FROM assistant_runs r WHERE r.item_id = i.id AND r.kind = 'triage' AND r.state = 'failed') < ?3
          AND NOT EXISTS (SELECT 1 FROM assistant_runs r WHERE r.item_id = i.id AND r.state IN ('done','undone'))))
        ORDER BY i.created_at", &[&project, &auto, &MAX_TRIES])?;
    let mut n = 0;
    for r in rows {
        n += enqueue(conn, r["id"].as_i64().unwrap_or(0), "triage", None)? as usize;
    }
    Ok(n)
}

/// Automatic runs need a key and tokens left today, otherwise every note would just collect failures.
fn can_run(state: &AppState) -> bool {
    let cap = state.settings().daily_token_cap;
    assistant::has_active_key(state) && (cap == 0 || db::usage_today(&state.db.lock().unwrap()) < cap)
}

/// Periodic check of the inbox.
pub fn auto_inbox(state: &AppState) {
    if can_run(state) && enqueue_inbox(&state.db.lock().unwrap(), None, true).unwrap_or(0) > 0 {
        state.runs_wake.notify_one();
    }
}

/// A note just landed in the inbox: triage it now if the user wants that.
pub fn note_arrived(state: &AppState, item_id: i64) {
    if state.settings().auto_triage && can_run(state) && enqueue(&state.db.lock().unwrap(), item_id, "triage", None).unwrap_or(false) {
        state.runs_wake.notify_one();
    }
}

/// Same, for a note created through a tool call (MCP or the ticket editor).
pub fn after_tool(state: &Shared, name: &str, args: &Value, blocks: &[tools::Block]) {
    if name != "add_item" || args["status"] != "inbox" {
        return;
    }
    let Some(tools::Block::Text(t)) = blocks.first() else { return };
    let Some(id) = created_id(t) else { return };
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        // the ticket editor saves the attachments right after the ticket: let them land first
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        note_arrived(&state, id);
        state.emit_changed();
    });
}

fn created_id(text: &str) -> Option<i64> {
    text.strip_prefix("created item #")?.trim().parse().ok()
}

fn snapshot(conn: &Connection, item_id: i64) -> anyhow::Result<Option<Value>> {
    db::query_one(conn, &format!("SELECT {FIELDS} FROM items WHERE id = ?1"), &[&item_id])
}

/// Put the ticket back as it was before the run. False (nothing done) when it changed since, unless `force`.
pub fn undo(conn: &Connection, run_id: i64, force: bool) -> anyhow::Result<bool> {
    let run = db::query_one(conn, "SELECT item_id, state, before, after FROM assistant_runs WHERE id = ?1", &[&run_id])?.ok_or_else(|| anyhow::anyhow!("unknown run #{run_id}"))?;
    anyhow::ensure!(matches!(run["state"].as_str(), Some("done" | "failed")), "this run cannot be undone");
    let item = run["item_id"].as_i64().unwrap_or(0);
    let busy: i64 = conn.query_row("SELECT count(*) FROM assistant_runs WHERE item_id = ?1 AND state IN ('queued','running')", [item], |r| r.get(0))?;
    anyhow::ensure!(busy == 0, "the assistant is working on item #{item}");
    let parse = |k: &str| run[k].as_str().and_then(|s| serde_json::from_str::<Value>(s).ok());
    let before = parse("before").ok_or_else(|| anyhow::anyhow!("nothing to undo"))?;
    if !force && snapshot(conn, item)? != parse("after") {
        return Ok(false);
    }
    let s = |k: &str| before[k].as_str();
    conn.execute(
        "UPDATE items SET project_id = ?1, kind = ?2, title = ?3, body = ?4, status = ?5, priority = ?6, labels = ?7, due_date = ?8, plan = ?9, updated_at = ?10 WHERE id = ?11",
        rusqlite::params![before["project_id"].as_i64(), s("kind"), s("title"), s("body"), s("status"), s("priority"), s("labels"), s("due_date"), s("plan"), db::now(), item],
    )?;
    conn.execute("UPDATE assistant_runs SET state = 'undone' WHERE id = ?1", [run_id])?;
    db::log_event(conn, None, before["project_id"].as_i64(), "item_updated", &format!("#{item} undo"))?;
    Ok(true)
}

/// Latest run of each ticket, newest first.
pub fn list(conn: &Connection) -> anyhow::Result<Vec<Value>> {
    // shortcut: the 200 latest tickets only, add paging if the history gets longer than that
    db::query(conn, "SELECT r.id, r.item_id, r.parent_item, r.kind, r.prompt, r.state, r.step, r.result, r.error, r.created_at, r.started_at, r.ended_at,
            (r.before IS NOT NULL AND r.before IS NOT r.after) AS can_undo, i.title, i.kind AS item_kind, i.status AS item_status, i.project_id, p.name AS project_name
        FROM assistant_runs r JOIN items i ON i.id = r.item_id LEFT JOIN projects p ON p.id = i.project_id
        WHERE r.id = (SELECT max(id) FROM assistant_runs WHERE item_id = r.item_id) ORDER BY r.id DESC LIMIT 200", &[])
}

/// Follow a run from the messages of its tool loop: the tool being called, and the extra tickets it creates.
fn track(state: &AppState, run_id: i64, item_id: i64, msg: &Value) {
    let conn = state.db.lock().unwrap();
    for b in msg["content"].as_array().into_iter().flatten() {
        if b["type"] == "tool_use" {
            let _ = conn.execute("UPDATE assistant_runs SET step = ?1 WHERE id = ?2", (b["name"].as_str(), run_id));
        } else if let Some(id) = b["content"][0]["text"].as_str().filter(|_| b["type"] == "tool_result").and_then(created_id) {
            let _ = conn.execute("INSERT INTO assistant_runs (item_id, parent_item, kind, state, created_at, ended_at) VALUES (?1, ?2, 'created', 'done', ?3, ?3)", (id, item_id, db::now()));
        }
    }
    drop(conn);
    state.emit_changed();
}

async fn work(state: &AppState, run_id: i64, item_id: i64, kind: &str, prompt: &str) -> anyhow::Result<String> {
    let on_message = |m: &Value| track(state, run_id, item_id, m);
    if kind == "triage" {
        return assistant::triage_capture(state, item_id, on_message).await;
    }
    let on_review = || {
        let _ = state.db.lock().unwrap().execute("UPDATE assistant_runs SET step = 'review' WHERE id = ?1", [run_id]);
        state.emit_changed();
    };
    assistant::revise_item(state, item_id, prompt, on_message, on_review).await
}

/// The only place runs are executed, so two never overlap.
pub async fn worker(state: Shared) {
    loop {
        let next = db::query_one(&state.db.lock().unwrap(), "SELECT r.id, r.item_id, r.kind, r.prompt, i.status FROM assistant_runs r JOIN items i ON i.id = r.item_id WHERE r.state = 'queued' ORDER BY r.id LIMIT 1", &[]);
        let run = match next {
            Ok(Some(run)) => run,
            _ => {
                state.runs_wake.notified().await;
                continue;
            }
        };
        let (id, item) = (run["id"].as_i64().unwrap_or(0), run["item_id"].as_i64().unwrap_or(0));
        let kind = run["kind"].as_str().unwrap_or("triage");
        let started = {
            let conn = state.db.lock().unwrap();
            if kind == "triage" && run["status"] != "inbox" {
                // sorted by hand while it was waiting
                let _ = conn.execute("DELETE FROM assistant_runs WHERE id = ?1", [id]);
                continue;
            }
            let before = snapshot(&conn, item).ok().flatten().map(|v| v.to_string());
            conn.execute("UPDATE assistant_runs SET state = 'running', before = ?1, started_at = ?2 WHERE id = ?3", (before, db::now(), id))
        };
        if let Err(err) = started {
            eprintln!("assistant run {id}: {err}");
            tokio::time::sleep(std::time::Duration::from_secs(60)).await; // disk trouble: do not spin
            continue;
        }
        state.emit_changed();
        let out = work(&state, id, item, kind, run["prompt"].as_str().unwrap_or("")).await;
        {
            let conn = state.db.lock().unwrap();
            let after = snapshot(&conn, item).ok().flatten();
            let pid = after.as_ref().and_then(|a| a["project_id"].as_i64());
            let after = after.map(|v| v.to_string());
            let (st, result, error) = match &out {
                Ok(r) => ("done", Some(r.clone()), None),
                Err(e) => ("failed", None, Some(e.to_string())),
            };
            let _ = conn.execute("UPDATE assistant_runs SET state = ?1, result = ?2, error = ?3, after = ?4, ended_at = ?5, step = NULL WHERE id = ?6", (st, result, &error, after, db::now(), id));
            let (event, detail) = match (&error, kind) {
                (Some(e), _) => ("triage_failed", format!("#{item} {e}")),
                (None, "triage") => ("triaged", format!("#{item}")),
                (None, _) => ("item_revised", format!("#{item}")),
            };
            let _ = db::log_event(&conn, None, pid, event, &detail);
        }
        state.emit_changed();
    }
}

/// JSON given to the page: the runs, and whether the assistant can work at all.
pub fn overview(state: &AppState) -> anyhow::Result<Value> {
    let key = assistant::active_key(state).ok().map(|(k, _)| k);
    let runs = list(&state.db.lock().unwrap())?;
    Ok(json!({"runs": runs, "key": key}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn_with_note() -> (Connection, i64) {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        c.execute("INSERT INTO items (kind, title, body, status, created_at, updated_at) VALUES ('note','raw','raw body','inbox','t','t')", []).unwrap();
        let id = c.last_insert_rowid();
        (c, id)
    }

    fn end(c: &Connection, st: &str) {
        c.execute("UPDATE assistant_runs SET state = ?1 WHERE state IN ('queued','running')", [st]).unwrap();
    }

    #[test]
    fn never_queues_a_ticket_twice() {
        let (c, id) = conn_with_note();
        assert!(enqueue(&c, id, "triage", None).unwrap());
        assert!(!enqueue(&c, id, "revise", Some("x")).unwrap());
        end(&c, "running");
        assert_eq!(enqueue_inbox(&c, None, false).unwrap(), 0);
        recover(&c).unwrap();
        assert_eq!(list(&c).unwrap()[0]["state"], "failed");
        assert!(enqueue(&c, id, "triage", None).unwrap());
    }

    #[test]
    fn automatic_triage_gives_up_and_skips_handled_notes() {
        let (c, id) = conn_with_note();
        for _ in 0..MAX_TRIES {
            assert_eq!(enqueue_inbox(&c, None, true).unwrap(), 1);
            end(&c, "failed");
        }
        assert_eq!(enqueue_inbox(&c, None, true).unwrap(), 0);
        assert_eq!(enqueue_inbox(&c, None, false).unwrap(), 1, "the user can still ask for it");
        end(&c, "done");
        c.execute("DELETE FROM assistant_runs WHERE state = 'failed'", []).unwrap();
        assert_eq!(enqueue_inbox(&c, None, true).unwrap(), 0, "triaged but left in the inbox");
        assert_eq!(enqueue_inbox(&c, Some(99), false).unwrap(), 0, "other project");
        c.execute("DELETE FROM items WHERE id = ?1", [id]).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }

    #[test]
    fn undo_restores_and_protects_later_edits() {
        let (c, id) = conn_with_note();
        enqueue(&c, id, "triage", None).unwrap();
        let run = c.last_insert_rowid();
        assert!(undo(&c, run, true).is_err(), "still queued");
        let before = snapshot(&c, id).unwrap().unwrap().to_string();
        c.execute("UPDATE items SET title = 'clean', status = 'todo', plan = '1. x'", []).unwrap();
        let after = snapshot(&c, id).unwrap().unwrap().to_string();
        c.execute("UPDATE assistant_runs SET state = 'done', before = ?1, after = ?2", (&before, after)).unwrap();
        assert_eq!(list(&c).unwrap()[0]["can_undo"], 1);
        c.execute("UPDATE items SET title = 'edited by hand'", []).unwrap();
        assert!(!undo(&c, run, false).unwrap());
        assert_eq!(snapshot(&c, id).unwrap().unwrap()["title"], "edited by hand");
        assert!(undo(&c, run, true).unwrap());
        assert_eq!(snapshot(&c, id).unwrap().unwrap().to_string(), before);
        assert!(undo(&c, run, true).is_err(), "only once");
    }

    #[test]
    fn reads_created_ids() {
        assert_eq!(created_id("created item #42"), Some(42));
        assert_eq!(created_id("updated item #42"), None);
    }
}
