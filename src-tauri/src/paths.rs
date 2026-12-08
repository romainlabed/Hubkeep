//! Pure path helpers: WSL <-> Windows conversion, project resolution, input validation.

/// `/mnt/e/Foo/Bar` -> `E:\Foo\Bar`; `/home/x` -> `\\wsl.localhost\<distro>\home\x`.
pub fn wsl_to_windows(path: &str, distro: &str) -> String {
    let p = path.trim_end_matches('/');
    let b = p.as_bytes();
    if p.starts_with("/mnt/") && b.len() >= 6 && b[5].is_ascii_alphabetic() && (b.len() == 6 || b[6] == b'/') {
        let drive = (b[5] as char).to_ascii_uppercase();
        let rest = &p[6..];
        return format!("{drive}:{}", if rest.is_empty() { "\\".into() } else { rest.replace('/', "\\") });
    }
    format!("\\\\wsl.localhost\\{distro}{}", p.replace('/', "\\"))
}

/// `C:\Users\x\f.md` -> `/mnt/c/Users/x/f.md` (for files Hubkeep writes and WSL reads).
pub fn windows_to_wsl(path: &str) -> String {
    let b = path.as_bytes();
    if b.len() >= 2 && b[1] == b':' {
        return format!("/mnt/{}{}", (b[0] as char).to_ascii_lowercase(), path[2..].replace('\\', "/"));
    }
    path.replace('\\', "/")
}

fn segments(p: &str) -> Vec<&str> {
    p.split('/').filter(|s| !s.is_empty()).collect()
}

/// Map an agent's working directory to its project's main checkout (WSL path) and name.
/// - `<X>.worktrees/<branch>/...` belongs to `<X>`.
/// - Under a root, the project is the first folder (two if the first is a group folder like `Epitech`).
pub fn resolve_project(cwd: &str, roots: &[String], groups: &[String]) -> (String, String) {
    let mut segs = segments(cwd);
    if let Some(i) = segs.iter().position(|s| s.ends_with(".worktrees") && s.len() > ".worktrees".len()) {
        let name = segs[i].trim_end_matches(".worktrees");
        segs.truncate(i);
        segs.push(name);
    }
    let path = format!("/{}", segs.join("/"));
    for root in roots {
        let r = segments(root);
        if r.is_empty() || segs.len() <= r.len() || segs[..r.len()] != r[..] {
            continue;
        }
        let rel = &segs[r.len()..];
        let take = if rel.len() >= 2 && groups.iter().any(|g| g == rel[0]) { 2 } else { 1 };
        let proj = &segs[..r.len() + take];
        return (format!("/{}", proj.join("/")), proj.last().unwrap().to_string());
    }
    let name = segs.last().map(|s| s.to_string()).unwrap_or_else(|| "/".into());
    (path, name)
}

/// True when `cwd` is a worktree (not the main checkout).
pub fn is_worktree(cwd: &str) -> bool {
    segments(cwd).iter().any(|s| s.ends_with(".worktrees"))
}

/// Values substituted into shell command templates must not break out of their quotes.
pub fn safe_for_command(v: &str) -> bool {
    !v.is_empty() && !v.chars().any(|c| matches!(c, '"' | '\'' | ';' | '&' | '|' | '<' | '>' | '^' | '%' | '$' | '`' | '\n' | '\r'))
}

/// Strip characters that could escape a quoted template value (used for display-only values like titles).
pub fn sanitize(v: &str) -> String {
    v.chars().filter(|c| safe_for_command(&c.to_string())).collect()
}

pub fn safe_session_id(v: &str) -> bool {
    !v.is_empty() && v.len() <= 100 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn converts_paths() {
        assert_eq!(wsl_to_windows("/mnt/e/ProjectDev/Hubkeep", "Ubuntu"), "E:\\ProjectDev\\Hubkeep");
        assert_eq!(wsl_to_windows("/mnt/c", "Ubuntu"), "C:\\");
        assert_eq!(wsl_to_windows("/home/me/p", "Ubuntu"), "\\\\wsl.localhost\\Ubuntu\\home\\me\\p");
        assert_eq!(wsl_to_windows("/mnt/data/x", "U"), "\\\\wsl.localhost\\U\\mnt\\data\\x");
        assert_eq!(windows_to_wsl("C:\\Users\\me\\a.md"), "/mnt/c/Users/me/a.md");
    }

    #[test]
    fn resolves_projects() {
        let roots = s(&["/home/me/ProjectDev", "/mnt/e/ProjectDev"]);
        let groups = s(&["Epitech"]);
        assert_eq!(resolve_project("/home/me/ProjectDev/App/src/x", &roots, &groups), ("/home/me/ProjectDev/App".into(), "App".into()));
        assert_eq!(resolve_project("/home/me/ProjectDev/Epitech/Lid/backend", &roots, &groups), ("/home/me/ProjectDev/Epitech/Lid".into(), "Lid".into()));
        assert_eq!(resolve_project("/mnt/e/ProjectDev/Hub.worktrees/feat-x/src", &roots, &groups), ("/mnt/e/ProjectDev/Hub".into(), "Hub".into()));
        assert_eq!(resolve_project("/home/me/ProjectDev/Epitech/Lid.worktrees/fix-1", &roots, &groups), ("/home/me/ProjectDev/Epitech/Lid".into(), "Lid".into()));
        assert_eq!(resolve_project("/opt/other/thing", &roots, &groups), ("/opt/other/thing".into(), "thing".into()));
        assert_eq!(resolve_project("/srv/Tool.worktrees/b", &[], &groups), ("/srv/Tool".into(), "Tool".into()));
        // the root itself is not a project
        assert_eq!(resolve_project("/home/me/ProjectDev", &roots, &groups).1, "ProjectDev");
    }

    #[test]
    fn validates_command_values() {
        assert!(safe_for_command("/mnt/e/ProjectDev/My App"));
        assert!(!safe_for_command("/tmp/x\"; rm -rf ~"));
        assert!(!safe_for_command("a&b"));
        assert!(safe_session_id("0b1c2d3e-aaaa-4bbb-8ccc-123456789abc"));
        assert!(!safe_session_id("x y"));
        assert!(is_worktree("/a/B.worktrees/c"));
        assert!(!is_worktree("/a/B/c"));
    }
}
