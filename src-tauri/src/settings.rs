use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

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
    pub agent_colors: BTreeMap<String, String>, // by state, wherever an agent is shown
    pub top_bar: TopBar,
    pub dashboard_bar: TopBar, // the dashboard's quotas: only its quota fields count
    pub dashboard_linked: bool, // it follows top_bar instead
    pub widget: bool, // quotas and agents in a small window over the taskbar
    pub widget_bar: TopBar,
    pub widget_linked: bool, // it follows top_bar instead
    pub chat_bar: ChatBar,
    pub quota_refresh_min: u32, // how often the quotas are read again
    // General
    pub close_to_tray: bool,
    pub autostart: bool,
    pub start_minimized: bool,
    pub capture_shortcut: String,
    pub capture_screenshot_shortcut: String, // opens the Windows snipping tool first, the shot is attached
    pub capture_keys: Vec<String>, // key combos sent once the capture window is open (e.g. start a dictation tool)
    pub capture_floating: bool,    // quick capture as a square button at the bottom right
    pub capture_in_bar: bool,      // quick capture as an icon in the title bar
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
    pub chat_mode: String, // what an agent may do in a new conversation: ask | edits | auto | bypass
    pub chat_in_app: bool, // tickets and ended sessions open in the app rather than in Windows Terminal
    pub orchestrator_max_agents: u32, // at work at once for the orchestrator of a workspace
    // Assistant
    pub assistant_agent: String, // claude | codex | antigravity, through the user's own plan
    pub assistant_model: String, // empty = the agent's default
    pub assistant_effort: String,
    pub assistant_summary_model: String, // summaries and recaps; empty = the same
    pub assistant_max_use: u32, // % of the plan above which it no longer works by itself; 100 = never stops
    pub auto_summarize: bool,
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
            agent_colors: AGENT_COLORS.iter().map(|c| (c.0.into(), c.1.into())).collect(),
            top_bar: TopBar::default(),
            dashboard_bar: TopBar { quota_style: "fill".into(), quota_reset: true, ..TopBar::default() },
            dashboard_linked: false,
            widget: false,
            widget_bar: TopBar { quota_style: "fill".into(), quota_reset: true, quota_name: false, ..TopBar::default() },
            widget_linked: true,
            chat_bar: ChatBar::default(),
            quota_refresh_min: 5,
            close_to_tray: true,
            autostart: false,
            start_minimized: false,
            capture_shortcut: CAPTURE_SHORTCUT.into(),
            capture_screenshot_shortcut: SCREENSHOT_SHORTCUT.into(),
            capture_keys: vec![],
            capture_floating: true,
            capture_in_bar: false,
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
            chat_mode: "edits".into(),
            chat_in_app: true,
            orchestrator_max_agents: 3,
            assistant_agent: "claude".into(),
            assistant_model: String::new(),
            assistant_effort: String::new(),
            assistant_summary_model: "haiku".into(), // a session summary must not cost what a plan does
            assistant_max_use: 80,
            auto_summarize: true,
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

const AGENT_COLORS: [(&str, &str); 4] = [("waiting", "#f5a524"), ("working", "#3b82f6"), ("background", "#a855f7"), ("idle", "#22b866")];

/// What the title bar shows of the agents at work and of the AI plans.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct TopBar {
    pub agents: bool,
    pub display: String, // each (one shape per agent) | count (one per state, with the number) | both | meter (one bar)
    pub shape: String,   // dot | square | bar | diamond | logo | color (the logo in its own colors)
    pub overlap: bool,   // agents in the same state overlap
    pub motion: String,  // of the working ones: none | pulse | halo | wave
    pub states: Vec<String>,
    pub quotas: bool,
    pub quota_agents: Vec<String>,
    pub quota_style: String, // ring | bar | fill | blocks | text
    pub quota_logo: bool,
    pub quota_name: bool,
    pub quota_short: bool, // windows of a few hours
    pub quota_long: bool,  // windows of days
    pub quota_reset: bool,
    pub quota_rotate: bool, // one AI at a time
    pub quota_seconds: u32,
    pub quota_size: u32,  // height of the bubbles in the title bar, in pixels
    pub quota_even: bool, // all as wide
}

