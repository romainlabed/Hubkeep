//! What a session used, read from its Claude Code transcripts: model, effort, context, tokens, and what the
//! same calls would cost on the API.
use crate::{db, AppState};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

/// (model, input, output, cache read) in dollars per million tokens. Cache writes cost 1.25x (5 min) or 2x (1 h) the input.
/// Checked on 2026-12-22: https://platform.claude.com/docs/en/about-claude/pricing
const PRICES: &[(&str, f64, f64, f64)] = &[
    ("fable-5-2", 8.0, 40.0, 0.2),
    ("mythos-5-2", 8.0, 40.0, 0.2),
    ("fable-5-1", 10.0, 50.0, 0.25),
    ("mythos-5-1", 10.0, 50.0, 0.25),
    ("fable-5", 10.0, 50.0, 1.0),
    ("mythos-5", 10.0, 50.0, 1.0),
    ("opus-5-6", 4.0, 20.0, 0.2),
    ("opus-5-5", 4.0, 20.0, 0.2),
    ("opus-5", 5.0, 25.0, 0.5),
    ("opus-4-8", 5.0, 25.0, 0.5),
    ("opus-4-7", 5.0, 25.0, 0.5),
    ("opus-4-6", 5.0, 25.0, 0.5),
    ("opus-4-5", 5.0, 25.0, 0.5),
    ("opus-4-1", 15.0, 75.0, 1.5),
    ("opus-4", 15.0, 75.0, 1.5),
    ("sonnet-5-6", 2.0, 10.0, 0.1),
    ("sonnet-5-5", 2.0, 10.0, 0.1),
    ("sonnet-5", 2.0, 10.0, 0.2),
    ("sonnet-4-6", 3.0, 15.0, 0.3),
    ("sonnet-4-5", 3.0, 15.0, 0.3),
    ("sonnet-4", 3.0, 15.0, 0.3),
    ("haiku-5-5", 0.1, 0.5, 0.01), // 5x beyond 100K tokens of prompt
    ("haiku-4-5", 1.0, 5.0, 0.1),
];
const WEB_SEARCH: f64 = 0.01;
/// Models limited to 200K tokens of context; the other known ones have 1M.
const SMALL_CONTEXT: &[&str] = &["opus-4-5", "opus-4-1", "opus-4", "sonnet-4-5", "sonnet-4", "haiku-4-5"];

