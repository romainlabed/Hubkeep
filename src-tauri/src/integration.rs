//! WSL detection, Claude Code hook/MCP installation, project import.
use crate::{db, launcher, paths, AppState, WslInfo};
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::process::Command;

const MARKER: &str = "/hooks?src=hubkeep";
pub const HOOK_EVENTS: &[&str] = &["SessionStart", "UserPromptSubmit", "Notification", "Stop", "SessionEnd"];

pub fn detect(distro: &str) -> WslInfo {
    let mut c = Command::new("wsl.exe");
    if !distro.is_empty() {
        c.args(["-d", distro]);
    }
    let out = c.args(["-e", "sh", "-c", "printf '%s\\n%s' \"$WSL_DISTRO_NAME\" \"$HOME\""]).creation_flags(launcher::CREATE_NO_WINDOW).output();
    match out {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout);
            let mut lines = text.lines();
            WslInfo { distro: lines.next().unwrap_or("").trim().into(), home: lines.next().unwrap_or("").trim().into(), error: None }
        }
        Ok(o) => WslInfo { error: Some(String::from_utf8_lossy(&o.stderr).replace('\0', "").trim().to_string()), ..Default::default() },
        Err(e) => WslInfo { error: Some(e.to_string()), ..Default::default() },
    }
}

pub fn detect_and_store(state: &AppState) {
    let info = detect(&state.settings().wsl_distro);
    // First run: suggest the usual project root if it exists.
    if !info.home.is_empty() && state.settings().roots.is_empty() {
        let candidate = format!("{}/ProjectDev", info.home);
        if std::path::Path::new(&paths::wsl_to_windows(&candidate, &info.distro)).is_dir() {
            let mut s = state.settings.write().unwrap();
            s.roots.push(candidate);
            let _ = s.save(&state.settings_path());
        }
    }
    *state.wsl.write().unwrap() = info;
    state.emit_changed();
}

fn settings_file(state: &AppState) -> anyhow::Result<std::path::PathBuf> {
    let w = state.wsl();
    anyhow::ensure!(!w.home.is_empty(), "WSL not detected: {}", w.error.unwrap_or_default());
    Ok(paths::wsl_to_windows(&format!("{}/.claude/settings.json", w.home), &w.distro).into())
}

pub fn hook_command(port: u16) -> String {
    format!("curl -s -m 3 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:{port}{MARKER}' || true")
}

/// Remove Hubkeep's hook entries from a Claude Code settings object, keep everything else.
pub fn strip_hooks(settings: &mut Value) {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else { return };
    for groups in hooks.values_mut() {
        if let Some(arr) = groups.as_array_mut() {
            for g in arr.iter_mut() {
                if let Some(hs) = g.get_mut("hooks").and_then(Value::as_array_mut) {
                    hs.retain(|h| !h["command"].as_str().unwrap_or("").contains(MARKER));
                }
            }
            arr.retain(|g| g["hooks"].as_array().map_or(true, |h| !h.is_empty()));
        }
    }
    hooks.retain(|_, v| v.as_array().map_or(true, |a| !a.is_empty()));
}

pub fn add_hooks(settings: &mut Value, port: u16) {
    strip_hooks(settings);
    if !settings.is_object() {
        *settings = json!({});
    }
    let hooks = settings.as_object_mut().unwrap().entry("hooks").or_insert_with(|| json!({}));
    if !hooks.is_object() {
        *hooks = json!({});
    }
    for ev in HOOK_EVENTS {
        let list = hooks.as_object_mut().unwrap().entry(*ev).or_insert_with(|| json!([]));
        if let Some(arr) = list.as_array_mut() {
            arr.push(json!({"hooks": [{"type": "command", "command": hook_command(port), "timeout": 5}]}));
        }
    }
}

pub fn hooks_installed(state: &AppState) -> bool {
    settings_file(state).ok().and_then(|p| std::fs::read_to_string(p).ok()).map_or(false, |s| s.contains(MARKER))
}