impl Default for TopBar {
    fn default() -> Self {
        Self {
            agents: true,
            display: "each".into(),
            shape: "dot".into(),
            overlap: true,
            motion: "halo".into(),
            states: AGENT_COLORS.iter().map(|c| c.0.into()).collect(),
            quotas: true,
            quota_agents: ["claude", "codex", "antigravity"].map(String::from).to_vec(),
            quota_style: "ring".into(),
            quota_logo: true,
            quota_name: true,
            quota_short: true,
            quota_long: true,
            quota_reset: false,
            quota_rotate: true,
            quota_seconds: 10,
            quota_size: 22,
            quota_even: true,
        }
    }
}

/// What the bar under a conversation shows, in order.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatBar {
    pub items: Vec<BarItem>,
    pub size: u32,  // height of the bubbles, in pixels
    pub even: bool, // all as wide
}

/// One element of it, with a look of its own.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct BarItem {
    pub id: String,     // agent | branch | context | time | tokens | cost | quotas
    pub side: String,   // left | right | off
    pub bubble: String, // soft | full | outline | none
    pub color: String,  // empty: that of the AI, or of the level for context and quotas
    pub gauge: String,  // context and quotas: as TopBar's quota_style
    pub icon: bool,
    pub words: bool, // what the value is; for the agent, its model
    pub join: bool,  // stuck to the next one
    pub reset: bool, // quotas: when they start again
}

impl Default for BarItem {
    fn default() -> Self {
        Self { id: String::new(), side: "left".into(), bubble: "soft".into(), color: String::new(), gauge: "fill".into(), icon: true, words: true, join: false, reset: true }
    }
}

impl Default for ChatBar {
    fn default() -> Self {
        let item = |id: &str, side: &str, words| BarItem { id: id.into(), side: side.into(), words, ..Default::default() };
        Self {
            items: vec![
                item("agent", "left", true), item("branch", "left", false), item("context", "left", true), item("time", "left", false),
                item("tokens", "left", true), item("cost", "left", false), item("quotas", "right", true),
            ],
            size: 22,
            even: true,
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
        // the title bar had these colors to itself
        if let (None, Ok(c)) = (raw.get("agent_colors"), serde_json::from_value(raw["top_bar"]["colors"].clone())) {
            s.agent_colors = c;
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
        assert!(s.auto_triage && s.assistant_agent == "claude");
        assert!(s.capture_floating && !s.capture_in_bar);
        // a file from before the title bar settings, or with only some of them
        assert!(s.top_bar.agents && s.top_bar.states.len() == 4);
        assert!(!s.dashboard_linked && s.dashboard_bar.quota_style == "fill" && s.dashboard_bar.quota_agents.len() == 3);
        assert!(!s.widget && s.widget_linked && s.widget_bar.quota_reset && !s.widget_bar.quota_name && s.widget_bar.agents);
        let some: Settings = serde_json::from_value(serde_json::json!({"top_bar": {"shape": "bar"}})).unwrap();
        assert!(some.top_bar.shape == "bar" && some.top_bar.quota_seconds == 10 && some.top_bar.overlap);
        let some: Settings = serde_json::from_value(serde_json::json!({"chat_bar": {"items": [{"id": "cost", "side": "off"}]}})).unwrap();
        assert!(some.chat_bar.items.len() == 1 && some.chat_bar.size == 22 && some.top_bar.quota_size == 22 && some.chat_bar.items[0].bubble == "soft" && s.chat_bar.items.len() == 7);
        assert_eq!(s.agent_colors["working"], "#3b82f6");
        std::fs::write(&p, serde_json::json!({"top_bar": {"colors": {"working": "#ff0000"}}}).to_string()).unwrap();
        assert_eq!(Settings::load(&p).agent_colors["working"], "#ff0000", "the user's own choice moves along");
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
