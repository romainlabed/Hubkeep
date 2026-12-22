# Screenshots of every page (light + dark) from an isolated debug instance. Keep this file ASCII.
# Build first: npx tauri build --debug --no-bundle
$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
$data = "$env:TEMP\hubkeep-test"
New-Item -ItemType Directory -Force $data | Out-Null
if (-not (Test-Path "$data\settings.json")) {
  # isolated port, no notifications, no autostart, no recap, no update check
  '{"port":47899,"autostart":false,"notify_waiting":false,"notify_done":false,"notify_conflict":false,"recap":"off","health_interval_min":0,"auto_update":false,"capture_shortcut":"","capture_screenshot_shortcut":"","triage_interval_min":0,"close_to_tray":false,"hooks_enabled":false}' | Set-Content "$data\settings.json" -Encoding ASCII
}
$env:HUBKEEP_DATA_DIR = $data
$env:WEBVIEW2_USER_DATA_FOLDER = "$data\webview"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9224"
$p = Start-Process "$root\src-tauri\target\debug\hubkeep.exe" -PassThru
$boot = 10; if ($env:SHOTS_BOOT) { $boot = [int]$env:SHOTS_BOOT }
Start-Sleep -Seconds $boot
node "$root\scripts\shots.mjs" "$env:TEMP\hubkeep-shots" 9224
Stop-Process -Id $p.Id -Force
