//! Small Windows automations (snipping tool, key presses, Windows Terminal tabs), run through
//! PowerShell so no native dependency is needed. Each call takes a few hundred milliseconds.
use base64::Engine;
use std::os::windows::process::CommandExt;
use std::process::Command;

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

/// Bring the Windows Terminal tab matching one of `patterns` to the front. "s:x" = title contains x;
/// "w:x" = title is x or ends with the path segment x. Patterns are tried in order; one counts only
/// if exactly one tab matches it, so we never guess.
pub fn focus_terminal_tab(patterns: &[String]) -> anyhow::Result<bool> {
    let patterns: Vec<String> = patterns
        .iter()
        .map(|p| p.chars().filter(|c| !"[]*?`".contains(*c)).collect::<String>())
        .filter(|p| p.len() >= 5 && (p.starts_with("s:") || p.starts_with("w:")))
        .collect();
    if patterns.is_empty() {
        return Ok(false);
    }
    let list = patterns.iter().map(|p| ps_str(p)).collect::<Vec<_>>().join(",");
    let script = format!(
        r#"Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace HK -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
$A = [Windows.Automation.AutomationElement]
$wins = $A::RootElement.FindAll([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, 'CASCADIA_HOSTING_WINDOW_CLASS')))
$tabCond = New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
$tabs = New-Object System.Collections.ArrayList
foreach ($w in $wins) {{ foreach ($t in $w.FindAll([Windows.Automation.TreeScope]::Descendants, $tabCond)) {{ [void]$tabs.Add(@{{ w = $w; t = $t }}) }} }}
function Hit($name, $p) {{
  $q = $p.Substring(2); $n = $name.Trim().TrimEnd('/', '\')
  if ($p.StartsWith('s:')) {{ return $n -like "*$q*" }}
  return ($n -eq $q) -or $n.EndsWith("/$q") -or $n.EndsWith("\$q")
}}
function Front($w) {{
  $h = [IntPtr]$w.Current.NativeWindowHandle
  if ([HK.Win]::IsIconic($h)) {{ [void][HK.Win]::ShowWindow($h, 9) }}
  [void][HK.Win]::SetForegroundWindow($h)
}}
foreach ($p in @({list})) {{
  $m = @($tabs | Where-Object {{ Hit $_.t.Current.Name $p }})
  if ($m.Count -eq 1) {{
    $m[0].t.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
    Front $m[0].w
    exit 0
  }}
  # a window with a single tab hides its tab row: its title is then the only place the tab title shows
  $ws = @($wins | Where-Object {{ Hit $_.Current.Name $p }})
  if ($m.Count -eq 0 -and $ws.Count -eq 1) {{ Front $ws[0]; exit 0 }}
}}
exit 1"#
    );
    powershell(&script, false)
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
}
