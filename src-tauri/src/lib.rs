mod agents;
mod assistant;
mod commands;
mod convo;
mod db;
mod health;
mod homes;
mod hooks;
mod integration;
mod launcher;
mod mcp;
mod paths;
mod pty;
mod runs;
mod scheduler;
mod server;
mod servers;
mod settings;
mod skills;
mod terminal;
mod toast;
mod tools;
mod usage;
mod widget;
mod winctl;
mod workspace;

use rusqlite::Connection;
use settings::Settings;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Clone, Default, serde::Serialize)]
pub struct WslInfo {
    pub distro: String,
    pub home: String,
    pub error: Option<String>,
}

pub struct AppState {
    pub app: AppHandle,
    pub db: Mutex<Connection>,
    pub settings: RwLock<Settings>,
    pub data_dir: PathBuf,
    pub wsl: RwLock<WslInfo>,
    pub server_error: RwLock<Option<String>>,
    pub runs_wake: tokio::sync::Notify, // a run was queued for the assistant
    pub asked: Mutex<HashSet<String>>,  // sessions whose question was already announced
    pub convos: convo::Convos,
    pub ptys: pty::Ptys,
}

impl AppState {
    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    pub fn wsl(&self) -> WslInfo {
        self.wsl.read().unwrap().clone()
    }

    /// The distro to target: the detected one, else the configured one, else "Ubuntu".
    pub fn distro(&self) -> String {
        let w = self.wsl();
        if !w.distro.is_empty() {
            return w.distro;
        }
        let s = self.settings().wsl_distro;
        if s.is_empty() { "Ubuntu".into() } else { s }
    }

    pub fn win_path(&self, wsl_path: &str) -> String {
        paths::wsl_to_windows(wsl_path, &self.distro())
    }

    pub fn emit_changed(&self) {
        let _ = self.app.emit("hub://changed", ());
    }

    pub fn notify(&self, title: &str, body: &str) {
        self.toast(&toast::Toast { title, body, session: None, project: None, footer: None });
    }

    pub fn toast(&self, t: &toast::Toast) {
        if let Err(err) = toast::show(self, t) {
            eprintln!("notification: {err}");
        }
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }
}

pub type Shared = Arc<AppState>;

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Number of capture shortcut presses: a new press takes over from one still waiting for a snip or sending keys.
static CAPTURE: AtomicU32 = AtomicU32::new(0);

/// Quick capture from a global shortcut: with `shot`, a screenshot first (no screenshot, no capture);
/// then the capture window, then the key combos chosen in Settings (e.g. start a dictation tool).
fn quick_capture(app: &AppHandle, shot: bool) {
    let press = CAPTURE.fetch_add(1, Ordering::SeqCst) + 1;
    let superseded = || CAPTURE.load(Ordering::SeqCst) != press;
    let state = app.state::<Shared>().inner().clone();
    let s = state.settings();
    let mut files = vec![];
    if shot {
        match winctl::screenshot(&state.data_dir.join("attachments"), superseded) {
            Ok(Some(png)) => {
                use base64::Engine;
                files.push(serde_json::json!({"name": format!("capture-{}.png", chrono::Local::now().format("%Y%m%d-%H%M%S")), "mime": "image/png", "data": base64::engine::general_purpose::STANDARD.encode(png)}));
            }
            Ok(None) => return,
            Err(err) => {
                state.notify("Hubkeep", &format!("{} : {err}", if s.language == "en" { "Screenshot failed" } else { "Capture d'écran impossible" }));
                return;
            }
        }
    }
    show_main(app);
    let _ = app.emit("hub://capture", serde_json::json!({"files": files}));
    for combo in s.capture_keys.iter().filter(|c| !c.trim().is_empty()) {
        std::thread::sleep(std::time::Duration::from_millis(600)); // let the window take focus first
        if superseded() {
            return;
        }
        if let Err(err) = winctl::send_keys(combo) {
            eprintln!("capture keys: {err}");
        }
    }
}

/// (Re)register both capture shortcuts from settings. Returns the ones that could not be registered.
pub fn apply_shortcuts(app: &AppHandle, s: &Settings) -> Vec<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    [&s.capture_shortcut, &s.capture_screenshot_shortcut]
        .into_iter()
        .filter(|k| !k.trim().is_empty() && gs.register(k.as_str()).is_err())
        .cloned()
        .collect()
}

/// Quit, after asking when an agent would be stopped in the middle of its work.
fn ask_quit(app: &AppHandle) {
    let state = app.state::<Shared>();
    let chats = convo::busy(&state.db.lock().unwrap()); // on its own: the next one locks the database too
    let busy = chats + pty::busy(&state);
    if busy == 0 {
        return app.exit(0);
    }
    show_main(app);
    let _ = app.emit("hub://quit", busy);
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) {
    use tauri_plugin_autostart::ManagerExt;
    // a test instance shares the installed app's entry
    if std::env::var_os("HUBKEEP_DATA_DIR").is_some() {
        return;
    }
    let al = app.autolaunch();
    let _ = if enabled { al.enable() } else { al.disable() };
}

