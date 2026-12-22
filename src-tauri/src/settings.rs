use serde::{Deserialize, Serialize};
use std::path::Path;

/// An assistant API key. The secret itself lives in the Windows Credential Manager, never here.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AiKey {
    pub id: String,
    pub name: String,
    pub provider: String, // anthropic | openai (any OpenAI-compatible API: OpenAI, Gemini, Mistral, OpenRouter, Ollama…)
    pub base_url: String, // openai only
    pub model: String,    // empty = the Assistant model settings (anthropic only)
}

const CAPTURE_SHORTCUT: &str = "CommandOrControl+Shift+H";
const SCREENSHOT_SHORTCUT: &str = "CommandOrControl+Shift+J";

const OLD_RESUME: &str = r#"wt.exe -w 0 nt --title "{title}" wsl.exe -d {distro} --cd "{cwd}" -- {shell} -lic "claude --resume {session}""#;
const OLD_LAUNCH: &str = r#"wt.exe -w 0 nt --title "{title}" wsl.exe -d {distro} --cd "{cwd}" -- {shell} -lic "claude \"$(cat '{prompt_file}')\"""#;

/// Every user-tunable knob. `#[serde(default)]` lets old settings files load after new fields are added.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    // Appearance
    pub theme: String, // system | light | dark
    pub accent: String,
    pub language: String, // fr | en
    pub density: String,  // comfortable | compact
    pub font_size: u32,
    // General
    pub close_to_tray: bool,
    pub autostart: bool,
    pub start_minimized: bool,
    pub capture_shortcut: String,
    pub capture_screenshot_shortcut: String, // opens the Windows snipping tool first, the shot is attached
    pub capture_keys: Vec<String>, // key combos sent once the capture window is open (e.g. start a dictation tool)
    pub auto_triage: bool,         // the assistant turns each inbox note into a clean ticket as soon as it arrives
    pub triage_interval_min: u32,  // it also checks the inbox this often; 0 = never
    // Server / integration
    pub port: u16,
    pub wsl_distro: String, // empty = default distro
    pub roots: Vec<String>, // WSL-side project roots
    pub group_folders: Vec<String>,
    pub ignored_folders: Vec<String>,
    pub session_context: bool, // inject the Hubkeep hint into new sessions
    pub hooks_enabled: bool,   // keep Hubkeep's hooks in ~/.claude/settings.json
    pub mcp_enabled: bool,     // serve /mcp; the user registers it in Claude Code themselves
    pub mcp_disabled_tools: Vec<String>, // hidden from tools/list and refused on tools/call
    // Agents & terminal
    pub shell: String,
    pub resume_command: String,
    pub launch_command: String,
    pub stale_minutes: u32,
    // Assistant
    pub ai_keys: Vec<AiKey>,
    pub active_ai_key: String,
    pub model: String,
    pub summary_model: String,
    pub effort: String,
    pub auto_summarize: bool,
    pub daily_token_cap: u64, // 0 = unlimited
    pub assistant_instructions: String,
    // Notifications
    pub notify_waiting: bool,
    pub notify_done: bool,
    pub notify_conflict: bool,
    // Recaps & health
    pub recap: String, // off | daily | weekly
    pub recap_hour: u32,
    pub health_interval_min: u32,
    pub dormant_days: u32,
    // Updates
    pub auto_update: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            accent: "#7c5cff".into(),
            language: "fr".into(),
            density: "comfortable".into(),
            font_size: 14,
            close_to_tray: true,
            autostart: false,
            start_minimized: false,
            capture_shortcut: CAPTURE_SHORTCUT.into(),
            capture_screenshot_shortcut: SCREENSHOT_SHORTCUT.into(),
            capture_keys: vec![],
            auto_triage: true,
            triage_interval_min: 15,
            port: 47821,
            wsl_distro: String::new(),
            roots: vec![],
            group_folders: vec!["Epitech".into()],
            ignored_folders: vec!["_hub".into(), "Archives".into(), "node_modules".into()],
            session_context: true,
            hooks_enabled: true,
            mcp_enabled: false,
            mcp_disabled_tools: vec!["delete_item".into()], // destructive: the user opts in
            shell: "zsh".into(),
            // --suppressApplicationTitle keeps our title on the tab, so "Resume" can find the tab again
            resume_command: r#"wt.exe -w 0 nt --title "{title}" --suppressApplicationTitle wsl.exe -d {distro} --cd "{cwd}" -- {shell} -lic "claude --resume {session}""#.into(),
            launch_command: r#"wt.exe -w 0 nt --title "{title}" --suppressApplicationTitle wsl.exe -d {distro} --cd "{cwd}" -- {shell} -lic "claude \"$(cat '{prompt_file}')\"""#.into(),
            stale_minutes: 30,
            ai_keys: vec![],
            active_ai_key: String::new(),
            model: "claude-opus-5-5".into(),
            summary_model: "claude-opus-5-5".into(),
            effort: "medium".into(),
            auto_summarize: true,
            daily_token_cap: 2_000_000,
            assistant_instructions: String::new(),
            notify_waiting: true,
            notify_done: true,
            notify_conflict: true,
            recap: "daily".into(),
            recap_hour: 18,
            health_interval_min: 30,
            dormant_days: 14,
            auto_update: true,
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        let raw: serde_json::Value = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let mut s: Self = serde_json::from_value(raw.clone()).unwrap_or_default();
        // one shortcut with a "screenshot first" switch became two shortcuts: the user's own keeps doing what it did
        if raw.get("capture_shortcut").is_some() && raw.get("capture_screenshot_shortcut").is_none() {
            let other = if s.capture_shortcut == SCREENSHOT_SHORTCUT { CAPTURE_SHORTCUT } else { SCREENSHOT_SHORTCUT };
            s.capture_screenshot_shortcut = other.into();
            if raw["capture_screenshot"] == true && !s.capture_shortcut.is_empty() {
                std::mem::swap(&mut s.capture_shortcut, &mut s.capture_screenshot_shortcut);
            }
        }
        // untouched old default commands move to the new ones; customized ones are left alone
        let d = Self::default();
        if s.resume_command == OLD_RESUME { s.resume_command = d.resume_command; }
        if s.launch_command == OLD_LAUNCH { s.launch_command = d.launch_command; }
        s
    }

    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(self)?)?;
        std::fs::rename(tmp, path)?; // atomic replace, never a half-written settings file
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_only_default_commands() {
        let dir = std::env::temp_dir().join(format!("hk-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("settings.json");
        std::fs::write(&p, serde_json::json!({"resume_command": OLD_RESUME, "launch_command": "custom"}).to_string()).unwrap();
        let s = Settings::load(&p);
        assert!(s.resume_command.contains("--suppressApplicationTitle"));
        assert_eq!(s.launch_command, "custom");
        assert!(s.auto_triage && s.ai_keys.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn splits_the_capture_shortcut() {
        let dir = std::env::temp_dir().join(format!("hk-shortcuts-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("settings.json");
        let load = |v: serde_json::Value| {
            std::fs::write(&p, v.to_string()).unwrap();
            let s = Settings::load(&p);
            (s.capture_shortcut, s.capture_screenshot_shortcut)
        };
        let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(load(serde_json::json!({})), pair(CAPTURE_SHORTCUT, SCREENSHOT_SHORTCUT));
        assert_eq!(load(serde_json::json!({"capture_shortcut": "Alt+C", "capture_screenshot": false})), pair("Alt+C", SCREENSHOT_SHORTCUT));
        assert_eq!(load(serde_json::json!({"capture_shortcut": "Alt+C", "capture_screenshot": true})), pair(SCREENSHOT_SHORTCUT, "Alt+C"));
        assert_eq!(load(serde_json::json!({"capture_shortcut": SCREENSHOT_SHORTCUT, "capture_screenshot": true})), pair(CAPTURE_SHORTCUT, SCREENSHOT_SHORTCUT));
        assert_eq!(load(serde_json::json!({"capture_shortcut": "", "capture_screenshot": true})), pair("", SCREENSHOT_SHORTCUT));
        assert_eq!(load(serde_json::json!({"capture_shortcut": "Alt+C", "capture_screenshot_shortcut": ""})), pair("Alt+C", ""));
        let _ = std::fs::remove_dir_all(dir);
    }
}
