//! MCP servers of the three agents, read from and written to the agents' own settings, so that an agent started by
//! hand has them too. Secrets (headers, environment) stay in those files: the page only gets their names.
use crate::{agents, db, homes, launcher, paths, AppState};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{Hash, Hasher};
use toml_edit::{DocumentMut, Item, Table};

/// How to reach a server, whatever the agent.
#[derive(Clone, Debug, Default, PartialEq)]
struct Def {
    url: Option<String>,
    sse: bool, // the older transport, which only Claude knows
    headers: BTreeMap<String, String>,
    command: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
}

/// A server as an agent knows it.
struct Found {
    side: &'static str,
    agent: &'static str,
    path: Option<String>, // only in this folder; None: everywhere
    name: String,
    on: bool,
    raw: Value,
}

fn url_of(raw: &Value) -> Option<&str> {
    raw["url"].as_str().or(raw["serverUrl"].as_str())
}

fn args_of(raw: &Value) -> Vec<&str> {
    raw["args"].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

// ---------------------------------------------------------------- one server for both systems

/// Runs a command of the other system. What the shell's startup files print goes to stderr: only the server may
/// write on stdout.
const RUN: &str = r#"#!/bin/sh
# Written by Hubkeep: starts an MCP server for an agent of the other system (WSL or Windows).
if [ "$1" = --windows ]; then
  shift
  cd /mnt/c && exec /mnt/c/Windows/System32/cmd.exe /c "$@"
fi
s=$(getent passwd "$(id -un)" | cut -d: -f7)
case "$s" in */bash|*/zsh) ;; *) s=/bin/bash ;; esac
exec "$s" -lic 'exec "$@" >&3 3>&-' "$s" "$@" 3>&1 >&2
"#;
const RUN_FILE: &str = "/.hubkeep/mcp-run";

fn on_drive(command: &str) -> bool {
    command.as_bytes().get(1) == Some(&b':')
}

/// A Windows program, by its path in WSL.
fn windows_program(command: &str) -> bool {
    let c = command.to_lowercase();
    c.starts_with("/mnt/") && c.as_bytes().get(6) == Some(&b'/') && c.ends_with(".exe")
}

/// The command that really runs, without what makes it start from the other system.
fn inner(command: &str, args: &[String]) -> Option<(String, Vec<String>)> {
    let i = std::iter::once(command).chain(args.iter().map(String::as_str)).position(|a| a.ends_with(RUN_FILE))?;
    let mut rest = args[i..].iter().skip_while(|a| *a == "--windows").cloned();
    Some((rest.next()?, rest.collect()))
}

/// Command and arguments, the same whichever system they are written for.
fn launch(raw: &Value) -> (String, Vec<String>) {
    let args: Vec<String> = args_of(raw).into_iter().map(String::from).collect();
    let command = raw["command"].as_str().unwrap_or("?").to_string();
    let (mut command, mut args) = inner(&command, &args).unwrap_or((command, args));
    if ["cmd", "cmd.exe"].contains(&command.to_lowercase().as_str()) && args.len() > 1 && args[0].eq_ignore_ascii_case("/c") {
        command = args.remove(1);
        args.remove(0);
    }
    (if on_drive(&command) { paths::windows_to_wsl(&command) } else { command }, args)
}

/// The same server for agents of the other system, `side`: an address as is, a program started where it is installed.
fn bridge(d: &Def, side: &str, distro: &str, run: &str) -> anyhow::Result<Def> {
    if d.url.is_some() {
        return Ok(d.clone());
    }
    let mut out = d.clone();
    let passed = out.env.remove("WSLENV");
    if let Some((command, args)) = inner(&d.command, &d.args) {
        return Ok(Def { command, args, ..out });
    }
    // it asks for paths to be translated on the way: only its author knows what that means the other way round
    anyhow::ensure!(!passed.is_some_and(|w| w.contains('/')), "mcp_other_side");
    if side == "windows" && windows_program(&d.command) {
        out.command = paths::wsl_to_windows(&d.command, distro);
        return Ok(out);
    }
    if !out.env.is_empty() {
        // variables cross only when named here
        let names: Vec<&str> = out.env.keys().map(String::as_str).collect();
        let names = names.join(":");
        out.env.insert("WSLENV".into(), names);
    }
    let before: &[&str] = match side {
        "windows" => &["-d", distro, "-e", "sh", run],
        _ if on_drive(&d.command) && d.command.to_lowercase().ends_with(".exe") => {
            out.command = paths::windows_to_wsl(&d.command);
            return Ok(out);
        }
        _ => &[run, "--windows"],
    };
    out.command = if side == "windows" { "wsl.exe" } else { "sh" }.into();
    out.args = before.iter().map(|a| a.to_string()).collect();
    if d.command.to_lowercase().trim_end_matches(".exe") == "cmd" && side != "windows" && d.args.first().is_some_and(|a| a.eq_ignore_ascii_case("/c")) {
        out.args.extend(d.args[1..].iter().cloned());
    } else {
        out.args.push(d.command.clone());
        out.args.extend(d.args.iter().cloned());
    }
    Ok(out)
}

