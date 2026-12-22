//! Assistant API client (raw HTTP) with a manual tool-use loop. Conversations are kept in the
//! Anthropic Messages format; an OpenAI-compatible provider is translated at the HTTP boundary.
use crate::{db, settings::AiKey, tools, paths, AppState};
use base64::Engine;
use serde_json::{json, Value};

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
const KEYRING_SERVICE: &str = "hubkeep";
const LEGACY_KEYRING_USER: &str = "anthropic_api_key";
const MAX_TOOL_ROUNDS: usize = 25;

/// Credential Manager entry of one named key.
pub fn key_entry(id: &str) -> anyhow::Result<keyring::Entry> {
    anyhow::ensure!(!id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "invalid key id");
    Ok(keyring::Entry::new(KEYRING_SERVICE, &format!("ai_key:{id}"))?)
}

/// The single key of earlier versions becomes a named "Claude" key, active. The old entry is kept:
/// it is shared by every install (and a test instance), so deleting it would break an older version.
pub fn migrate_legacy_key(state: &AppState) {
    let mut s = state.settings();
    if !s.ai_keys.is_empty() {
        return;
    }
    let Ok(old) = keyring::Entry::new(KEYRING_SERVICE, LEGACY_KEYRING_USER) else { return };
    let Ok(secret) = old.get_password() else { return };
    if key_entry("claude").and_then(|e| Ok(e.set_password(&secret)?)).is_ok() {
        s.ai_keys.push(AiKey { id: "claude".into(), name: "Claude".into(), provider: "anthropic".into(), ..Default::default() });
        s.active_ai_key = "claude".into();
        if s.save(&state.settings_path()).is_ok() {
            *state.settings.write().unwrap() = s;
        }
    }
}

/// The active key (or the first one) with its secret. Ollama-like providers may have no secret.
pub fn active_key(state: &AppState) -> anyhow::Result<(AiKey, String)> {
    let s = state.settings();
    let key = s.ai_keys.iter().find(|k| k.id == s.active_ai_key).or(s.ai_keys.first()).cloned()
        .ok_or_else(|| anyhow::anyhow!("no assistant API key configured (Settings → Assistant)"))?;
    let secret = key_entry(&key.id)?.get_password().unwrap_or_default();
    anyhow::ensure!(!secret.is_empty() || key.provider == "openai", "the key \"{}\" has no secret saved (Settings → Assistant)", key.name);
    Ok((key, secret))
}

