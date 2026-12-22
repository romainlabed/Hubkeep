//! Small Windows automations. The snipping tool and key presses go through PowerShell (a few hundred
//! milliseconds per call); the Windows Terminal tabs use the Windows API, a click must feel instant.
use base64::Engine;
use std::os::windows::process::CommandExt;
use std::process::Command;
use windows::core::w;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationSelectionItemPattern, TreeScope_Descendants, UIA_ControlTypePropertyId, UIA_SelectionItemPatternId,
    UIA_TabItemControlTypeId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_MOUSE};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetClassNameW, GetForegroundWindow, GetWindowTextW, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE,
};

fn powershell(script: &str, sta: bool) -> anyhow::Result<bool> {
    // -EncodedCommand takes UTF-16LE base64: no quoting problem whatever the script contains
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut c = Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"]);
    if sta {
        c.arg("-STA"); // the clipboard API needs a single-threaded apartment
    }
    c.args(["-EncodedCommand", &base64::engine::general_purpose::STANDARD.encode(utf16)]);
    Ok(c.creation_flags(crate::launcher::CREATE_NO_WINDOW).status()?.success())
}

/// PowerShell single-quoted literal.
fn ps_str(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[link(name = "user32")]
extern "system" {
    fn GetClipboardSequenceNumber() -> u32;
    fn GetAsyncKeyState(vk: i32) -> i16;
}

/// Open the Windows snipping overlay and wait for the shot. Returns PNG bytes, or None if cancelled
/// (Escape, 60 s without a shot, or `superseded` by a newer shortcut press).
/// The overlay opens straight from here (PowerShell takes 1-5 s to start); PowerShell only saves the image.
pub fn screenshot(tmp_dir: &std::path::Path, superseded: impl Fn() -> bool) -> anyhow::Result<Option<Vec<u8>>> {
    use std::time::{Duration, Instant};
    // SAFETY: both are plain user32 reads with no pointers involved
    let mut seq = unsafe { GetClipboardSequenceNumber() };
    unsafe { GetAsyncKeyState(0x1B) }; // clears the "pressed since last call" bit
    Command::new("explorer.exe").arg("ms-screenclip:").spawn()?;
    // Windows keeps the snipping process resident, so a cancel is detected from the Escape key itself.
    // shortcut: a cancel made with the mouse is only noticed by the timeout; upgrade to a window-based check if that bites.
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(60) && !superseded() {
        std::thread::sleep(Duration::from_millis(150));
        if unsafe { GetClipboardSequenceNumber() } != seq {
            std::thread::sleep(Duration::from_millis(200)); // the snipping tool writes several formats
            let out = tmp_dir.join(format!("shot-{}.png", chrono::Utc::now().timestamp_millis()));
            let script = format!(
                "Add-Type -AssemblyName System.Windows.Forms, System.Drawing\n$img = [Windows.Forms.Clipboard]::GetImage()\nif (-not $img) {{ exit 1 }}\n$img.Save({}, [Drawing.Imaging.ImageFormat]::Png)",
                ps_str(&out.to_string_lossy())
            );
            if powershell(&script, true)? {
                let bytes = std::fs::read(&out)?;
                let _ = std::fs::remove_file(&out);
                return Ok(Some(bytes));
            }
            seq = unsafe { GetClipboardSequenceNumber() }; // text copied meanwhile: keep waiting
        }
        if unsafe { GetAsyncKeyState(0x1B) } as u16 & 0x8001 != 0 {
            std::thread::sleep(Duration::from_millis(400));
            if unsafe { GetClipboardSequenceNumber() } == seq {
                return Ok(None);
            }
        }
    }
    Ok(None)
}

/// Virtual-key codes of a combo written like the capture shortcut ("Super+H", "CommandOrControl+Shift+D", "Alt+F5").
pub fn vk_codes(combo: &str) -> anyhow::Result<Vec<u8>> {
    combo
        .split('+')
        .map(|k| k.trim())
        .filter(|k| !k.is_empty())
        .map(|k| {
            let up = k.to_ascii_uppercase();
            let up = up.strip_prefix("KEY").filter(|r| r.len() == 1).or(up.strip_prefix("DIGIT").filter(|r| r.len() == 1)).unwrap_or(up.as_str()).to_string();
            Ok(match up.as_str() {
                "CTRL" | "CONTROL" | "COMMANDORCONTROL" | "CMDORCTRL" | "CMDORCONTROL" | "COMMANDORCTRL" => 0x11,
                "SHIFT" => 0x10,
                "ALT" | "OPTION" => 0x12,
                "SUPER" | "WIN" | "META" | "CMD" | "COMMAND" => 0x5B,
                "SPACE" => 0x20,
                "ENTER" | "RETURN" => 0x0D,
                "TAB" => 0x09,
                "ESC" | "ESCAPE" => 0x1B,
                s if s.len() == 1 && s.chars().all(|c| c.is_ascii_alphanumeric()) => s.as_bytes()[0],
                s if s.starts_with('F') && s[1..].parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)) => 0x6F + s[1..].parse::<u8>().unwrap(),
                _ => anyhow::bail!("unknown key '{k}' in {combo}"),
            })
        })
        .collect()
}

