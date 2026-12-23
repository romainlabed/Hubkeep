//! Local HTTP server: Claude Code hooks (`/hooks`), notification clicks (`/open`) and MCP (`/mcp`), bound to 127.0.0.1 only.
use crate::{convo, hooks, mcp, terminal, Shared};
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::Value;

/// Browsers can reach 127.0.0.1 too. Refuse anything that looks like a web page
/// (an Origin header) or a CORS "simple request" (non-JSON content type).
fn guard(headers: &HeaderMap) -> Result<(), Response> {
    if let Some(origin) = headers.get(header::ORIGIN) {
        let o = origin.to_str().unwrap_or("");
        if !(o.starts_with("http://127.0.0.1") || o.starts_with("http://localhost")) {
            return Err((StatusCode::FORBIDDEN, "origin not allowed").into_response());
        }
    }
    let ct = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !ct.starts_with("application/json") {
        return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, "expected application/json").into_response());
    }
    Ok(())
}

async fn hooks_route(State(state): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(r) = guard(&headers) {
        return r;
    }
    let Ok(ev) = serde_json::from_slice::<Value>(&body) else {
        return (StatusCode::BAD_REQUEST, "invalid json").into_response();
    };
    match hooks::handle(&state, &ev) {
        Ok(text) => text.into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

/// A notification was clicked (see `toast::forward_click`).
async fn open_route(State(state): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(r) = guard(&headers) {
        return r;
    }
    let sid = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["session_id"].as_str().map(str::to_string)).unwrap_or_default();
    tokio::task::spawn_blocking(move || terminal::clicked(&state, &sid));
    StatusCode::OK.into_response()
}

async fn mcp_route(State(state): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(r) = guard(&headers) {
        return r;
    }
    if !state.settings().mcp_enabled {
        return StatusCode::NOT_FOUND.into_response();
    }
    answer(state, body, None).await
}

/// The orchestrator's own server: only it knows the key.
async fn canvas_route(State(state): State<Shared>, Path(key): Path<String>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(r) = guard(&headers) {
        return r;
    }
    match convo::of_key(&state, &key) {
        Some(id) => answer(state, body, Some(id)).await,
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn answer(state: Shared, body: Bytes, orchestrator: Option<i64>) -> Response {
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "parse error"}}))).into_response();
    };
    let st = state.clone();
    // tools read files and lock the db: keep that off the async workers
    let reply = tokio::task::spawn_blocking(move || match &msg {
        Value::Array(batch) => {
            let out: Vec<Value> = batch.iter().filter_map(|m| mcp::handle(&st, m, orchestrator)).collect();
            if out.is_empty() { None } else { Some(Value::Array(out)) }
        }
        m => mcp::handle(&st, m, orchestrator),
    })
    .await
    .unwrap_or(None);
    match reply {
        Some(v) => Json(v).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

pub async fn serve(state: Shared) {
    let port = state.settings().port;
    let app = Router::new()
        .route("/hooks", post(hooks_route))
        .route("/open", post(open_route))
        .route("/mcp", post(mcp_route).get(|| async { StatusCode::METHOD_NOT_ALLOWED }).delete(|| async { StatusCode::METHOD_NOT_ALLOWED }))
        .route("/canvas/{key}", post(canvas_route).get(|| async { StatusCode::METHOD_NOT_ALLOWED }).delete(|| async { StatusCode::METHOD_NOT_ALLOWED }))
        .route("/health", get(|| async { "hubkeep" }))
        .with_state(state.clone());
    match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(listener) => {
            *state.server_error.write().unwrap() = None;
            if let Err(e) = axum::serve(listener, app).await {
                *state.server_error.write().unwrap() = Some(e.to_string());
            }
        }
        Err(e) => *state.server_error.write().unwrap() = Some(format!("port {port}: {e}")),
    }
}