/// Same name and same address or command: the same server, for any agent on any system.
fn id_of(name: &str, raw: &Value) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let (command, args) = launch(raw);
    let command = if windows_program(&command) { command.to_lowercase() } else { command };
    (name, url_of(raw).map(|u| u.trim_end_matches('/')), command, args).hash(&mut h);
    format!("{:016x}", h.finish())
}

fn secret_word(s: &str) -> bool {
    let s = s.to_lowercase();
    ["token", "key", "secret", "passw", "auth", "bearer", "credential"].iter().any(|w| s.contains(w))
}

/// Address or command to show, without what looks like a secret.
fn shown(raw: &Value) -> String {
    if let Some(u) = url_of(raw) {
        let u = u.split(['?', '#']).next().unwrap_or(u);
        return match u.split_once("://") {
            Some((scheme, rest)) => {
                let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
                format!("{scheme}://{}{path}", host.rsplit('@').next().unwrap_or(host))
            }
            None => u.into(),
        };
    }
    let mut hide = false;
    let (command, args) = launch(raw);
    let args = args.iter().map(|a| {
        let masked = std::mem::replace(&mut hide, a.starts_with('-') && !a.contains('=') && secret_word(a));
        match a.split_once(['=', ':']) {
            _ if masked => "•••".to_string(),
            Some((k, _)) if secret_word(k) => format!("{k}=•••"),
            _ => a.to_string(),
        }
    });
    std::iter::once(command).chain(args).collect::<Vec<_>>().join(" ")
}

/// Read a definition to give it to another agent. Fails on what the others have no word for, rather than drop it.
fn parse(agent: &str, raw: &Value) -> anyhow::Result<Def> {
    let headers = if agent == "codex" { "http_headers" } else { "headers" };
    for (k, v) in raw.as_object().into_iter().flatten() {
        let known = ["type", "url", "serverUrl", "command", "args", "env", "enabled", "disabled", "tools", "startup_timeout_sec", "tool_timeout_sec"].contains(&k.as_str()) || k == headers;
        let empty = v.is_null() || v.as_array().is_some_and(Vec::is_empty) || v.as_object().is_some_and(Map::is_empty);
        anyhow::ensure!(known || empty, "mcp_field:{k}");
    }
    let map = |v: &Value| v.as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect();
    Ok(Def {
        url: url_of(raw).map(String::from),
        sse: raw["type"] == "sse",
        headers: map(&raw[headers]),
        command: raw["command"].as_str().unwrap_or("").into(),
        args: args_of(raw).into_iter().map(String::from).collect(),
        env: map(&raw["env"]),
    })
}

fn definition(agent: &str, d: &Def) -> anyhow::Result<Value> {
    anyhow::ensure!(!d.sse || agent == "claude", "mcp_sse");
    let mut v = match &d.url {
        Some(u) => json!({if agent == "antigravity" { "serverUrl" } else { "url" }: u, if agent == "codex" { "http_headers" } else { "headers" }: d.headers}),
        None => json!({"command": d.command, "args": d.args, "env": d.env}),
    };
    let o = v.as_object_mut().unwrap();
    o.retain(|_, v| v.as_object().is_none_or(|m| !m.is_empty()));
    if agent == "claude" {
        o.insert("type".into(), json!(if d.sse { "sse" } else if d.url.is_some() { "http" } else { "stdio" }));
    }
    Ok(v)
}

fn to_json(i: &Item) -> Value {
    if let Some(t) = i.as_table_like() {
        return Value::Object(t.iter().map(|(k, v)| (k.to_string(), to_json(v))).collect());
    }
    if let Some(a) = i.as_array() {
        return a.iter().map(|v| to_json(&Item::Value(v.clone()))).collect();
    }
    i.as_str().map(|s| json!(s)).or(i.as_bool().map(|b| json!(b))).or(i.as_integer().map(|n| json!(n))).or(i.as_float().map(|n| json!(n))).unwrap_or(Value::Null)
}

fn to_toml(v: &Value) -> Item {
    match v {
        Value::Object(o) => {
            let mut t = toml_edit::InlineTable::new();
            t.extend(o.iter().filter_map(|(k, v)| Some((k.as_str(), v.as_str()?))));
            toml_edit::value(t)
        }
        Value::Array(a) => toml_edit::value(a.iter().filter_map(Value::as_str).collect::<toml_edit::Array>()),
        Value::Bool(b) => toml_edit::value(*b),
        v => toml_edit::value(v.as_str().unwrap_or("")),
    }
}

// ---------------------------------------------------------------- the agents' files

fn folder(agent: &str) -> &'static str {
    match agent {
        "codex" => ".codex",
        "antigravity" => ".gemini",
        _ => ".claude",
    }
}

fn file(agent: &str) -> &'static str {
    match agent {
        "codex" => ".codex/config.toml",
        "antigravity" => ".gemini/config/mcp_config.json",
        _ => ".claude.json",
    }
}

