//! Claude API client (raw HTTP: there is no official Rust SDK) with a manual tool-use loop.
use crate::{db, tools, paths, AppState};
use base64::Engine;
use serde_json::{json, Value};

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
const KEYRING_SERVICE: &str = "hubkeep";
const KEYRING_USER: &str = "anthropic_api_key";
const MAX_TOOL_ROUNDS: usize = 25;

pub fn key_entry() -> anyhow::Result<keyring::Entry> {
    Ok(keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)?)
}

fn api_key() -> anyhow::Result<String> {
    key_entry()?.get_password().map_err(|_| anyhow::anyhow!("no Claude API key configured (Settings → Assistant)"))
}

/// Images are stored as file references; the API needs base64. Expand them right before sending.
fn expand_images(v: &Value) -> Value {
    match v {
        Value::Object(m) => {
            if m.get("type").and_then(Value::as_str) == Some("image") {
                if let Some(src) = m.get("source").filter(|s| s["type"] == "file_ref") {
                    let path = src["path"].as_str().unwrap_or("");
                    return match std::fs::read(path) {
                        Ok(bytes) => json!({"type": "image", "source": {"type": "base64", "media_type": src["media_type"], "data": base64::engine::general_purpose::STANDARD.encode(bytes)}}),
                        Err(_) => json!({"type": "text", "text": format!("[image no longer available: {path}]")}),
                    };
                }
            }
            Value::Object(m.iter().map(|(k, v)| (k.clone(), expand_images(v))).collect())
        }
        Value::Array(a) => Value::Array(a.iter().map(expand_images).collect()),
        other => other.clone(),
    }
}

pub fn image_ref(path: &str, mime: &str) -> Value {
    json!({"type": "image", "source": {"type": "file_ref", "path": path, "media_type": mime}})
}

fn api_tools() -> Vec<Value> {
    tools::definitions()
        .into_iter()
        .filter(|d| d.3)
        .map(|(name, description, schema, _)| json!({"name": name, "description": description, "input_schema": schema}))
        .collect()
}

/// One Messages API call. Returns the full response JSON.
pub async fn call_api(state: &AppState, model: &str, system: &str, messages: &[Value], with_tools: bool) -> anyhow::Result<Value> {
    let s = state.settings();
    let used = db::usage_today(&state.db.lock().unwrap());
    if s.daily_token_cap > 0 && used >= s.daily_token_cap {
        anyhow::bail!("daily token cap reached ({used}/{}) — raise it in Settings → Assistant", s.daily_token_cap);
    }
    let mut body = json!({
        "model": model,
        "max_tokens": 16000,
        "system": system,
        "messages": messages.iter().map(expand_images).collect::<Vec<_>>(),
        "output_config": {"effort": s.effort},
        // on a safety decline, the API re-runs the request on a suitable fallback model
        "fallbacks": "default",
    });
    if with_tools {
        body["tools"] = json!(api_tools());
    }
    let resp = reqwest::Client::new()
        .post(API_URL)
        .header("x-api-key", api_key()?)
        .header("anthropic-version", API_VERSION)
        .header("anthropic-beta", "server-side-fallback-2026-07-01")
        .json(&body)
        .timeout(std::time::Duration::from_secs(600))
        .send()
        .await?;
    let status = resp.status();
    let v: Value = resp.json().await?;
    if !status.is_success() {
        anyhow::bail!("Claude API {status}: {}", v["error"]["message"].as_str().unwrap_or("unknown error"));
    }
    let u = &v["usage"];
    let input = u["input_tokens"].as_u64().unwrap_or(0) + u["cache_creation_input_tokens"].as_u64().unwrap_or(0) + u["cache_read_input_tokens"].as_u64().unwrap_or(0);
    db::add_usage(&state.db.lock().unwrap(), input, u["output_tokens"].as_u64().unwrap_or(0))?;
    if v["stop_reason"] == "refusal" {
        anyhow::bail!("Claude declined this request ({})", v["stop_details"]["category"].as_str().unwrap_or("policy"));
    }
    Ok(v)
}

