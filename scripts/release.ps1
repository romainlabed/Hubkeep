# Publishes a release on github.com/romainlabed/Hubkeep (installers + latest.json for the in-app updater).
# Usage (PowerShell, repo root): .\scripts\release.ps1 0.2.0 "Release notes"
# Before: bump "version" in src-tauri/tauri.conf.json, src-tauri/Cargo.toml and package.json, commit, push.
# The repo must be public for installed apps to download updates. Keep this file ASCII.
param([Parameter(Mandatory)][string]$Version, [string]$Notes)
$ErrorActionPreference = "Continue"
function Exec([scriptblock]$cmd) { & $cmd; if ($LASTEXITCODE -ne 0) { throw "Failed ($LASTEXITCODE): $cmd" } }
if (-not $Notes) { $Notes = "Hubkeep $Version" }
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
$root = Split-Path $PSScriptRoot -Parent
$repo = "romainlabed/Hubkeep"

# gh: the Windows one if installed, otherwise the one from WSL (already logged in there)
if (Get-Command gh -ErrorAction SilentlyContinue) {
  function Invoke-Gh { & gh @args }
  function ConvertTo-GhPath([string]$p) { $p }
} else {
  function Invoke-Gh { & wsl.exe -d Ubuntu --exec gh @args }
  function ConvertTo-GhPath([string]$p) { (& wsl.exe -d Ubuntu --exec wslpath -u $p).Trim() }
}

$conf = Get-Content "$root\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
if ($conf.version -ne $Version) { throw "tauri.conf.json is not at version $Version" }
if (git -C $root status --porcelain) { throw "Commit your changes first" }
Exec { git -C $root fetch -q origin }
if ((git -C $root rev-parse HEAD) -ne (git -C $root rev-parse '@{u}')) { throw "Push your branch first" }
Invoke-Gh release view "v$Version" --repo $repo *> $null
if ($LASTEXITCODE -eq 0) { throw "v$Version already exists on $repo" }

& "$PSScriptRoot\build.ps1"

$bundle = "$root\src-tauri\target\release\bundle"
$exe = "$bundle\nsis\Hubkeep_${Version}_x64-setup.exe"
$msi = "$bundle\msi\Hubkeep_${Version}_x64_en-US.msi"
if (-not ((Test-Path $exe) -and (Test-Path "$exe.sig"))) { throw "Installer or signature missing in $bundle\nsis" }

$tmp = Join-Path $env:TEMP "hubkeep-release-$Version"
New-Item -ItemType Directory -Force $tmp | Out-Null
$latest = [ordered]@{
  version   = $Version
  notes     = $Notes
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss+00:00")
  platforms = [ordered]@{ "windows-x86_64" = [ordered]@{
    signature = (Get-Content "$exe.sig" -Raw).Trim()
    url       = "https://github.com/$repo/releases/download/v$Version/$(Split-Path $exe -Leaf)"
  } }
}
[IO.File]::WriteAllText("$tmp\latest.json", ($latest | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))

$files = @((ConvertTo-GhPath $exe), (ConvertTo-GhPath "$exe.sig"), (ConvertTo-GhPath "$tmp\latest.json"))
if (Test-Path $msi) { $files += (ConvertTo-GhPath $msi) }
Exec { Invoke-Gh release create "v$Version" --repo $repo --title "Hubkeep $Version" --notes $Notes @files }
"Published: https://github.com/$repo/releases/tag/v$Version"