fn parse_json(path: &str, text: &str) -> anyhow::Result<Value> {
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    // a file we cannot read is never written over: the user would lose their settings
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| anyhow::anyhow!("{path} is not valid JSON ({e}); fix it first"))?;
    anyhow::ensure!(v.is_object(), "{path} is not a JSON object; fix it first");
    Ok(v)
}

fn parse_toml(path: &str, text: &str) -> anyhow::Result<DocumentMut> {
    text.parse().map_err(|e| anyhow::anyhow!("{path} is not valid TOML ({e}); fix it first"))
}

fn read_json(state: &AppState, path: &str) -> anyhow::Result<Value> {
    parse_json(path, &homes::read(state, path)?)
}

fn denied(settings: &Value) -> Vec<&str> {
    settings["deniedMcpServers"].as_array().into_iter().flatten().filter_map(|d| d["serverName"].as_str()).collect()
}

fn entries(v: &Value) -> impl Iterator<Item = (String, Value)> + '_ {
    v.as_object().into_iter().flatten().filter(|(_, d)| d.is_object()).map(|(k, d)| (k.clone(), d.clone()))
}

fn codex_servers(state: &AppState, path: &str) -> anyhow::Result<Value> {
    Ok(parse_toml(path, &homes::read(state, path)?)?.get("mcp_servers").map(to_json).unwrap_or(Value::Null))
}

/// The servers an agent has everywhere, and for Claude those it keeps for one folder.
fn of_agent(state: &AppState, side: &'static str, home: &str, agent: &'static str) -> anyhow::Result<Vec<Found>> {
    let path = format!("{home}/{}", file(agent));
    let found = |path: Option<&str>, name: String, on: bool, raw: Value| Found { side, agent, path: path.map(String::from), name, on, raw };
    Ok(match agent {
        "codex" => entries(&codex_servers(state, &path)?).map(|(n, d)| found(None, n, d["enabled"] != false, d)).collect(),
        "antigravity" => entries(&read_json(state, &path)?["mcpServers"]).map(|(n, d)| found(None, n, d["disabled"] != true, d)).collect(),
        _ => {
            let (all, settings) = (read_json(state, &path)?, read_json(state, &format!("{home}/.claude/settings.json"))?);
            let off = denied(&settings);
            let mut out: Vec<Found> = entries(&all["mcpServers"]).map(|(n, d)| found(None, n.clone(), !off.contains(&n.as_str()), d)).collect();
            for (folder, p) in all["projects"].as_object().into_iter().flatten() {
                out.extend(entries(&p["mcpServers"]).map(|(n, d)| found(Some(folder), n.clone(), !off.contains(&n.as_str()), d)));
            }
            out
        }
    })
}

/// The servers written in a project's own files.
fn of_project(state: &AppState, path: &str) -> anyhow::Result<Vec<Found>> {
    let found = |agent, (name, raw): (String, Value)| Found { side: "wsl", agent, path: Some(path.into()), name, on: raw["enabled"] != false && raw["disabled"] != true, raw };
    let mut out: Vec<Found> = entries(&read_json(state, &format!("{path}/.mcp.json"))?["mcpServers"]).map(|e| found("claude", e)).collect();
    out.extend(entries(&codex_servers(state, &format!("{path}/.codex/config.toml"))?).map(|e| found("codex", e)));
    out.extend(entries(&read_json(state, &format!("{path}/.agents/mcp_config.json"))?["mcpServers"]).map(|e| found("antigravity", e)));
    Ok(out)
}

/// Agents that were used on this side: the others get nothing written.
fn present(state: &AppState, home: &str) -> Vec<&'static str> {
    agents::AGENTS.iter().copied().filter(|a| std::path::Path::new(&state.win_path(&format!("{home}/{}", folder(a)))).is_dir()).collect()
}

/// Everything found, and what could not be read.
fn scan(state: &AppState) -> (Vec<Found>, Vec<String>) {
    let (mut out, mut errors) = (vec![], vec![]);
    let mut add = |r: anyhow::Result<Vec<Found>>| match r {
        Ok(l) => out.extend(l),
        Err(e) => errors.push(e.to_string()),
    };
    for (side, home) in homes::homes(state) {
        for agent in present(state, &home) {
            add(of_agent(state, side, &home, agent));
        }
    }
    let projects = db::query(&state.db.lock().unwrap(), "SELECT path FROM projects", &[]);
    for p in projects.iter().flatten() {
        add(of_project(state, p["path"].as_str().unwrap_or("")));
    }
    (out, errors)
}

