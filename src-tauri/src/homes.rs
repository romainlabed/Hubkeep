//! The user's two home folders (WSL and Windows), and safe writes to files other programs own.
//! Paths are WSL paths everywhere: reading goes through `win_path`, writing through a shell in WSL, which
//! keeps modes and links and replaces a file in one step.
use crate::{launcher, paths, AppState};
use std::io::Write;
use std::process::Stdio;

pub const SIDES: &[&str] = &["wsl", "windows"];

/// (side, home). An isolated instance (HUBKEEP_DATA_DIR) gets homes of its own: never the user's real settings.
pub fn homes(state: &AppState) -> Vec<(&'static str, String)> {
    if std::env::var_os("HUBKEEP_DATA_DIR").is_some() {
        let data = paths::windows_to_wsl(&state.data_dir.to_string_lossy());
        return SIDES.iter().map(|s| (*s, format!("{data}/home-{s}"))).collect();
    }
    let mut out = vec![("wsl", state.wsl().home)];
    out.push(("windows", std::env::var("USERPROFILE").map(|p| paths::windows_to_wsl(&p)).unwrap_or_default()));
    out.retain(|(_, h)| !h.is_empty());
    out
}

pub fn home(state: &AppState, side: &str) -> anyhow::Result<String> {
    homes(state).into_iter().find(|(s, _)| *s == side).map(|(_, h)| h).ok_or_else(|| anyhow::anyhow!("home folder not found: {side}"))
}

/// Run a script in WSL with `$1`, `$2`… and an input.
pub fn sh(state: &AppState, script: &str, args: &[&str], input: &str) -> anyhow::Result<()> {
    let mut child = launcher::wsl_command(state).args(["-e", "sh", "-c", script, "sh"]).args(args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?;
    let sent = child.stdin.take().unwrap().write_all(input.as_bytes());
    let out = child.wait_with_output()?;
    anyhow::ensure!(out.status.success(), "{}", Some(String::from_utf8_lossy(&out.stderr).trim()).filter(|e| !e.is_empty()).unwrap_or("could not write in WSL"));
    Ok(sent?)
}

/// Replace a file, its previous content kept in `backup`.
pub fn write(state: &AppState, path: &str, content: &str, backup: &str) -> anyhow::Result<()> {
    const SCRIPT: &str = r#"set -e
f=$(readlink -f "$1" || echo "$1"); t="$f.hubkeep-tmp"
mkdir -p "$(dirname "$f")" "$(dirname "$3")"
if [ -e "$f" ]; then cp -p "$f" "$3"; else umask 077; fi
cat > "$t"
[ "$(wc -c < "$t")" -eq "$2" ] || { rm -f "$t"; echo "incomplete write" >&2; exit 1; }
[ ! -e "$f" ] || chmod --reference="$f" "$t" 2>/dev/null || true
mv "$t" "$f""#;
    sh(state, SCRIPT, &[path, &content.len().to_string(), backup], content)
}

/// Empty when the file does not exist.
pub fn read(state: &AppState, path: &str) -> anyhow::Result<String> {
    match std::fs::read_to_string(state.win_path(path)) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => anyhow::bail!("{path}: {e}"),
    }
}
