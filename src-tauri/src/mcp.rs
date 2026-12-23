//! Minimal MCP server over streamable HTTP (JSON responses, no SSE): initialize, ping, tools/list, tools/call.
use crate::{runs, tools, workspace, Shared};
use base64::Engine;
use serde_json::{json, Value};

const INSTRUCTIONS: &str = "Hubkeep is the developer's hub for all their projects and agents. \
At session start Hubkeep gives you a session_id: call report_task with it when you begin a task, with your time estimate (minutes_min, minutes_max). \
Use get_project_context before planning work, add_item to record bugs/ideas/improvements you notice, \
set_plan to attach a mini-plan, and update_item to move items to doing, then to review when finished (the developer moves them to done). \
Before taking a ticket, check list_sessions and claim it with claim_item so other agents leave it alone; \
log progress with add_comment, and use notify_user only for results worth keeping in the notification panel. \
If a project has neither logo nor color yet, set them with set_project_logo.";

fn to_mcp_content(blocks: Vec<tools::Block>) -> Vec<Value> {
    blocks
        .into_iter()
        .map(|b| match b {
            tools::Block::Text(t) => json!({"type": "text", "text": t}),
            tools::Block::Image { mime, path } => match std::fs::read(&path) {
                Ok(bytes) => json!({"type": "image", "mimeType": mime, "data": base64::engine::general_purpose::STANDARD.encode(bytes)}),
                Err(_) => json!({"type": "text", "text": format!("[image {path} unavailable]")}),
            },
        })
        .collect()
}

/// Handle one JSON-RPC message. `None` means it was a notification (no response body).
/// `orchestrator`: the conversation that has the workspace tools as well.
pub fn handle(state: &Shared, msg: &Value, orchestrator: Option<i64>) -> Option<Value> {
    let id = msg.get("id")?.clone();
    let method = msg["method"].as_str().unwrap_or("");
    let params = &msg["params"];
    let disabled = state.settings().mcp_disabled_tools;
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": {"tools": {"listChanged": false}},
            "serverInfo": {"name": "hubkeep", "version": env!("CARGO_PKG_VERSION")},
            "instructions": if orchestrator.is_some() { workspace::INSTRUCTIONS } else { INSTRUCTIONS },
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({
            "tools": orchestrator.map(|_| workspace::definitions()).unwrap_or_default().into_iter().chain(tools::definitions()).filter(|d| !disabled.iter().any(|x| x == d.0)).map(|(name, description, schema)| json!({
                "name": name, "description": description, "inputSchema": schema
            })).collect::<Vec<_>>()
        })),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let own = orchestrator.and_then(|me| workspace::call(state, me, name, &args));
            Ok(match if let Some(done) = own { done } else if disabled.iter().any(|x| x == name) { Err(anyhow::anyhow!("tool {name} is disabled in Hubkeep settings")) } else { tools::call(state, name, &args) } {
                Ok(blocks) => {
                    runs::after_tool(state, name, &args, &blocks);
                    json!({"content": to_mcp_content(blocks), "isError": false})
                }
                Err(e) => json!({"content": [{"type": "text", "text": e.to_string()}], "isError": true}),
            })
        }
        _ => Err(json!({"code": -32601, "message": format!("method not found: {method}")})),
    };
    Some(match result {
        Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
        Err(e) => json!({"jsonrpc": "2.0", "id": id, "error": e}),
    })
}