fn edit_settings(state: &AppState, f: impl FnOnce(&mut Value)) -> anyhow::Result<String> {
    let path = settings_file(state)?;
    let mut v: Value = match std::fs::read_to_string(&path) {
        Ok(s) => {
            // never overwrite a file we could not parse: the user would lose their settings
            let v = serde_json::from_str(&s).map_err(|e| anyhow::anyhow!("{} is not valid JSON ({e}); fix it first", path.display()))?;
            std::fs::write(path.with_extension("json.hubkeep-backup"), &s)?;
            v
        }
        Err(_) => {
            std::fs::create_dir_all(path.parent().unwrap())?;
            json!({})
        }
    };
    f(&mut v);
    std::fs::write(&path, serde_json::to_string_pretty(&v)?)?;
    Ok(path.display().to_string())
}

pub fn install_hooks(state: &AppState) -> anyhow::Result<String> {
    let port = state.settings().port;
    edit_settings(state, |v| add_hooks(v, port))
}

pub fn uninstall_hooks(state: &AppState) -> anyhow::Result<String> {
    edit_settings(state, strip_hooks)
}

pub fn register_mcp(state: &AppState) -> anyhow::Result<String> {
    let s = state.settings();
    let script = format!(
        "claude mcp remove --scope user hubkeep >/dev/null 2>&1; claude mcp add --scope user --transport http hubkeep http://127.0.0.1:{}/mcp",
        s.port
    );
    let out = launcher::wsl_command(state).args(["-e", &s.shell, "-lic", &script]).output()?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    anyhow::ensure!(out.status.success(), "claude mcp add failed: {text}");
    Ok(text.trim().to_string())
}

/// Register every git repository found under the configured roots (and group folders).
pub fn import_projects(state: &AppState) -> anyhow::Result<usize> {
    let s = state.settings();
    let mut found = vec![];
    let skip = |name: &str| name.starts_with('.') || name.ends_with(".worktrees") || s.ignored_folders.iter().any(|i| i == name);
    for root in &s.roots {
        let root = root.trim_end_matches('/');
        let Ok(entries) = std::fs::read_dir(state.win_path(root)) else { continue };
        for e in entries.flatten().filter(|e| e.path().is_dir()) {
            let name = e.file_name().to_string_lossy().to_string();
            if skip(&name) {
                continue;
            }
            if s.group_folders.contains(&name) {
                for sub in std::fs::read_dir(e.path()).into_iter().flatten().flatten().filter(|e| e.path().is_dir()) {
                    let sub_name = sub.file_name().to_string_lossy().to_string();
                    if !skip(&sub_name) && sub.path().join(".git").exists() {
                        found.push((format!("{root}/{name}/{sub_name}"), sub_name));
                    }
                }
            } else if e.path().join(".git").exists() {
                found.push((format!("{root}/{name}"), name));
            }
        }
    }
    let conn = state.db.lock().unwrap();
    let mut added = 0;
    for (path, name) in found {
        let before: i64 = conn.query_row("SELECT count(*) FROM projects", [], |r| r.get(0))?;
        db::ensure_project(&conn, &path, &name)?;
        let after: i64 = conn.query_row("SELECT count(*) FROM projects", [], |r| r.get(0))?;
        added += (after - before) as usize;
    }
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hooks_merge_keeps_user_entries() {
        let mut v = json!({
            "model": "opus",
            "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]}
        });
        add_hooks(&mut v, 1234);
        add_hooks(&mut v, 1234); // idempotent
        assert_eq!(v["model"], "opus");
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(v["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert!(v["hooks"]["SessionStart"][0]["hooks"][0]["command"].as_str().unwrap().contains("127.0.0.1:1234"));
        strip_hooks(&mut v);
        assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["command"], "say done");
        assert!(v["hooks"].get("SessionStart").is_none());
    }
}