fn text_of(content: &Value) -> String {
    content.as_array().map(|a| a.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

fn to_api_content(blocks: Vec<tools::Block>) -> Vec<Value> {
    blocks
        .into_iter()
        .map(|b| match b {
            tools::Block::Text(t) => json!({"type": "text", "text": t}),
            tools::Block::Image { mime, path } => image_ref(&path, &mime),
        })
        .collect()
}

/// Run the tool loop. `messages` grows with every assistant turn and tool result;
/// `persist` is called for each new message so chats survive restarts.
pub async fn run_loop(state: &AppState, system: &str, messages: &mut Vec<Value>, mut persist: impl FnMut(&Value)) -> anyhow::Result<String> {
    let model = state.settings().model;
    for _ in 0..MAX_TOOL_ROUNDS {
        let resp = call_api(state, &model, system, messages, true).await?;
        // keep the whole content (thinking blocks included): the API expects it back unchanged
        let assistant = json!({"role": "assistant", "content": resp["content"]});
        persist(&assistant);
        messages.push(assistant);
        if resp["stop_reason"] != "tool_use" {
            return Ok(text_of(&resp["content"]));
        }
        let mut results = vec![];
        for block in resp["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
            let name = block["name"].as_str().unwrap_or("");
            let allowed = tools::definitions().iter().any(|d| d.0 == name && d.3);
            let out = if allowed { tools::call(state, name, &block["input"]) } else { Err(anyhow::anyhow!("tool {name} is not available")) };
            results.push(match out {
                Ok(blocks) => json!({"type": "tool_result", "tool_use_id": block["id"], "content": to_api_content(blocks)}),
                Err(e) => json!({"type": "tool_result", "tool_use_id": block["id"], "content": e.to_string(), "is_error": true}),
            });
        }
        // all results of one turn go back in a single user message
        let user = json!({"role": "user", "content": results});
        persist(&user);
        messages.push(user);
    }
    anyhow::bail!("stopped after {MAX_TOOL_ROUNDS} tool rounds")
}

pub fn system_prompt(state: &AppState, project: Option<(i64, String)>) -> String {
    let s = state.settings();
    let lang = if s.language == "en" { "English" } else { "French" };
    let mut p = format!(
        "You are the assistant built into Hubkeep, a desktop hub where a solo developer tracks all their projects, \
their Claude Code agents, and a backlog of ideas, bugs, improvements and tasks.\n\
Your job: turn the developer's raw thoughts, bug reports and screenshots into clean backlog items and short, concrete mini-plans, \
and answer questions about their projects using the tools. Create or update items with the tools instead of only describing them. \
Keep titles short and specific; put details and reproduction steps in the body. A mini-plan is 3 to 8 ordered steps that an agent could follow. \
Reply in {lang}, concisely. Today is {}.",
        chrono::Local::now().format("%Y-%m-%d")
    );
    if let Some((id, name)) = project {
        p.push_str(&format!("\nThe conversation is about project \"{name}\" (id {id}). Use this project unless told otherwise."));
    }
    if !s.assistant_instructions.trim().is_empty() {
        p.push_str("\n\nDeveloper's instructions:\n");
        p.push_str(&s.assistant_instructions);
    }
    p
}

/// One-shot task with tools and no stored conversation (triage, planning).
pub async fn one_shot(state: &AppState, project: Option<(i64, String)>, instruction: String) -> anyhow::Result<String> {
    let system = system_prompt(state, project);
    let mut messages = vec![json!({"role": "user", "content": instruction})];
    run_loop(state, &system, &mut messages, |_| {}).await
}

/// Condense a Claude Code transcript (JSONL) into user/assistant text lines.
pub fn transcript_text(jsonl: &str) -> String {
    let mut out = String::new();
    for line in jsonl.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let role = v["type"].as_str().unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = &v["message"]["content"];
        let text = match content {
            Value::String(s) => s.clone(),
            Value::Array(_) => {
                let mut parts = vec![text_of(content)];
                for b in content.as_array().unwrap() {
                    if b["type"] == "tool_use" {
                        parts.push(format!("[tool {}]", b["name"].as_str().unwrap_or("")));
                    }
                }
                parts.retain(|p| !p.is_empty());
                parts.join(" ")
            }
            _ => continue,
        };
        if !text.trim().is_empty() {
            out.push_str(&format!("{role}: {}\n", text.trim()));
        }
    }
    out
}

pub async fn summarize_session(state: &AppState, sid: &str) -> anyhow::Result<String> {
    let (transcript, project, task) = {
        let conn = state.db.lock().unwrap();
        conn.query_row("SELECT transcript_path, project_id, task FROM sessions WHERE id = ?1", [sid], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?)))?
    };
    let path = transcript.ok_or_else(|| anyhow::anyhow!("no transcript for this session"))?;
    let raw = std::fs::read_to_string(paths::wsl_to_windows(&path, &state.distro()))?;
    let mut text = transcript_text(&raw);
    // shortcut: very long sessions keep their start and end only; upgrade to chunked summaries if this loses too much
    const LIMIT: usize = 400_000;
    if text.len() > LIMIT {
        let head: String = text.chars().take(LIMIT / 4).collect();
        let tail: String = text.chars().rev().take(LIMIT * 3 / 4).collect::<Vec<_>>().into_iter().rev().collect();
        text = format!("{head}\n[... middle of the session omitted ...]\n{tail}");
    }
    anyhow::ensure!(!text.trim().is_empty(), "empty transcript");
    let lang = if state.settings().language == "en" { "English" } else { "French" };
    let system = format!("You summarize Claude Code sessions for the developer's project history. Write 3 to 6 short bullet points in {lang}: what was asked, what was done (features, files, decisions), and what is left or blocked. No preamble.");
    let msg = json!({"role": "user", "content": format!("Known task: {}\n\nTranscript:\n{text}", task.unwrap_or_default())});
    let resp = call_api(state, &state.settings().summary_model, &system, &[msg], false).await?;
    let summary = text_of(&resp["content"]);
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE sessions SET summary = ?1 WHERE id = ?2", (&summary, sid))?;
    db::log_event(&conn, Some(sid), Some(project), "summary", "")?;
    Ok(summary)
}