pub fn list(state: &AppState) -> Value {
    let (found, errors) = scan(state);
    let mut servers: BTreeMap<(String, String), Value> = BTreeMap::new();
    for f in &found {
        let id = id_of(&f.name, &f.raw);
        let v = servers.entry((f.name.to_lowercase(), id.clone())).or_insert_with(|| json!({"id": id, "name": f.name, "remote": url_of(&f.raw).is_some(), "target": shown(&f.raw), "secrets": [], "on": {}, "places": []}));
        for k in ["headers", "http_headers", "env"].iter().flat_map(|k| f.raw[*k].as_object()).flat_map(Map::keys).filter(|k| *k != "WSLENV") {
            if !v["secrets"].as_array().unwrap().iter().any(|s| s == k) {
                v["secrets"].as_array_mut().unwrap().push(json!(k));
            }
        }
        match &f.path {
            None => v["on"][f.side][f.agent] = json!(f.on),
            Some(p) => v["places"].as_array_mut().unwrap().push(json!({"side": f.side, "agent": f.agent, "path": p})),
        }
    }
    let sides: Vec<Value> = homes::homes(state).iter().map(|(s, h)| json!({"side": s, "agents": present(state, h)})).filter(|s| s["agents"] != json!([])).collect();
    json!({"sides": sides, "servers": servers.into_values().collect::<Vec<_>>(), "errors": errors})
}

// ---------------------------------------------------------------- changes

