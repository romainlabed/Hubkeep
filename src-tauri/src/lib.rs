mod assistant;
mod commands;
mod db;
mod health;
mod hooks;
mod integration;
mod launcher;
mod mcp;
mod paths;
mod scheduler;
mod server;
mod settings;
mod tools;

use rusqlite::Connection;
use settings::Settings;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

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
        let _ = self.app.notification().builder().title(title).body(body).show();
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }
}

pub type Shared = Arc<AppState>;

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// (Re)register the quick-capture shortcut from settings. Returns an error message for the UI.
pub fn apply_shortcut(app: &AppHandle, shortcut: &str) -> Option<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if shortcut.trim().is_empty() {
        return None;
    }
    gs.register(shortcut).err().map(|e| e.to_string())
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    let _ = if enabled { al.enable() } else { al.disable() };
}

pub fn run() {
    let mut builder = tauri::Builder::default();
    // a test instance (isolated HUBKEEP_DATA_DIR) may run next to the installed app
    if std::env::var_os("HUBKEEP_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)));
    }
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        show_main(app);
                        let _ = app.emit("hub://capture", ());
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
            });
            app.manage(state.clone());

            // WSL detection spawns a process: keep it off the UI thread.
            let s = state.clone();
            std::thread::spawn(move || integration::detect_and_store(&s));

            tauri::async_runtime::spawn(server::serve(state.clone()));
            tauri::async_runtime::spawn(scheduler::run(state.clone()));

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
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, .. } = e {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            if let Some(err) = apply_shortcut(&handle, &settings.capture_shortcut) {
                eprintln!("shortcut: {err}");
            }
            apply_autostart(&handle, settings.autostart);
            let minimized = settings.start_minimized || std::env::args().any(|a| a == "--minimized");
            if !minimized {
                show_main(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Shared>();
                if state.settings().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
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
            commands::launch_item,
            commands::delete_session,
            commands::summarize_session,
            commands::list_chats,
            commands::create_chat,
            commands::delete_chat,
            commands::get_chat,
            commands::send_chat,
            commands::triage_inbox,
            commands::plan_item,
            commands::generate_recap,
            commands::list_recaps,
            commands::refresh_health,
            commands::set_api_key,
            commands::delete_api_key,
            commands::has_api_key,
            commands::integration_status,
            commands::import_projects,
            commands::usage_stats,
            commands::redetect_wsl,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hubkeep");
}
