//! Windows notifications with the project's logo. A click opens a `hubkeep://` link: unlike a callback it still
//! works from the notification center, and Windows then lets us bring the terminal to the front.
use crate::{launcher::CREATE_NO_WINDOW, paths, AppState};
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

/// A test instance must not take over the links and the identity of the installed app.
fn ids() -> (&'static str, &'static str) {
    if std::env::var_os("HUBKEEP_DATA_DIR").is_some() { ("hubkeep-test", "fr.romainlabed.hubkeep.test") } else { ("hubkeep", "fr.romainlabed.hubkeep") }
}

/// Tell Windows (current user only) who sends the notifications and what opens our links.
pub fn register(state: &AppState) -> anyhow::Result<()> {
    let (scheme, app_id) = ids();
    let icon = state.data_dir.join("hubkeep.png");
    std::fs::write(&icon, include_bytes!("../icons/128x128.png"))?;
    let class = format!("HKCU\\Software\\Classes\\{scheme}");
    let app = format!("HKCU\\Software\\Classes\\AppUserModelId\\{app_id}");
    let open = format!("\"{}\" \"%1\"", std::env::current_exe()?.display());
    for (key, name, value) in [
        (class.clone(), None, "URL:Hubkeep"),
        (class.clone(), Some("URL Protocol"), ""),
        (format!("{class}\\shell\\open\\command"), None, open.as_str()),
        (app.clone(), Some("DisplayName"), "Hubkeep"),
        (app, Some("IconUri"), &icon.to_string_lossy()),
    ] {
        let mut c = std::process::Command::new("reg.exe");
        c.args(["add", &key]);
        match name {
            Some(n) => c.args(["/v", n]),
            None => c.arg("/ve"),
        };
        let out = c.args(["/d", value, "/f"]).creation_flags(CREATE_NO_WINDOW).output()?;
        anyhow::ensure!(out.status.success(), "reg add {key}: {}", String::from_utf8_lossy(&out.stderr));
    }
    Ok(())
}

pub struct Toast<'a> {
    pub title: &'a str,
    pub body: &'a str,
    pub session: Option<&'a str>, // a click opens its terminal; "chat-<id>": a conversation of the app
    pub project: Option<i64>,     // whose logo to show
    pub footer: Option<&'a str>,
}

fn escape(s: &str) -> String {
    // XML 1.0 refuses control characters even when escaped
    let s: String = s.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn xml(t: &Toast, link: &str, icon: Option<&str>, button: &str) -> String {
    let icon = icon.map(|i| format!(r#"<image placement="appLogoOverride" src="{}"/>"#, escape(i))).unwrap_or_default();
    let footer = t.footer.map(|f| format!(r#"<text placement="attribution">{}</text>"#, escape(f))).unwrap_or_default();
    let actions = if t.session.is_some() {
        format!(r#"<actions><action content="{}" activationType="protocol" arguments="{link}"/></actions>"#, escape(button))
    } else {
        String::new()
    };
    format!(
        r#"<toast launch="{link}" activationType="protocol"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text>{footer}{icon}</binding></visual>{actions}</toast>"#,
        escape(t.title),
        escape(t.body)
    )
}

pub fn show(state: &AppState, t: &Toast) -> anyhow::Result<()> {
    let (scheme, app_id) = ids();
    let s = state.settings();
    let link = format!("{scheme}://open/{}/{}", s.port, t.session.filter(|s| paths::safe_session_id(s)).unwrap_or(""));
    let icon = t.project.and_then(|p| project_icon(state, p)).and_then(|p| tauri::Url::from_file_path(p).ok()).map(|u| u.to_string());
    let button = match (t.session.is_some_and(|s| s.starts_with("chat-")), s.language == "en") {
        (true, true) => "Open the conversation",
        (true, false) => "Ouvrir la conversation",
        (false, true) => "Open the terminal",
        (false, false) => "Ouvrir le terminal",
    };
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml(t, &link, icon.as_deref(), button)))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    if let Some(sid) = t.session {
        // same tag and group = the agent's previous notification is replaced
        toast.SetTag(&HSTRING::from(sid.chars().take(64).collect::<String>()))?;
        toast.SetGroup(&HSTRING::from("agents"))?;
    }
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)?;
    Ok(())
}

fn icon_files(state: &AppState, project: i64) -> Vec<std::path::PathBuf> {
    let prefix = format!("{project}-");
    std::fs::read_dir(state.data_dir.join("toast-icons")).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with(&prefix)).map(|f| f.path()).collect()
}

fn project_icon(state: &AppState, project: i64) -> Option<std::path::PathBuf> {
    icon_files(state, project).pop()
}

/// Keep the PNG the UI drew for a project (Windows cannot show an SVG, nor our letter tiles).
pub fn save_icon(state: &AppState, project: i64, png: &[u8]) -> anyhow::Result<()> {
    anyhow::ensure!(png.starts_with(b"\x89PNG") && png.len() < 200_000, "expected a PNG under 200 KB");
    let old = icon_files(state, project);
    if old.iter().any(|p| std::fs::read(p).is_ok_and(|b| b == png)) {
        return Ok(());
    }
    let dir = state.data_dir.join("toast-icons");
    std::fs::create_dir_all(&dir)?;
    // a new name each time: Windows caches the images by path
    std::fs::write(dir.join(format!("{project}-{}.png", chrono::Utc::now().timestamp_millis())), png)?;
    for p in old {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

/// `hubkeep://open/<port>/<session>` -> (port, session). The browser or Windows may add a trailing slash.
fn parse_link(link: &str) -> Option<(u16, &str)> {
    let (port, sid) = link.split_once("://open/")?.1.split_once('/')?;
    let sid = sid.trim_end_matches('/');
    (sid.is_empty() || paths::safe_session_id(sid)).then_some((port.parse().ok()?, sid))
}

/// Started by a click on a notification: pass it to the running Hubkeep. False when none answers.
pub fn forward_click(link: &str) -> bool {
    let Some((port, sid)) = parse_link(link) else { return false };
    // Windows gave this process the right to change the foreground window; Hubkeep needs it
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(windows::Win32::UI::WindowsAndMessaging::ASFW_ANY);
    }
    let send = || -> std::io::Result<bool> {
        let timeout = Some(std::time::Duration::from_secs(3));
        let mut c = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), timeout.unwrap())?;
        c.set_read_timeout(timeout)?;
        let body = format!(r#"{{"session_id":"{sid}"}}"#);
        write!(c, "POST /open HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())?;
        let mut head = [0u8; 12];
        c.read_exact(&mut head)?;
        Ok(head.ends_with(b" 200"))
    };
    send().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_xml_from_any_text() {
        let t = Toast { title: "App · <Question>", body: "a & \"b\"\u{1b}[0m\nc", session: Some("s1"), project: None, footer: Some("feat/x") };
        let doc = XmlDocument::new().unwrap();
        doc.LoadXml(&HSTRING::from(xml(&t, "hubkeep://open/1/s1", Some("file:///C:/a%20b/i.png"), "Ouvrir"))).unwrap();
        assert!(doc.GetXml().unwrap().to_string().contains("App · &lt;Question&gt;"));
    }

    #[test]
    fn parses_links() {
        assert_eq!(parse_link("hubkeep://open/40821/ab-1/"), Some((40821, "ab-1")));
        assert_eq!(parse_link("hubkeep-test://open/1/"), Some((1, "")));
        assert_eq!(parse_link("hubkeep://open/1/a b"), None);
        assert_eq!(parse_link("hubkeep://open/x/a"), None);
        assert_eq!(parse_link("--minimized"), None);
    }
}