/// Change one of the agents' files. `.claude.json` is rewritten all the time by running Claude Codes: take the lock they use.
fn edit(state: &AppState, path: &str, f: impl FnOnce(&str) -> anyhow::Result<String>) -> anyhow::Result<()> {
    let lock = path.ends_with("/.claude.json").then(|| state.win_path(&format!("{path}.lock")));
    if let Some(l) = &lock {
        let start = std::time::Instant::now();
        while let Err(e) = std::fs::create_dir(l) {
            anyhow::ensure!(e.kind() == std::io::ErrorKind::AlreadyExists, "{path}: {e}");
            anyhow::ensure!(start.elapsed().as_secs() < 5, "{path} is in use, try again");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
    let done = (|| {
        let old = homes::read(state, path)?;
        let new = f(&old)?;
        if new != old { homes::write(state, path, &new, &format!("{path}.hubkeep-backup")) } else { Ok(()) }
    })();
    if let Some(l) = &lock {
        let _ = std::fs::remove_dir(l);
    }
    done
}

fn edit_json(state: &AppState, path: &str, f: impl FnOnce(&mut Value)) -> anyhow::Result<()> {
    edit(state, path, |old| {
        let before = parse_json(path, old)?;
        let mut v = before.clone();
        f(&mut v);
        Ok(if v == before { old.into() } else { serde_json::to_string_pretty(&v)? })
    })
}

/// Turn a server on or off for Claude everywhere, its definition and its sign-in kept.
fn deny(v: &mut Value, name: &str, off: bool) {
    if !off && !denied(v).contains(&name) {
        return;
    }
    if !v["deniedMcpServers"].is_array() {
        v["deniedMcpServers"] = json!([]);
    }
    let list = v["deniedMcpServers"].as_array_mut().unwrap();
    list.retain(|d| d["serverName"] != name);
    if off {
        list.push(json!({"serverName": name}));
    } else if list.is_empty() {
        v.as_object_mut().unwrap().remove("deniedMcpServers");
    }
}

enum Change<'a> {
    Put(&'a Def),
    Switch(bool),
    Remove,
}

fn change_json(agent: &str, v: &mut Value, name: &str, c: &Change) -> anyhow::Result<()> {
    if !v["mcpServers"].is_object() {
        v["mcpServers"] = json!({});
    }
    let all = v["mcpServers"].as_object_mut().unwrap();
    match c {
        Change::Put(d) => drop(all.insert(name.into(), definition(agent, d)?)),
        Change::Switch(on) => all[name]["disabled"] = json!(!on),
        Change::Remove => drop(all.remove(name)),
    }
    Ok(())
}

fn change_toml(doc: &mut DocumentMut, name: &str, c: &Change) -> anyhow::Result<()> {
    let all = doc.entry("mcp_servers").or_insert_with(|| {
        let mut t = Table::new();
        t.set_implicit(true);
        Item::Table(t)
    });
    let all = all.as_table_like_mut().ok_or_else(|| anyhow::anyhow!("mcp_servers is not a table in config.toml"))?;
    match c {
        Change::Put(d) => {
            let v = definition("codex", d)?;
            let mut t = Table::new();
            for (k, x) in v.as_object().unwrap() {
                t.insert(k, to_toml(x));
            }
            all.insert(name, Item::Table(t));
        }
        Change::Switch(on) => {
            let t = all.get_mut(name).and_then(Item::as_table_like_mut).ok_or_else(|| anyhow::anyhow!("unknown server {name}"))?;
            t.insert("enabled", toml_edit::value(*on));
        }
        Change::Remove => drop(all.remove(name)),
    }
    Ok(())
}

fn change(state: &AppState, home: &str, agent: &str, name: &str, c: Change) -> anyhow::Result<()> {
    let path = format!("{home}/{}", file(agent));
    if agent == "claude" {
        if !matches!(c, Change::Switch(_)) {
            let mut failed = Ok(());
            edit_json(state, &path, |v| failed = change_json(agent, v, name, &c))?;
            failed?;
        }
        let off = matches!(c, Change::Switch(false));
        return edit_json(state, &format!("{home}/.claude/settings.json"), |v| deny(v, name, off));
    }
    if agent == "codex" {
        return edit(state, &path, |old| {
            let mut doc = parse_toml(&path, old)?;
            change_toml(&mut doc, name, &c)?;
            Ok(doc.to_string())
        });
    }
    let mut failed = Ok(());
    edit_json(state, &path, |v| failed = change_json(agent, v, name, &c))?;
    failed
}

/// Codex accepts nothing else, and names end up on command lines.
fn check_name(name: &str) -> anyhow::Result<()> {
    let ok = !name.is_empty() && name.len() <= 64 && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    anyhow::ensure!(ok, "mcp_name");
    Ok(())
}

/// Write a definition for an agent, with the script it may need.
fn put(state: &AppState, home: &str, agent: &str, name: &str, d: &Def) -> anyhow::Result<()> {
    if let Some(run) = d.args.iter().find(|a| a.ends_with(RUN_FILE)) {
        if homes::read(state, run)? != RUN {
            homes::write(state, run, RUN, &format!("{run}.hubkeep-backup"))?;
        }
    }
    change(state, home, agent, name, Change::Put(d))
}

/// A definition of one system for an agent of another.
fn cross(state: &AppState, d: &Def, side: &str) -> anyhow::Result<Def> {
    bridge(d, side, &state.distro(), &format!("{}{RUN_FILE}", homes::home(state, "wsl")?))
}

#[derive(serde::Deserialize)]
pub struct Target {
    side: String,
    agent: String,
}

/// Give a server to agents, or take it away. The first time, its definition is copied from where it is known.
/// One that fails does not stop the others: returns those that failed.
pub fn switch(state: &AppState, id: &str, targets: &[Target], on: bool) -> anyhow::Result<Vec<Value>> {
    let (found, _) = scan(state);
    let same: Vec<&Found> = found.iter().filter(|f| id_of(&f.name, &f.raw) == id).collect();
    let name = same.first().map(|f| f.name.clone()).ok_or_else(|| anyhow::anyhow!("mcp_unknown"))?;
    let one = |side: &str, agent: &str| -> anyhow::Result<()> {
        let home = homes::home(state, side)?;
        anyhow::ensure!(present(state, &home).contains(&agent), "unknown agent {agent}");
        let there = |f: &Found| f.side == side && f.agent == agent && f.path.is_none();
        if same.iter().any(|f| there(f)) {
            return change(state, &home, agent, &name, Change::Switch(on));
        }
        if !on {
            return Ok(());
        }
        check_name(&name)?;
        anyhow::ensure!(!found.iter().any(|f| there(f) && f.name == name), "mcp_taken");
        let near = same.iter().filter(|f| f.side == side).map(|f| parse(f.agent, &f.raw));
        let far = same.iter().filter(|f| f.side != side).map(|f| cross(state, &parse(f.agent, &f.raw)?, side));
        let mut first = None;
        for d in near.chain(far) {
            match d.and_then(|d| put(state, &home, agent, &name, &d)) {
                Ok(()) => return Ok(()),
                Err(e) => first = first.or(Some(e)),
            }
        }
        Err(first.unwrap())
    };
    Ok(targets.iter().filter_map(|t| one(&t.side, &t.agent).err().map(|e| json!({"side": t.side, "agent": t.agent, "error": e.to_string()}))).collect())
}

/// Remove a server from the settings of every agent. Those of a single folder are left alone.
pub fn remove(state: &AppState, id: &str) -> anyhow::Result<()> {
    for f in scan(state).0.iter().filter(|f| f.path.is_none() && id_of(&f.name, &f.raw) == id) {
        change(state, &homes::home(state, f.side)?, f.agent, &f.name, Change::Remove)?;
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct New {
    name: String,
    agents: Vec<String>,
    target: String,      // address, or command line
    values: Vec<String>, // "Header: value" or "VARIABLE=value"
}

/// Split a command line like a shell does, without running anything.
fn words(line: &str) -> anyhow::Result<Vec<String>> {
    let (mut out, mut word, mut quote) = (vec![], None::<String>, None);
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match (c, quote) {
            (c, Some(q)) if c == q => quote = None,
            ('"' | '\'', None) => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            // only before a quote or a space: Windows paths keep theirs
            ('\\', q) if q != Some('\'') && chars.peek().is_some_and(|n| *n == '"' || (q.is_none() && *n == ' ')) => word.get_or_insert_default().push(chars.next().unwrap()),
            (c, None) if c.is_whitespace() => out.extend(word.take()),
            (c, _) => word.get_or_insert_default().push(c),
        }
    }
    anyhow::ensure!(quote.is_none(), "mcp_quote");
    out.extend(word);
    Ok(out)
}

impl New {
    fn def(&self) -> anyhow::Result<Def> {
        let target = self.target.trim();
        let remote = target.starts_with("http://") || target.starts_with("https://");
        let mut values = BTreeMap::new();
        for l in self.values.iter().map(|l| l.trim()).filter(|l| !l.is_empty()) {
            let (k, v) = l.split_once(if remote { ':' } else { '=' }).filter(|(k, _)| !k.trim().is_empty()).ok_or_else(|| anyhow::anyhow!("mcp_value:{}", l.split([':', '=', ' ']).next().unwrap_or("")))?;
            values.insert(k.trim().to_string(), v.trim().to_string());
        }
        if remote {
            return Ok(Def { url: Some(target.into()), headers: values, ..Default::default() });
        }
        let mut w = words(target)?.into_iter();
        let command = w.next().ok_or_else(|| anyhow::anyhow!("mcp_target"))?;
        Ok(Def { command, args: w.collect(), env: values, ..Default::default() })
    }
}

/// Add a server for agents of both systems. A command is one of Windows when it looks like it, else one of WSL.
pub fn add(state: &AppState, n: &New) -> anyhow::Result<()> {
    check_name(&n.name)?;
    let def = n.def()?;
    let c = def.command.to_lowercase();
    let from = if on_drive(&c) || windows_program(&c) || [".exe", ".cmd", ".bat"].iter().any(|x| c.ends_with(x)) || c == "cmd" { "windows" } else { "wsl" };
    // a Windows program given by its WSL path is written as Windows knows it
    let def = if from == "windows" && windows_program(&def.command) { cross(state, &def, "windows")? } else { def };
    let mut todo = vec![];
    // looked at first, for all of them: no half-done addition
    let (found, _) = scan(state);
    for (side, home) in homes::homes(state) {
        let d = if side == from { def.clone() } else { cross(state, &def, side)? };
        for agent in present(state, &home).into_iter().filter(|a| n.agents.iter().any(|x| x == a)) {
            anyhow::ensure!(!found.iter().any(|f| f.side == side && f.path.is_none() && f.agent == agent && f.name == n.name), "mcp_taken");
            todo.push((home.clone(), agent, d.clone()));
        }
    }
    anyhow::ensure!(!todo.is_empty(), "mcp_agents");
    todo.iter().try_for_each(|(home, agent, d)| put(state, home, agent, &n.name, d))
}

/// Sign in to a server, in a terminal: the agent opens the browser itself.
pub fn login(state: &AppState, side: &str, agent: &str, name: &str) -> anyhow::Result<()> {
    check_name(name)?;
    let command = match agent {
        "claude" | "codex" => format!("{agent} mcp login {name}"),
        _ => "agy".to_string(), // signs in from its own /mcp screen
    };
    let title = format!("MCP {name}");
    launcher::run(&match side {
        "windows" => format!(r#"wt.exe -w 0 nt --title "{title}" cmd.exe /k {command}"#),
        _ => format!(r#"wt.exe -w 0 nt --title "{title}" wsl.exe -d {} --cd ~ -- {} -lic "{command}""#, state.distro(), state.settings().shell),
    })
}

// ---------------------------------------------------------------- per project and per conversation

fn names(v: &Value) -> Vec<String> {
    v.as_str().and_then(|t| serde_json::from_str(t).ok()).unwrap_or_default()
}

fn project(state: &AppState, id: Option<i64>) -> anyhow::Result<(Option<String>, Vec<String>)> {
    let Some(id) = id else { return Ok((None, vec![])) };
    let p = db::query_one(&state.db.lock().unwrap(), "SELECT path, mcp_off FROM projects WHERE id = ?1", &[&id])?.ok_or_else(|| anyhow::anyhow!("unknown project {id}"))?;
    Ok((p["path"].as_str().map(String::from), names(&p["mcp_off"])))
}

/// The servers of the agents Hubkeep starts (in WSL) in a project, or anywhere.
fn reachable(state: &AppState, path: Option<&str>) -> anyhow::Result<Vec<Found>> {
    let home = homes::home(state, "wsl")?;
    let mut out = vec![];
    for agent in present(state, &home) {
        out.extend(of_agent(state, "wsl", &home, agent)?.into_iter().filter(|f| f.path.is_none() || f.path.as_deref() == path));
    }
    if let Some(p) = path {
        out.extend(of_project(state, p)?);
    }
    Ok(out)
}

/// By name: the agents that have it, those where it is on, and whether the project leaves it on.
pub fn for_project(state: &AppState, id: Option<i64>) -> anyhow::Result<Vec<Value>> {
    let (path, off) = project(state, id)?;
    let mut out: BTreeMap<String, (BTreeSet<&str>, BTreeSet<&str>)> = BTreeMap::new();
    for f in reachable(state, path.as_deref())? {
        let e = out.entry(f.name).or_default();
        e.0.insert(f.agent);
        if f.on {
            e.1.insert(f.agent);
        }
    }
    Ok(out.into_iter().map(|(n, (has, on))| json!({"on": !off.contains(&n), "agents": has, "active": on, "name": n})).collect())
}

pub fn set_project(state: &AppState, ids: &[i64], name: &str, on: bool) -> anyhow::Result<()> {
    for id in ids {
        let (_, mut off) = project(state, Some(*id))?;
        off.retain(|n| n != name);
        if !on {
            off.push(name.into());
        }
        state.db.lock().unwrap().execute("UPDATE projects SET mcp_off = ?1 WHERE id = ?2", (json!(off).to_string(), id))?;
    }
    Ok(())
}

/// What the conversation says wins over the project.
fn resolve(project_off: &[String], chosen: &Map<String, Value>) -> Vec<String> {
    let mut off: Vec<String> = project_off.iter().filter(|n| chosen.get(*n) != Some(&json!(true))).cloned().collect();
    off.extend(chosen.iter().filter(|(n, on)| **on == json!(false) && !project_off.contains(n)).map(|(n, _)| n.clone()));
    off
}

/// Servers to keep from an agent that starts in a conversation.
pub fn off_for(state: &AppState, agent: &str, project_id: Option<i64>, chosen: &str) -> anyhow::Result<Vec<String>> {
    let (path, off) = project(state, project_id)?;
    let mut off = resolve(&off, &serde_json::from_str(chosen).unwrap_or_default());
    if agent == "codex" && !off.is_empty() {
        // Codex refuses to start on the name of a server it does not have
        let known = reachable(state, path.as_deref())?;
        off.retain(|n| known.iter().any(|f| f.agent == "codex" && f.name == *n));
    }
    Ok(off)
}

/// Claude Code's setting that keeps servers away for one session.
pub fn claude_settings(off: &[String]) -> Value {
    json!({"deniedMcpServers": off.iter().map(|n| json!({"serverName": n})).collect::<Vec<_>>()})
}

/// The project's choice as a settings file for Claude Code; None when it keeps every server.
pub fn settings_file(state: &AppState, project_id: Option<i64>) -> anyhow::Result<Option<String>> {
    let off = off_for(state, "claude", project_id, "")?;
    if off.is_empty() {
        return Ok(None);
    }
    let file = state.data_dir.join("prompts").join(format!("mcp-{}.json", project_id.unwrap_or(0)));
    std::fs::write(&file, claude_settings(&off).to_string())?;
    let file = paths::windows_to_wsl(&file.to_string_lossy());
    anyhow::ensure!(paths::safe_for_command(&file), "unsupported characters in {file}");
    Ok(Some(file))
}

/// Add the project's choice to a command that opens Claude in a terminal.
pub fn for_terminal(state: &AppState, project_id: Option<i64>, command: String) -> anyhow::Result<String> {
    Ok(settings_file(state, project_id)?.map_or(command.clone(), |f| with_settings(&command, &f)))
}

fn with_settings(command: &str, file: &str) -> String {
    command.replacen("\"claude ", &format!("\"claude --settings '{file}' "), 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_between_agents() {
        let claude = json!({"type": "http", "url": "https://x.dev/mcp", "headers": {"Authorization": "Bearer t"}});
        let d = parse("claude", &claude).unwrap();
        assert_eq!(definition("codex", &d).unwrap(), json!({"url": "https://x.dev/mcp", "http_headers": {"Authorization": "Bearer t"}}));
        let agy = definition("antigravity", &d).unwrap();
        assert_eq!(agy, json!({"serverUrl": "https://x.dev/mcp", "headers": {"Authorization": "Bearer t"}}));
        assert_eq!(definition("claude", &parse("antigravity", &agy).unwrap()).unwrap(), claude);
        assert_eq!(id_of("a", &claude), id_of("a", &agy));
        let local = json!({"command": "npx", "args": ["-y", "x"], "env": {}, "enabled": false, "startup_timeout_sec": 5});
        assert_eq!(definition("claude", &parse("codex", &local).unwrap()).unwrap(), json!({"type": "stdio", "command": "npx", "args": ["-y", "x"]}));
        // never dropped in silence
        assert_eq!(parse("codex", &json!({"url": "u", "bearer_token_env_var": "T"})).unwrap_err().to_string(), "mcp_field:bearer_token_env_var");
        assert!(definition("codex", &parse("claude", &json!({"type": "sse", "url": "u"})).unwrap()).is_err());
    }

    #[test]
    fn one_server_for_both_systems() {
        let run = "/home/u/.hubkeep/mcp-run";
        let raw = |d: &Def| definition("claude", d).unwrap();
        let env: BTreeMap<String, String> = [("A".to_string(), "1".to_string()), ("B".to_string(), "2".to_string())].into();
        let to = |d: &Def, side| bridge(d, side, "Ubuntu", run).unwrap();
        let npx = Def { command: "npx".into(), args: vec!["-y".into(), "a b".into()], env, ..Default::default() };
        // from WSL to Windows, and back
        let w = to(&npx, "windows");
        assert_eq!((w.command.as_str(), w.args.join("|").as_str()), ("wsl.exe", "-d|Ubuntu|-e|sh|/home/u/.hubkeep/mcp-run|npx|-y|a b"));
        assert_eq!(w.env["WSLENV"], "A:B");
        assert_eq!(to(&w, "wsl"), npx);
        assert_eq!(id_of("x", &raw(&w)), id_of("x", &raw(&npx)));
        assert_eq!(shown(&raw(&w)), "npx -y a b");
        // from Windows to WSL, and back
        let cmd = Def { command: "cmd".into(), args: vec!["/c".into(), "npx".into(), "-y".into(), "a b".into()], env: npx.env.clone(), ..Default::default() };
        let l = to(&cmd, "wsl");
        assert_eq!((l.command.as_str(), l.args.join("|").as_str()), ("sh", "/home/u/.hubkeep/mcp-run|--windows|npx|-y|a b"));
        assert_eq!(id_of("x", &raw(&l)), id_of("x", &raw(&cmd)));
        // a Windows program needs no help
        let exe = Def { command: r"C:\P f\Srv.exe".into(), args: vec!["mcp".into()], ..Default::default() };
        let l = to(&exe, "wsl");
        assert_eq!((l.command.as_str(), l.args.len()), ("/mnt/c/P f/Srv.exe", 1));
        assert_eq!(to(&l, "windows"), exe);
        assert_eq!(id_of("x", &raw(&l)), id_of("x", &raw(&exe)));
        // translated paths cannot be guessed the other way round
        let odd = Def { env: [("WSLENV".to_string(), "A/p".to_string())].into(), ..npx.clone() };
        assert!(bridge(&odd, "windows", "Ubuntu", run).is_err());
    }

    #[test]
    fn hides_secrets() {
        assert_eq!(shown(&json!({"url": "https://me:pw@x.dev/mcp?key=abc"})), "https://x.dev/mcp");
        assert_eq!(shown(&json!({"command": "srv", "args": ["--api-key", "abc", "--port", "3", "--token=abc", "Authorization: Bearer x"]})), "srv --api-key ••• --port 3 --token=••• Authorization=•••");
    }

    #[test]
    fn edits_codex_settings_and_keeps_the_rest() {
        let mut doc = parse_toml("f", "# mine\nmodel = \"x\"\n\n[mcp_servers.a]\nurl = \"https://a\" # here\n").unwrap();
        change_toml(&mut doc, "a", &Change::Switch(false)).unwrap();
        let d = Def { command: "npx".into(), args: vec!["-y".into()], env: [("K".to_string(), "v".to_string())].into(), ..Default::default() };
        change_toml(&mut doc, "b", &Change::Put(&d)).unwrap();
        let text = doc.to_string();
        assert!(text.contains("# mine") && text.contains("# here") && text.contains("enabled = false"), "{text}");
        assert_eq!(parse("codex", &to_json(&parse_toml("f", &text).unwrap()["mcp_servers"]["b"])).unwrap(), d);
        change_toml(&mut doc, "b", &Change::Remove).unwrap();
        assert!(!doc.to_string().contains("npx"));
        // an empty file, and one that cannot be read
        let mut empty = parse_toml("f", "").unwrap();
        change_toml(&mut empty, "b", &Change::Put(&d)).unwrap();
        assert!(empty.to_string().starts_with("[mcp_servers.b]"), "{empty}");
        assert!(parse_toml("f", "a = ").is_err() && parse_json("f", "{").is_err() && parse_json("f", "[]").is_err());
        assert_eq!(parse_json("f", "").unwrap(), json!({}));
    }

    #[test]
    fn denies_by_name_and_keeps_other_entries() {
        let mut v = json!({"model": "opus", "deniedMcpServers": [{"serverUrl": "https://bad/*"}]});
        deny(&mut v, "a", true);
        deny(&mut v, "a", true);
        assert_eq!(v["deniedMcpServers"], json!([{"serverUrl": "https://bad/*"}, {"serverName": "a"}]));
        deny(&mut v, "a", false);
        assert_eq!(v, json!({"model": "opus", "deniedMcpServers": [{"serverUrl": "https://bad/*"}]}));
        let mut none = json!({});
        deny(&mut none, "a", false);
        assert_eq!(none, json!({}));
    }

    #[test]
    fn splits_command_lines() {
        assert_eq!(words(r#"npx -y "a b" 'c "d"' C:\x\y e\ f """#).unwrap(), ["npx", "-y", "a b", "c \"d\"", r"C:\x\y", "e f", ""]);
        assert!(words("a \"b").is_err());
    }

    #[test]
    fn conversation_wins_over_project() {
        let chosen = json!({"a": true, "c": false, "d": true}).as_object().unwrap().clone();
        assert_eq!(resolve(&["a".into(), "b".into()], &chosen), ["b", "c"]);
        assert_eq!(with_settings(r#"wt.exe zsh -lic "claude --resume x""#, "/f.json"), r#"wt.exe zsh -lic "claude --settings '/f.json' --resume x""#);
    }
}