pub fn run() {
    // a click on a notification starts us with its link: the running Hubkeep handles it
    if std::env::args().nth(1).is_some_and(|a| toast::forward_click(&a)) {
        return;
    }
    let mut builder = tauri::Builder::default();
    // a test instance (isolated HUBKEEP_DATA_DIR) may run next to the installed app
    if std::env::var_os("HUBKEEP_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)));
    }
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let plain = app.state::<Shared>().settings().capture_shortcut.parse::<Shortcut>().ok();
                        let shot = plain.as_ref() != Some(shortcut);
                        let app = app.clone();
                        std::thread::spawn(move || quick_capture(&app, shot));
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = match std::env::var_os("HUBKEEP_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => app.path().app_data_dir()?,
            };
            std::fs::create_dir_all(data_dir.join("attachments"))?;
            std::fs::create_dir_all(data_dir.join("prompts"))?;
            let settings = Settings::load(&data_dir.join("settings.json"));
            let conn = db::open(&data_dir.join("hubkeep.db"))?;
            let state: Shared = Arc::new(AppState {
                app: handle.clone(),
                db: Mutex::new(conn),
                settings: RwLock::new(settings.clone()),
                data_dir,
                wsl: RwLock::new(WslInfo::default()),
                server_error: RwLock::new(None),
                runs_wake: tokio::sync::Notify::new(),
                asked: Mutex::new(HashSet::new()),
                convos: convo::Convos::default(),
                ptys: pty::Ptys::default(),
            });
            app.manage(state.clone());

            // WSL detection spawns a process: keep it off the UI thread.
            let s = state.clone();
            std::thread::spawn(move || integration::detect_and_store(&s));

            let s = state.clone();
            std::thread::spawn(move || {
                if let Err(err) = toast::register(&s) {
                    eprintln!("notifications: {err}");
                }
            });
            tauri::async_runtime::spawn(server::serve(state.clone()));
            tauri::async_runtime::spawn(terminal::watch(state.clone()));
            tauri::async_runtime::spawn(scheduler::run(state.clone()));
            runs::recover(&state.db.lock().unwrap())?;
            convo::recover(&state.db.lock().unwrap())?;
            tauri::async_runtime::spawn(runs::worker(state.clone()));

            let show = MenuItem::with_id(app, "show", "Hubkeep", true, None::<&str>)?;
            let capture = MenuItem::with_id(app, "capture", "Capture", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &capture, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Hubkeep")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "show" => show_main(app),
                    "capture" => {
                        show_main(app);
                        let _ = app.emit("hub://capture", ());
                    }
                    "quit" => ask_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, .. } = e {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            for k in apply_shortcuts(&handle, &settings) {
                eprintln!("shortcut already taken: {k}");
            }
            apply_autostart(&handle, settings.autostart);
            widget::sync(&state);
            let minimized = settings.start_minimized || std::env::args().any(|a| a == "--minimized");
            if !minimized {
                show_main(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return widget::on_event(window, event);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Shared>();
                if state.settings().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    api.prevent_close();
                    ask_quit(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::default_settings,
            commands::mcp_tools,
            commands::item_comments,
            commands::project_readme,
            commands::project_image,
            commands::save_settings,
            commands::dashboard,
            commands::stats,
            commands::list_projects,
            commands::get_project,
            commands::create_project,
            commands::update_project,
            commands::delete_project,
            commands::list_items,
            commands::run_tool,
            commands::delete_item,
            commands::add_attachment,
            commands::delete_attachment,
            commands::read_attachment,
            commands::capture,
            commands::resume_session,
            commands::session_usage,
            commands::launch_item,
            commands::delete_session,
            commands::summarize_session,
            commands::triage_inbox,
            commands::assistant_runs,
            commands::revise_item,
            commands::undo_run,
            commands::plan_item,
            commands::generate_recap,
            commands::list_recaps,
            commands::refresh_health,
            commands::project_logo,
            commands::save_project_icon,
            commands::set_project_logo,
            commands::integration_status,
            commands::import_projects,
            commands::redetect_wsl,
            commands::list_conversations,
            commands::get_conversation,
            commands::create_conversation,
            commands::send_message,
            commands::answer_ask,
            commands::interrupt_conversation,
            commands::update_conversation,
            commands::delete_conversation,
            commands::view_conversations,
            commands::adopt_session,
            commands::agents_info,
            commands::agent_commands,
            commands::refresh_agents,
            commands::item_prompt,
            commands::quit_app,
            commands::widget_fit,
            commands::widget_open,
            commands::widget_agents,
            commands::taskbar_light,
            commands::list_workspaces,
            commands::show_workspace,
            commands::create_workspace,
            commands::rename_workspace,
            commands::delete_workspace,
            commands::add_module,
            commands::update_module,
            commands::delete_module,
            commands::send_answers,
            commands::query_data,
            commands::list_templates,
            commands::save_template,
            commands::default_template,
            commands::delete_template,
            commands::orchestrator,
            commands::start_orchestrator,
            commands::stop_orchestrator,
            commands::open_terminal,
            commands::write_terminal,
            commands::resize_terminal,
            commands::close_terminal,
            commands::list_skills,
            commands::read_skill,
            commands::save_skill,
            commands::create_skill,
            commands::copy_skill,
            commands::delete_skill,
            commands::compare_skills,
            commands::list_servers,
            commands::switch_server,
            commands::add_server,
            commands::remove_server,
            commands::login_server,
            commands::project_servers,
            commands::set_project_server,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Hubkeep")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                pty::shutdown(app.state::<Shared>().inner());
                convo::shutdown(app.state::<Shared>().inner());
            }
        });
}