/// Press a combo as if typed: keys down in order, then up in reverse order.
pub fn send_keys(combo: &str) -> anyhow::Result<()> {
    let vks = vk_codes(combo)?;
    anyhow::ensure!(!vks.is_empty(), "empty key combo");
    let list = vks.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(",");
    let script = format!(
        r#"Add-Type -Namespace HK -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'
$vks = @({list})
foreach ($v in $vks) {{ [HK.Keys]::keybd_event($v, 0, 0, [UIntPtr]::Zero) }}
[array]::Reverse($vks)
foreach ($v in $vks) {{ [HK.Keys]::keybd_event($v, 0, 2, [UIntPtr]::Zero) }}"#
    );
    anyhow::ensure!(powershell(&script, false)?, "could not send {combo}");
    Ok(())
}

struct Tab {
    hwnd: HWND,
    name: String,
    item: Option<IUIAutomationElement>, // None: the window hides its tab row, its title is the only tab's
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 1024];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

const TERMINAL_CLASS: windows::core::PCWSTR = w!("CASCADIA_HOSTING_WINDOW_CLASS");

/// Every tab of every Windows Terminal window, in a stable order.
fn tabs() -> anyhow::Result<Vec<Tab>> {
    let mut out = vec![];
    // SAFETY: plain COM and window calls; the handles come from Windows and a closed window only makes them fail
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED); // already initialized on this thread is fine
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let is_tab = uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_TabItemControlTypeId.0))?;
        let mut windows = vec![];
        let mut prev = None;
        while let Ok(h) = FindWindowExW(None, prev, TERMINAL_CLASS, None) {
            windows.push(h);
            prev = Some(h);
        }
        windows.sort_by_key(|h| h.0 as usize); // the search follows the Z order, which changes with the focus
        for hwnd in windows {
            let Ok(items) = uia.ElementFromHandle(hwnd).and_then(|w| w.FindAll(TreeScope_Descendants, &is_tab)) else { continue };
            let n = items.Length()?;
            if n == 0 {
                out.push(Tab { hwnd, name: window_title(hwnd), item: None });
            }
            for i in 0..n {
                let item = items.GetElement(i)?;
                out.push(Tab { hwnd, name: item.CurrentName()?.to_string(), item: Some(item) });
            }
        }
    }
    Ok(out)
}

pub fn tab_names() -> anyhow::Result<Vec<String>> {
    Ok(tabs()?.into_iter().map(|t| t.name).collect())
}

