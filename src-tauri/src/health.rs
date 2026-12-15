//! Project health: last commit, uncommitted changes, open pull requests (git + gh inside WSL).
use crate::{db, launcher, paths, AppState};
use serde_json::{json, Value};

const SEP: &str = "@@HUBKEEP@@";

pub fn parse(output: &str) -> Value {
    let parts: Vec<&str> = output.split(SEP).map(str::trim).collect();
    let (commit_at, commit_msg) = parts.first().and_then(|l| l.split_once('\t')).map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or_default();
    let dirty = parts.get(1).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let prs: Value = parts.get(2).and_then(|s| serde_json::from_str(s).ok()).unwrap_or(json!([]));
    let readme = parts.get(3).map(|s| readme_blurb(s)).unwrap_or_default();
    json!({"last_commit_at": commit_at, "last_commit_msg": commit_msg, "dirty": dirty, "open_prs": prs, "readme": readme, "checked_at": db::now()})
}

/// First prose paragraph of a README (skips headings, badges, HTML, code, lists, tables), cut to ~160 chars.
pub fn readme_blurb(md: &str) -> String {
    let mut out = String::new();
    let mut in_code = false;
    for line in md.lines().map(str::trim) {
        if line.starts_with("```") { in_code = !in_code; continue; }
        if in_code { continue; }
        let prose = !line.is_empty() && !line.starts_with(['#', '<', '[', '!', '|', '-', '*', '>', '=']) && !line.starts_with("---");
        if prose { out.push_str(if out.is_empty() { "" } else { " " }); out.push_str(line); }
        else if !out.is_empty() { break; }
    }
    let out = out.replace("**", "").replace('`', "");
    if out.chars().count() <= 160 { return out; }
    let cut: String = out.chars().take(157).collect();
    format!("{}…", cut.rsplit_once(' ').map_or(cut.as_str(), |(a, _)| a))
}

pub fn check(state: &AppState, path: &str) -> Value {
    if !std::path::Path::new(&state.win_path(path)).exists() {
        return json!({"missing": true, "checked_at": db::now()});
    }
    if !paths::safe_for_command(path) {
        return json!({"error": "unsupported path", "checked_at": db::now()});
    }
    let script = format!(
        "cd '{path}' || exit 0; git log -1 --format='%cI%x09%s' 2>/dev/null; echo '{SEP}'; git status --porcelain 2>/dev/null | wc -l; echo '{SEP}'; \
         (command -v gh >/dev/null && gh pr list --state open --json number,title,url --limit 20 2>/dev/null); echo '{SEP}'; head -c 4000 README.md 2>/dev/null"
    );
    match launcher::wsl_command(state).args(["-e", "bash", "-lc", &script]).output() {
        Ok(o) => parse(&String::from_utf8_lossy(&o.stdout)),
        Err(e) => json!({"error": e.to_string(), "checked_at": db::now()}),
    }
}

/// Blocking: run from a background thread.
pub fn refresh_all(state: &AppState) {
    let projects = {
        let conn = state.db.lock().unwrap();
        db::query(&conn, "SELECT id, path FROM projects WHERE status != 'archived'", &[]).unwrap_or_default()
    };
    for p in projects {
        let h = check(state, p["path"].as_str().unwrap_or(""));
        let conn = state.db.lock().unwrap();
        let _ = conn.execute("UPDATE projects SET health = ?1 WHERE id = ?2", (h.to_string(), p["id"].as_i64()));
    }
    state.emit_changed();
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_output() {
        let out = "2026-12-01T10:00:00+01:00\tFix: thing\n@@HUBKEEP@@\n3\n@@HUBKEEP@@\n[{\"number\":4,\"title\":\"x\",\"url\":\"u\"}]\n";
        let h = super::parse(out);
        assert_eq!(h["last_commit_msg"], "Fix: thing");
        assert_eq!(h["dirty"], 3);
        assert_eq!(h["open_prs"][0]["number"], 4);
        let empty = super::parse("");
        assert_eq!(empty["dirty"], 0);
        assert_eq!(empty["open_prs"].as_array().unwrap().len(), 0);
        let md = "# App\n\n[![ci](x)](y)\n\nA **desktop** hub for\nyour agents.\n\n## Install\nnpm i";
        assert_eq!(super::readme_blurb(md), "A desktop hub for your agents.");
        assert!(super::readme_blurb(&"word ".repeat(80)).ends_with('…'));
    }
}