/// Build and store a recap of activity since `since` (RFC 3339).
pub async fn recap(state: &AppState, period: &str, since: &str) -> anyhow::Result<String> {
    let data = {
        let conn = state.db.lock().unwrap();
        let events = db::query(&conn, "SELECT p.name AS project, e.kind, e.detail, e.at FROM events e LEFT JOIN projects p ON p.id = e.project_id
            WHERE e.at >= ?1 AND e.kind IN ('session_start','task','item_added','item_updated','summary','conflict','project_registered') ORDER BY e.at", &[&since])?;
        let sessions = db::query(&conn, "SELECT p.name AS project, s.branch, s.task, s.summary, s.state FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.last_event_at >= ?1", &[&since])?;
        json!({"events": events, "sessions": sessions})
    };
    anyhow::ensure!(data["sessions"].as_array().map_or(false, |a| !a.is_empty()) || data["events"].as_array().map_or(false, |a| !a.is_empty()), "no activity to recap");
    let lang = if state.settings().language == "en" { "English" } else { "French" };
    let system = format!("You write the developer's {period} recap in {lang}, in markdown: one section per project with what moved forward, then a short 'Next' list of the most useful things to do. Be brief and concrete.");
    let resp = call_api(state, &state.settings().summary_model, &system, &[json!({"role": "user", "content": data.to_string()})], false).await?;
    let content = text_of(&resp["content"]);
    let conn = state.db.lock().unwrap();
    conn.execute("INSERT INTO recaps (period, content, at) VALUES (?1, ?2, ?3)", (period, &content, db::now()))?;
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn condenses_transcripts() {
        let jsonl = r#"{"type":"user","message":{"role":"user","content":"fix the login bug"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":""},{"type":"text","text":"Looking."},{"type":"tool_use","name":"Read","input":{}}]}}
{"type":"summary","summary":"x"}
not json"#;
        assert_eq!(transcript_text(jsonl), "user: fix the login bug\nassistant: Looking. [tool Read]\n");
    }

    #[test]
    fn expands_only_file_refs() {
        let v = json!([{"type": "text", "text": "a"}, image_ref("Z:/missing.png", "image/png")]);
        let e = expand_images(&v);
        assert_eq!(e[0]["text"], "a");
        assert_eq!(e[1]["type"], "text"); // missing file degrades to a note, not a broken request
    }
}