pub fn has_active_key(state: &AppState) -> bool {
    active_key(state).is_ok()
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

/// One Messages API call. Returns the full response JSON, in the Anthropic shape whatever the provider.
pub async fn call_api(state: &AppState, model: &str, system: &str, messages: &[Value], with_tools: bool) -> anyhow::Result<Value> {
    let s = state.settings();
    let used = db::usage_today(&state.db.lock().unwrap());
    if s.daily_token_cap > 0 && used >= s.daily_token_cap {
        anyhow::bail!("daily token cap reached ({used}/{}) — raise it in Settings → Assistant", s.daily_token_cap);
    }
    let (key, secret) = active_key(state)?;
    let model = if key.model.trim().is_empty() { model } else { key.model.trim() };
    if key.provider == "openai" {
        anyhow::ensure!(!key.model.trim().is_empty(), "the key \"{}\" needs a model name (Settings → Assistant)", key.name);
        let v = call_openai(&key, &secret, model, system, messages, with_tools).await?;
        db::add_usage(&state.db.lock().unwrap(), v["usage"]["input_tokens"].as_u64().unwrap_or(0), v["usage"]["output_tokens"].as_u64().unwrap_or(0))?;
        return Ok(v);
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
        .header("x-api-key", secret)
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

/// Anthropic-format conversation → OpenAI chat messages.
fn to_openai_messages(system: &str, messages: &[Value]) -> Vec<Value> {
    let mut out = vec![json!({"role": "system", "content": system})];
    for m in messages {
        let role = m["role"].as_str().unwrap_or("user");
        let blocks = match &m["content"] {
            Value::String(s) => vec![json!({"type": "text", "text": s})],
            Value::Array(a) => a.clone(),
            _ => vec![],
        };
        if role == "assistant" {
            let text = text_of(&json!(blocks));
            let calls: Vec<Value> = blocks.iter().filter(|b| b["type"] == "tool_use").map(|b| {
                json!({"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": b["input"].to_string()}})
            }).collect();
            let mut msg = json!({"role": "assistant", "content": text});
            if !calls.is_empty() { msg["tool_calls"] = json!(calls); }
            out.push(msg);
            continue;
        }
        let mut parts = vec![];
        for b in &blocks {
            match b["type"].as_str() {
                Some("tool_result") => {
                    let content = match &b["content"] {
                        Value::String(s) => s.clone(),
                        c => c.as_array().map(|a| a.iter().map(|x| if x["type"] == "text" { x["text"].as_str().unwrap_or("").to_string() } else { "[image]".into() }).collect::<Vec<_>>().join("\n")).unwrap_or_default(),
                    };
                    out.push(json!({"role": "tool", "tool_call_id": b["tool_use_id"], "content": content}));
                }
                Some("text") => parts.push(json!({"type": "text", "text": b["text"]})),
                Some("image") if b["source"]["type"] == "base64" => parts.push(json!({"type": "image_url", "image_url": {"url": format!("data:{};base64,{}", b["source"]["media_type"].as_str().unwrap_or("image/png"), b["source"]["data"].as_str().unwrap_or(""))}})),
                _ => {}
            }
        }
        if !parts.is_empty() {
            out.push(json!({"role": "user", "content": parts}));
        }
    }
    out
}

/// OpenAI chat completion choice → Anthropic-shaped response (content blocks, stop_reason, usage).
fn from_openai_response(v: &Value) -> Value {
    let msg = &v["choices"][0]["message"];
    let mut content = vec![];
    if let Some(t) = msg["content"].as_str().filter(|t| !t.is_empty()) {
        content.push(json!({"type": "text", "text": t}));
    }
    for c in msg["tool_calls"].as_array().into_iter().flatten() {
        let input: Value = serde_json::from_str(c["function"]["arguments"].as_str().unwrap_or("{}")).unwrap_or(json!({}));
        content.push(json!({"type": "tool_use", "id": c["id"], "name": c["function"]["name"], "input": input}));
    }
    let stop = if content.iter().any(|b| b["type"] == "tool_use") { "tool_use" } else { "end_turn" };
    json!({"content": content, "stop_reason": stop, "usage": {"input_tokens": v["usage"]["prompt_tokens"], "output_tokens": v["usage"]["completion_tokens"]}})
}

async fn call_openai(key: &AiKey, secret: &str, model: &str, system: &str, messages: &[Value], with_tools: bool) -> anyhow::Result<Value> {
    let expanded: Vec<Value> = messages.iter().map(expand_images).collect();
    let mut body = json!({"model": model, "messages": to_openai_messages(system, &expanded)});
    if with_tools {
        body["tools"] = json!(tools::definitions().into_iter().filter(|d| d.3)
            .map(|(name, description, schema, _)| json!({"type": "function", "function": {"name": name, "description": description, "parameters": schema}}))
            .collect::<Vec<_>>());
    }
    let url = format!("{}/chat/completions", key.base_url.trim().trim_end_matches('/'));
    let mut req = reqwest::Client::new().post(&url).json(&body).timeout(std::time::Duration::from_secs(600));
    if !secret.is_empty() {
        req = req.bearer_auth(secret);
    }
    let resp = req.send().await?;
    let status = resp.status();
    let v: Value = resp.json().await?;
    if !status.is_success() {
        let msg = v["error"]["message"].as_str().or(v["error"].as_str()).unwrap_or("unknown error");
        anyhow::bail!("{} API {status}: {msg}", key.name);
    }
    Ok(from_openai_response(&v))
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

/// Turn one raw inbox note into a ticket an agent can pick up through MCP.
pub async fn triage_capture(state: &AppState, item_id: i64, on_message: impl FnMut(&Value)) -> anyhow::Result<String> {
    let instruction = format!(
        "Triage the quick capture item #{item_id}. Read it with get_item (look at the screenshots too) and call list_projects. Then update it with update_item:\n\
- project: keep it if the item already has one. Otherwise pick the project the note or the screenshots clearly refer to (name, app, window, file paths, UI). \
If you are not confident, leave it without a project and keep status \"inbox\".\n\
- kind (bug, idea, improvement or task), priority, and a short, specific title.\n\
- body: a clear, self-contained prompt that an AI coding agent can act on (context, what to do, expected result, what the screenshots show). \
The note was probably dictated: fix transcription errors from context. End the body with a section titled \"Original note\" (in the reply language) quoting the raw note verbatim as a blockquote.\n\
- status \"todo\" when a project is set.\n\
For an actionable ticket, add a mini-plan with set_plan. If list_items shows an open ticket of the same project that already covers it, \
set this one to \"wontfix\" with a body saying which item it duplicates.\n\
If the capture holds several unrelated requests, keep the first in this item and create the others with add_item (same project), each with its own prompt.\n\
Finally call add_comment on item #{item_id} with author \"assistant\" saying in one sentence that it was triaged automatically. Reply in one line."
    );
    let mut messages = vec![json!({"role": "user", "content": instruction})];
    run_loop(state, &system_prompt(state, None), &mut messages, on_message).await
}

/// Apply the developer's correction to a ticket, then have the assistant check its own work. Returns its verdict.
pub async fn revise_item(state: &AppState, item_id: i64, prompt: &str, mut on_message: impl FnMut(&Value), on_review: impl FnOnce()) -> anyhow::Result<String> {
    let system = system_prompt(state, None);
    let mut messages = vec![json!({"role": "user", "content": format!(
        "The developer wants item #{item_id} corrected. Read it with get_item (screenshots too), then apply the request with update_item, and set_plan if the plan is affected. \
Change only what the request calls for, and keep the \"Original note\" section untouched. Do not modify other items.\n\nRequest:\n{prompt}"
    )})];
    run_loop(state, &system, &mut messages, &mut on_message).await?;
    on_review();
    messages.push(json!({"role": "user", "content": format!(
        "Now check your own work: read item #{item_id} again with get_item and compare it with the request and the original note. \
Fix anything missing, wrong or invented with update_item or set_plan. Then reply with your honest assessment in one to three sentences: everything you changed on the ticket since the request, and what still looks uncertain."
    )}));
    run_loop(state, &system, &mut messages, &mut on_message).await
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
    fn translates_openai_round_trip() {
        let msgs = vec![
            json!({"role": "user", "content": "hi"}),
            json!({"role": "assistant", "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "ok"}, {"type": "tool_use", "id": "t1", "name": "list_projects", "input": {}}]}),
            json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "[]"}]}]}),
        ];
        let o = to_openai_messages("sys", &msgs);
        assert_eq!(o.len(), 4);
        assert_eq!(o[0]["role"], "system");
        assert_eq!(o[2]["tool_calls"][0]["function"]["name"], "list_projects");
        assert_eq!(o[3]["role"], "tool");
        assert_eq!(o[3]["content"], "[]");
        let r = from_openai_response(&json!({"choices": [{"message": {"content": null, "tool_calls": [{"id": "c", "function": {"name": "get_item", "arguments": "{\"id\":3}"}}]}}], "usage": {"prompt_tokens": 5, "completion_tokens": 2}}));
        assert_eq!(r["stop_reason"], "tool_use");
        assert_eq!(r["content"][0]["input"]["id"], 3);
        assert_eq!(r["usage"]["input_tokens"], 5);
    }

    #[test]
    fn expands_only_file_refs() {
        let v = json!([{"type": "text", "text": "a"}, image_ref("Z:/missing.png", "image/png")]);
        let e = expand_images(&v);
        assert_eq!(e[0]["text"], "a");
        assert_eq!(e[1]["type"], "text"); // missing file degrades to a note, not a broken request
    }
}