/// Does a tab title match a pattern? "=:x" = the title is x, whatever status symbol Claude Code puts before it;
/// "s:x" = it contains x; "w:x" = it is x or a path ending with the segment x.
pub fn matches(title: &str, pattern: &str) -> bool {
    let bare = |s: &str| s.trim_start_matches(|c: char| !c.is_alphanumeric()).trim_end().to_string();
    let title = title.trim().trim_end_matches(['/', '\\']);
    match pattern.split_at_checked(2) {
        Some((_, "")) | None => false,
        Some(("=:", x)) => !bare(x).is_empty() && bare(title) == bare(x),
        Some(("s:", x)) => title.contains(x),
        Some(("w:", x)) => title == x || title.ends_with(&format!("/{x}")) || title.ends_with(&format!("\\{x}")),
        _ => false,
    }
}

/// The tab to show: patterns are tried in order, and one counts only if exactly one tab matches, so we never guess.
fn pick(names: &[&str], patterns: &[String]) -> Option<usize> {
    patterns.iter().find_map(|p| {
        let mut hits = names.iter().enumerate().filter(|(_, n)| matches(n, p));
        let first = hits.next()?.0;
        hits.next().is_none().then_some(first)
    })
}

/// Bring the Windows Terminal tab matching one of `patterns` (see `matches`) to the front.
pub fn focus_tab(patterns: &[String]) -> anyhow::Result<bool> {
    let tabs = tabs()?;
    let Some(i) = pick(&tabs.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), patterns) else { return Ok(false) };
    let tab = &tabs[i];
    // SAFETY: same as in `tabs`
    unsafe {
        if let Some(item) = &tab.item {
            item.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)?.Select()?;
        }
        if IsIconic(tab.hwnd).as_bool() {
            let _ = ShowWindow(tab.hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(tab.hwnd);
        if GetForegroundWindow() != tab.hwnd {
            // Windows refuses a process that did not get the last input: an empty mouse event counts as one
            SendInput(&[INPUT { r#type: INPUT_MOUSE, ..Default::default() }], std::mem::size_of::<INPUT>() as i32);
            let _ = SetForegroundWindow(tab.hwnd);
        }
    }
    Ok(true)
}

/// Title of the active tab when Windows Terminal is the window in use.
pub fn foreground_terminal_title() -> Option<String> {
    // SAFETY: reads only
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut class = [0u16; 64];
        let n = GetClassNameW(hwnd, &mut class);
        (class[..n.max(0) as usize] == *TERMINAL_CLASS.as_wide()).then(|| window_title(hwnd))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_combos_to_virtual_keys() {
        assert_eq!(vk_codes("Super+H").unwrap(), vec![0x5B, b'H']);
        assert_eq!(vk_codes("CommandOrControl+Shift+KeyD").unwrap(), vec![0x11, 0x10, b'D']);
        assert_eq!(vk_codes("alt+f5").unwrap(), vec![0x12, 0x74]);
        assert_eq!(vk_codes("Ctrl+Digit1").unwrap(), vec![0x11, b'1']);
        assert!(vk_codes("Ctrl+Nope").is_err());
        assert_eq!(ps_str("it's"), "'it''s'");
    }

    #[test]
    fn picks_a_tab_only_without_doubt() {
        let names = ["◐ Fix the login", "✳ Claude Code", "✳ Claude Code", "App · 8e70e766", "/mnt/e/Dev/Tool/"];
        let pick = |p: &[&str]| super::pick(&names, &p.iter().map(|p| p.to_string()).collect::<Vec<_>>());
        assert_eq!(pick(&["=:Fix the login"]), Some(0));
        assert_eq!(pick(&["=:the login"]), None);
        assert_eq!(pick(&["=:Claude Code"]), None); // two tabs
        assert_eq!(pick(&["=:Claude Code", "s:8e70e766"]), Some(3));
        assert_eq!(pick(&["w:Tool"]), Some(4));
        assert_eq!(pick(&["w:ool", "=:", "s:"]), None);
    }
}