/// "claude-haiku-4-5-20251001" -> "haiku-4-5"
fn short_name(model: &str) -> &str {
    let m = model.strip_prefix("claude-").unwrap_or(model);
    let m = m.split('[').next().unwrap_or(m); // "[1m]"
    match m.rsplit_once('-') {
        Some((name, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => m,
    }
}

#[derive(Default, Clone, Debug, PartialEq)]
struct Tokens {
    input: u64,
    write_5m: u64,
    write_1h: u64,
    read: u64,
    output: u64,
    thinking: u64, // part of output
    searches: u64,
}

impl Tokens {
    fn from(usage: &Value) -> Self {
        let n = |v: &Value| v.as_u64().unwrap_or(0);
        let write_1h = n(&usage["cache_creation"]["ephemeral_1h_input_tokens"]);
        Self {
            input: n(&usage["input_tokens"]),
            write_5m: n(&usage["cache_creation_input_tokens"]).saturating_sub(write_1h),
            write_1h,
            read: n(&usage["cache_read_input_tokens"]),
            output: n(&usage["output_tokens"]),
            thinking: n(&usage["output_tokens_details"]["thinking_tokens"]),
            searches: n(&usage["server_tool_use"]["web_search_requests"]),
        }
    }

    fn prompt(&self) -> u64 {
        self.input + self.write_5m + self.write_1h + self.read
    }

    fn add(&mut self, o: &Self) {
        self.input += o.input;
        self.write_5m += o.write_5m;
        self.write_1h += o.write_1h;
        self.read += o.read;
        self.output += o.output;
        self.thinking += o.thinking;
        self.searches += o.searches;
    }

    fn json(&self) -> Value {
        json!({"input": self.input, "cache_write": self.write_5m + self.write_1h, "cache_read": self.read, "output": self.output, "thinking": self.thinking})
    }
}

/// Dollars for one API call, and what the prompt cache saved on it. None for a model whose price is not known.
fn cost(model: &str, t: &Tokens, usage: &Value) -> Option<(f64, f64)> {
    let name = short_name(model);
    let (_, input, output, read) = PRICES.iter().find(|p| p.0 == name)?;
    let mut k = 1.0;
    if name == "haiku-5-5" && t.prompt() > 100_000 {
        k *= 5.0;
    }
    if usage["speed"] == "fast" {
        k *= 2.0;
    }
    if usage["inference_geo"] == "us" {
        k *= 1.1;
    }
    let prompt = t.input as f64 * input + t.write_5m as f64 * input * 1.25 + t.write_1h as f64 * input * 2.0 + t.read as f64 * read;
    let saved = t.prompt() as f64 * input - prompt;
    Some(((prompt + t.output as f64 * output) * k / 1e6 + t.searches as f64 * WEB_SEARCH, saved * k / 1e6))
}

struct Call {
    hour: i64,
    model: String,
    tokens: Tokens,
    cost: Option<f64>,
    saved: f64,
    subagent: bool,
}

#[derive(Default)]
struct Report {
    calls: HashMap<String, Call>, // by message id: a message is written once per content block, with the same usage
    tools: HashMap<String, (i64, String)>, // by call id: hour, name
    model: Option<String>,
    effort: Option<String>,
    fast: bool,
    context: u64,
    active: BTreeMap<i64, (u64, u64)>, // by hour: ms worked, turns ended
    compactions: u64,
    version: Option<String>,
}

const HOUR_MS: i64 = 3_600_000;

/// Local time of a transcript line in ms, 0 when it has no date.
fn local_ms(line: &Value) -> i64 {
    line["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map_or(0, |t| t.with_timezone(&chrono::Local).naive_local().and_utc().timestamp_millis())
}

/// (local day, hour of the day) of a number of local hours
fn day_hour(hour: i64) -> (String, i64) {
    (chrono::DateTime::from_timestamp(hour * 3600, 0).unwrap_or_default().format("%Y-%m-%d").to_string(), hour.rem_euclid(24))
}

#[derive(Default)]
struct Hour {
    tokens: Tokens,
    cost: f64,
    sub_cost: f64,
    saved: f64,
    unpriced: u64,
    calls: u64,
    work_ms: u64,
    turns: u64,
}

impl Report {
    /// Totals by (hour, model); time worked and turns have no model (""). Undated lines are left out.
    fn hours(&self) -> BTreeMap<(i64, &str), Hour> {
        let mut hours: BTreeMap<(i64, &str), Hour> = BTreeMap::new();
        for c in self.calls.values() {
            let h = hours.entry((c.hour, short_name(&c.model))).or_default();
            h.tokens.add(&c.tokens);
            h.cost += c.cost.unwrap_or(0.0);
            h.sub_cost += if c.subagent { c.cost.unwrap_or(0.0) } else { 0.0 };
            h.saved += c.saved;
            h.unpriced += c.cost.is_none() as u64;
            h.calls += 1;
        }
        for (hour, (ms, turns)) in &self.active {
            let h = hours.entry((*hour, "")).or_default();
            h.work_ms += ms;
            h.turns += turns;
        }
        hours.retain(|k, _| k.0 > 0);
        hours
    }

    /// A turn is written when it ends: its time goes to the hours it ran through.
    fn turn(&mut self, end: i64, ms: u64) {
        self.active.entry((end - 1).div_euclid(HOUR_MS)).or_default().1 += 1;
        let (mut end, mut left) = (end, ms as i64);
        while left > 0 {
            let hour = (end - 1).div_euclid(HOUR_MS);
            let part = left.min(end - hour * HOUR_MS);
            self.active.entry(hour).or_default().0 += part as u64;
            end -= part;
            left -= part;
        }
    }

    fn read(&mut self, jsonl: &str, subagent: bool) {
        for line in jsonl.lines() {
            // most of a transcript is tool results: do not parse them
            if !(line.contains(r#""type":"assistant""#) || line.contains(r#""type":"system""#)) {
                continue;
            }
            let Ok(d) = serde_json::from_str::<Value>(line) else { continue }; // the last line may be half written
            match (d["type"].as_str(), d["subtype"].as_str()) {
                (Some("system"), Some("turn_duration")) if !subagent => {
                    self.turn(local_ms(&d), d["durationMs"].as_u64().unwrap_or(0));
                }
                (Some("system"), Some("compact_boundary")) if !subagent => {
                    self.compactions += 1;
                    self.context = d["compactMetadata"]["postTokens"].as_u64().unwrap_or(0);
                }
                (Some("assistant"), _) => self.message(&d, subagent),
                _ => {}
            }
        }
    }

    fn message(&mut self, d: &Value, subagent: bool) {
        let m = &d["message"];
        let (Some(id), Some(model)) = (m["id"].as_str(), m["model"].as_str()) else { return };
        if model.starts_with('<') || !m["usage"].is_object() {
            return; // "<synthetic>": written by Claude Code itself
        }
        let hour = local_ms(d).div_euclid(HOUR_MS);
        for b in m["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
            self.tools.insert(b["id"].as_str().unwrap_or("").to_string(), (hour, b["name"].as_str().unwrap_or("?").to_string()));
        }
        let tokens = Tokens::from(&m["usage"]);
        let subagent = subagent || d["isSidechain"] == true;
        if !subagent {
            self.model = Some(model.to_string());
            self.effort = d["effort"].as_str().map(str::to_string);
            self.fast = m["usage"]["speed"] == "fast";
            self.context = tokens.prompt() + tokens.output;
            self.version = d["version"].as_str().map(str::to_string);
        }
        let price = cost(model, &tokens, &m["usage"]);
        self.calls.insert(id.to_string(), Call { hour, model: model.to_string(), tokens, cost: price.map(|p| p.0), saved: price.map_or(0.0, |p| p.1), subagent });
    }

    /// `window`: the context size Claude Code reported, when it did.
    fn json(&self, window: Option<u64>, subagents: usize) -> Value {
        let (mut total, mut cost, mut sub_cost, mut complete) = (Tokens::default(), 0.0, 0.0, true);
        let mut models: BTreeMap<&str, (Tokens, f64, bool, u64)> = BTreeMap::new();
        for c in self.calls.values() {
            total.add(&c.tokens);
            let m = models.entry(&c.model).or_insert((Tokens::default(), 0.0, true, 0));
            m.0.add(&c.tokens);
            m.3 += 1;
            match c.cost {
                Some(x) => {
                    cost += x;
                    m.1 += x;
                    sub_cost += if c.subagent { x } else { 0.0 };
                }
                None => {
                    complete = false;
                    m.2 = false;
                }
            }
        }
        let mut models: Vec<Value> = models
            .into_iter()
            .map(|(name, (t, cost, priced, calls))| json!({"model": name, "tokens": t.json(), "cost": priced.then_some(cost), "calls": calls}))
            .collect();
        models.sort_by(|a, b| b["cost"].as_f64().unwrap_or(0.0).total_cmp(&a["cost"].as_f64().unwrap_or(0.0)));
        let known = self.model.as_deref().map(short_name).filter(|n| PRICES.iter().any(|p| p.0 == *n));
        let window = window.or(known.map(|n| if SMALL_CONTEXT.contains(&n) { 200_000 } else { 1_000_000 }));
        json!({
            "model": self.model, "effort": self.effort, "fast": self.fast, "version": self.version,
            "context": self.context, "context_window": window,
            "tokens": total.json(), "cost": cost, "cost_complete": complete, "models": models,
            "subagents": subagents, "subagent_cost": sub_cost,
            "turns": self.active.values().map(|a| a.1).sum::<u64>(), "active_ms": self.active.values().map(|a| a.0).sum::<u64>(), "tool_calls": self.tools.len(), "compactions": self.compactions,
        })
    }
}

/// Every .jsonl under a folder (subagents of a workflow are nested deeper).
fn transcripts(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            out.extend(transcripts(&p));
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            out.push(p);
        }
    }
    out
}

struct Loaded {
    report: Report,
    window: Option<u64>,
    subagents: usize,
}

/// None when the session has no transcript (never started a turn, or Claude Code deleted it).
fn load(state: &AppState, sid: &str) -> anyhow::Result<Option<Loaded>> {
    let (path, window): (Option<String>, Option<i64>) =
        state.db.lock().unwrap().query_row("SELECT transcript_path, context_window FROM sessions WHERE id = ?1", [sid], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let Some(path) = path.map(|p| PathBuf::from(state.win_path(&p))) else { return Ok(None) };
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut report = Report::default();
    report.read(&String::from_utf8_lossy(&bytes), false);
    let subs = transcripts(&path.with_extension("").join("subagents"));
    for p in &subs {
        report.read(&String::from_utf8_lossy(&std::fs::read(p)?), true);
    }
    let window = window.and_then(|w| u64::try_from(w).ok()).filter(|w| *w > 0);
    Ok(Some(Loaded { report, window, subagents: subs.len() }).filter(|l| !l.report.calls.is_empty()))
}

pub fn session(state: &AppState, sid: &str) -> anyhow::Result<Option<Value>> {
    Ok(load(state, sid)?.map(|l| l.report.json(l.window, l.subagents)))
}

/// Replace a session's hourly totals. Without a report (transcript deleted), what was counted before stays.
fn store(conn: &mut rusqlite::Connection, sid: &str, at: &str, report: Option<&Report>) -> anyhow::Result<()> {
    let tx = conn.transaction()?;
    if let Some(r) = report {
        tx.execute("DELETE FROM session_hours WHERE session_id = ?1", [sid])?;
        tx.execute("DELETE FROM session_tools WHERE session_id = ?1", [sid])?;
        for ((hour, model), h) in r.hours() {
            let (day, hour) = day_hour(hour);
            let t = &h.tokens;
            let n = |v: u64| v as i64;
            tx.execute(
                "INSERT INTO session_hours (session_id, day, hour, model, cost, sub_cost, saved, unpriced, calls, input, cache_write, cache_read, output, thinking, work_ms, turns)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                (sid, day, hour, model, h.cost, h.sub_cost, h.saved, n(h.unpriced), n(h.calls), n(t.input), n(t.write_5m + t.write_1h), n(t.read), n(t.output), n(t.thinking), n(h.work_ms), n(h.turns)),
            )?;
        }
        for (hour, tool) in r.tools.values().filter(|t| t.0 > 0) {
            tx.execute(
                "INSERT INTO session_tools (session_id, day, tool, uses) VALUES (?1, ?2, ?3, 1) ON CONFLICT DO UPDATE SET uses = uses + 1",
                (sid, day_hour(*hour).0, tool),
            )?;
        }
    }
    tx.execute("UPDATE sessions SET counted_at = ?1 WHERE id = ?2", (at, sid))?;
    Ok(tx.commit()?)
}

/// Totals of the sessions that moved since they were last read. Quiet sessions are not opened: reading
/// a file in WSL would keep it awake.
pub fn refresh(state: &AppState) -> anyhow::Result<()> {
    let ids: Vec<String> = {
        let conn = state.db.lock().unwrap();
        let mut q = conn.prepare("SELECT id FROM sessions WHERE transcript_path IS NOT NULL AND (counted_at IS NULL OR counted_at <= last_event_at OR state IN ('working','background')) ORDER BY last_event_at DESC")?;
        let rows = q.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        rows
    };
    for id in &ids {
        let at = db::now();
        let done = load(state, id).and_then(|l| store(&mut state.db.lock().unwrap(), id, &at, l.as_ref().map(|l| &l.report)));
        if let Err(e) = done {
            eprintln!("usage of {id}: {e}"); // tried again in a minute
        }
    }
    if !ids.is_empty() {
        state.emit_changed();
    }
    Ok(())
}

/// Everything counted, as rows of alias `u` with day, hour, model, project; a session counts in the hour it started.
pub const ROWS: &str = "(SELECT s.project_id AS project, h.*, 0 AS sessions FROM session_hours h JOIN sessions s ON s.id = h.session_id
    UNION ALL SELECT project_id, id, date(started_at,'localtime'), CAST(strftime('%H',started_at,'localtime') AS INTEGER), '', 0,0,0,0,0,0,0,0,0,0,0,0, 1
      FROM sessions WHERE id IN (SELECT session_id FROM session_hours)) u";
const SUMS: &str = "sum(u.cost) AS cost, sum(u.sub_cost) AS sub_cost, sum(u.saved) AS saved, sum(u.unpriced) AS unpriced, sum(u.calls) AS calls,
    sum(u.input) AS input, sum(u.cache_write) AS cache_write, sum(u.cache_read) AS cache_read, sum(u.output) AS output, sum(u.thinking) AS thinking,
    sum(u.input + u.cache_write + u.cache_read + u.output) AS tokens, sum(u.work_ms) AS work_ms, sum(u.turns) AS turns, sum(u.sessions) AS sessions";

/// The Stats page and the dashboard. `days` covers the whole history of every project (the page filters it: comparison, calendar);
/// the rest is limited to the range (local days, both included) and the project.
pub fn stats(conn: &rusqlite::Connection, from: &str, to: &str, project: Option<i64>) -> anyhow::Result<Value> {
    let range: &[&dyn rusqlite::ToSql] = &[&from, &to, &project];
    let days = db::query(conn, &format!("SELECT u.day, u.project, u.model, {SUMS} FROM {ROWS} GROUP BY 1, 2, 3 ORDER BY 1"), &[])?;
    let hours = db::query(conn, &format!("SELECT CAST(strftime('%w', u.day) AS INTEGER) AS weekday, u.hour, u.project, u.model, {SUMS} FROM {ROWS}
        WHERE u.day BETWEEN ?1 AND ?2 AND (?3 IS NULL OR u.project = ?3) GROUP BY 1, 2, 3, 4"), range)?;
    let projects = db::query(conn, "SELECT id, name, color, logo_path FROM projects WHERE id IN (SELECT s.project_id FROM sessions s JOIN session_hours h ON h.session_id = s.id) ORDER BY name", &[])?;
    let tools = db::query(conn, "SELECT t.tool, sum(t.uses) AS uses FROM session_tools t JOIN sessions s ON s.id = t.session_id
        WHERE t.day BETWEEN ?1 AND ?2 AND (?3 IS NULL OR s.project_id = ?3) GROUP BY t.tool ORDER BY uses DESC", range)?;
    let sessions = db::query(conn, "SELECT s.*, p.name AS project_name, p.color AS project_color, p.logo_path AS project_logo, h.cost, h.tokens, h.work_ms
        FROM (SELECT session_id, sum(cost) AS cost, sum(input + cache_write + cache_read + output) AS tokens, sum(work_ms) AS work_ms
              FROM session_hours WHERE day BETWEEN ?1 AND ?2 GROUP BY session_id) h
        JOIN sessions s ON s.id = h.session_id JOIN projects p ON p.id = s.project_id
        WHERE (?3 IS NULL OR s.project_id = ?3) ORDER BY h.cost DESC LIMIT 10", range)?;
    let events = db::query_one(conn, "SELECT count(*) FILTER (WHERE kind = 'prompt') AS prompts, count(*) FILTER (WHERE kind = 'waiting') AS waits
        FROM events WHERE date(at,'localtime') BETWEEN ?1 AND ?2 AND (?3 IS NULL OR project_id = ?3)", range)?;
    Ok(json!({"days": days, "hours": hours, "projects": projects, "tools": tools, "sessions": sessions, "events": events}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_models() {
        assert_eq!(short_name("claude-haiku-4-5-20251001"), "haiku-4-5");
        assert_eq!(short_name("claude-opus-5-5[1m]"), "opus-5-5");
        assert_eq!(short_name("claude-opus-5"), "opus-5");
    }

    #[test]
    fn prices_a_call() {
        let price = |model: &str, usage: Value| cost(model, &Tokens::from(&usage), &usage);
        let near = |a: Option<(f64, f64)>, b: f64| assert!((a.unwrap().0 - b).abs() < 1e-9, "{a:?} != {b}");
        // 1M of each kind on Opus 5.6: 4 + 8 (1 h write) + 0.2 + 20
        let all = json!({"input_tokens": 1_000_000, "cache_creation_input_tokens": 1_000_000, "cache_creation": {"ephemeral_1h_input_tokens": 1_000_000}, "cache_read_input_tokens": 1_000_000, "output_tokens": 1_000_000});
        near(price("claude-opus-5-6", all), 32.2);
        near(price("claude-opus-5-6", json!({"cache_creation_input_tokens": 1_000_000})), 5.0); // 5 min by default
        near(price("claude-haiku-5-5", json!({"input_tokens": 100_000})), 0.01);
        near(price("claude-haiku-5-5", json!({"input_tokens": 200_000})), 0.1);
        near(price("claude-opus-5-5", json!({"output_tokens": 1_000_000, "speed": "fast"})), 40.0);
        near(price("claude-opus-5-5", json!({"server_tool_use": {"web_search_requests": 3}})), 0.03);
        // 1M read back at 0.2 instead of 4, minus the 25 % paid to write 1M
        let saved = price("claude-opus-5-6", json!({"cache_creation_input_tokens": 1_000_000, "cache_read_input_tokens": 1_000_000})).unwrap().1;
        assert!((saved - 2.8).abs() < 1e-9, "{saved}");
        assert_eq!(price("claude-opus-9", json!({"input_tokens": 1})), None);
    }

    #[test]
    fn counts_a_message_once() {
        let line = |id: &str, tool: &str, model: &str| {
            json!({"type": "assistant", "effort": "medium", "version": "2.1.355", "message": {"id": id, "model": model, "content": [{"type": "tool_use", "id": tool}],
                "usage": {"input_tokens": 10, "cache_read_input_tokens": 990, "output_tokens": 100}}})
            .to_string()
        };
        let jsonl = [
            line("m1", "t1", "claude-opus-5-6"),
            line("m1", "t2", "claude-opus-5-6"), // same message, second block
            json!({"type": "system", "subtype": "turn_duration", "durationMs": 5000}).to_string(),
            line("m2", "t3", "<synthetic>"),
            "{\"type\":\"assistant\", cut".into(),
        ]
        .join("\n");
        let mut r = Report::default();
        r.read(&jsonl, false);
        r.read(&line("s1", "t4", "claude-haiku-5-5"), true);
        let v = r.json(None, 1);
        assert_eq!(v["tokens"]["output"], 200);
        assert_eq!((v["model"].as_str(), v["effort"].as_str()), (Some("claude-opus-5-6"), Some("medium")));
        assert_eq!((v["context"].as_u64(), v["context_window"].as_u64()), (Some(1100), Some(1_000_000)));
        assert_eq!((v["turns"].as_u64(), v["active_ms"].as_u64(), v["tool_calls"].as_u64()), (Some(1), Some(5000), Some(3)));
        assert_eq!(v["models"].as_array().unwrap().len(), 2);
        assert_eq!(v["cost_complete"], true);
        r.read(&json!({"type": "system", "subtype": "compact_boundary", "compactMetadata": {"postTokens": 300}}).to_string(), false);
        assert_eq!(r.json(Some(200_000), 1)["context"], 300);
    }

    #[test]
    fn spreads_a_turn_over_its_hours() {
        let mut r = Report::default();
        r.turn(100 * HOUR_MS + 600_000, 80 * 60_000); // ends at :10 after 80 min
        r.turn(100 * HOUR_MS, 60_000); // ends on the hour: belongs to the hour before
        assert_eq!(r.active, BTreeMap::from([(98, (10 * 60_000, 0)), (99, (61 * 60_000, 1)), (100, (600_000, 1))]));
    }

    #[test]
    fn stores_and_sums() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        c.execute_batch("INSERT INTO projects (id, name, path, created_at) VALUES (1,'P','/p','x'), (2,'Q','/q','x');
            INSERT INTO sessions (id, project_id, cwd, state, started_at, last_event_at) VALUES ('s', 1, '/p', 'working', '2026-12-20T12:00:00Z', 'x')").unwrap();
        let line = |id: &str, day: &str| {
            json!({"type": "assistant", "timestamp": format!("{day}T12:00:00Z"), "message": {"id": id, "model": "claude-opus-5-6",
                "content": [{"type": "tool_use", "id": format!("t{id}"), "name": "Bash"}], "usage": {"output_tokens": 50_000}}}).to_string()
        };
        let mut r = Report::default();
        r.read(&[line("a", "2026-12-20"), line("b", "2026-12-21"), line("c", "2026-12-21")].join("\n"), false);
        store(&mut c, "s", "t1", Some(&r)).unwrap();
        store(&mut c, "s", "t2", Some(&r)).unwrap(); // read again: replaced, not added
        store(&mut c, "s", "t3", None).unwrap(); // transcript gone: kept

        let v = stats(&c, "2026-12-21", "2026-12-21", None).unwrap();
        let of = |list: &str, key: &str| v[list].as_array().unwrap().iter().map(|r| r[key].as_f64().unwrap()).sum::<f64>();
        assert_eq!((of("days", "cost"), of("days", "tokens"), of("days", "sessions")), (3.0, 150_000.0, 1.0)); // whole history
        assert_eq!((of("hours", "cost"), of("hours", "sessions"), of("tools", "uses"), of("sessions", "cost")), (2.0, 0.0, 2.0, 2.0)); // range only
        assert_eq!(v["days"][0]["day"], "2026-12-20");
        let other = stats(&c, "", "2026-12-31", Some(2)).unwrap();
        assert!(["hours", "tools", "sessions"].iter().all(|k| other[k].as_array().unwrap().is_empty()));
    }
}
