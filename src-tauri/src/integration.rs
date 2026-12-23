//! WSL detection, Claude Code hook installation, project import.
use crate::{db, launcher, paths, AppState, WslInfo};
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::process::Command;

const MARKER: &str = "/hooks?src=hubkeep";
/// (event, tools it is limited to)
const HOOK_EVENTS: &[(&str, Option<&str>)] = &[
    ("SessionStart", None),
    ("UserPromptSubmit", None),
    ("PreToolUse", Some("AskUserQuestion|ExitPlanMode")),
    ("PermissionRequest", None),
    ("Elicitation", None),
    ("Notification", None),
    ("Stop", None),
    ("StopFailure", None),
    ("SessionEnd", None),
];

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
    if let Err(e) = sync_hooks(state) {
        eprintln!("hooks: {e}");
    }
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
    for (ev, tools) in HOOK_EVENTS {
        let list = hooks.as_object_mut().unwrap().entry(*ev).or_insert_with(|| json!([]));
        if let Some(arr) = list.as_array_mut() {
            let mut group = json!({"hooks": [{"type": "command", "command": hook_command(port), "timeout": 5}]});
            if let Some(t) = tools {
                group["matcher"] = json!(t);
            }
            arr.push(group);
        }
    }
}

/// Every event is hooked and points at the current port (an older Hubkeep hooked fewer events).
fn has_all_hooks(settings: &Value, port: u16) -> bool {
    let cmd = hook_command(port);
    HOOK_EVENTS.iter().all(|(ev, tools)| {
        settings["hooks"][ev].as_array().is_some_and(|groups| {
            groups.iter().any(|g| g["matcher"].as_str() == *tools && g["hooks"].as_array().is_some_and(|hs| hs.iter().any(|h| h["command"] == cmd.as_str())))
        })
    })
}

pub fn hooks_installed(state: &AppState) -> bool {
    let settings = settings_file(state).ok().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|s| serde_json::from_str(&s).ok());
    settings.is_some_and(|v: Value| has_all_hooks(&v, state.settings().port))
}

/// Make ~/.claude/settings.json match the hooks_enabled setting (first launch, port change, toggle).
pub fn sync_hooks(state: &AppState) -> anyhow::Result<()> {
    // an isolated instance (HUBKEEP_DATA_DIR) must never touch the user's real Claude Code settings
    if std::env::var_os("HUBKEEP_DATA_DIR").is_some() {
        return Ok(());
    }
    let has_any = settings_file(state).ok().and_then(|p| std::fs::read_to_string(p).ok()).map_or(false, |s| s.contains(MARKER));
    match (state.settings().hooks_enabled, hooks_installed(state), has_any) {
        (true, false, _) => install_hooks(state).map(drop),
        (false, _, true) => uninstall_hooks(state).map(drop),
        _ => Ok(()),
    }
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
        if db::is_removed(&conn, &path) {
            continue;
        }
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

    #[test]
    fn installed_check_wants_every_event_on_the_current_port() {
        let mut v = json!({});
        add_hooks(&mut v, 40821);
        assert!(has_all_hooks(&v, 40821));
        assert!(!has_all_hooks(&v, 47821));
        assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "AskUserQuestion|ExitPlanMode");
        v["hooks"].as_object_mut().unwrap().remove("StopFailure"); // written by an older version
        assert!(!has_all_hooks(&v, 40821));
    }
}
