//! Open Windows Terminal on a WSL agent: resume a past session, or start one on a ticket.
use crate::terminal::{self, short_sid};
use crate::{db, paths, servers, AppState};
use std::os::windows::process::CommandExt;
use std::process::Command;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn render(template: &str, vars: &[(&str, &str)]) -> String {
    vars.iter().fold(template.to_string(), |acc, (k, v)| acc.replace(&format!("{{{k}}}"), v))
}

pub fn run(cmdline: &str) -> anyhow::Result<()> {
    // raw_arg: the template is a full command line, cmd must see it unquoted
    Command::new("cmd.exe").raw_arg(format!("/C {cmdline}")).creation_flags(CREATE_NO_WINDOW).spawn()?;
    Ok(())
}

pub fn wsl_command(state: &AppState) -> Command {
    let mut c = Command::new("wsl.exe");
    c.args(["-d", &state.distro()]).creation_flags(CREATE_NO_WINDOW);
    c
}

/// Titles that may identify a session's tab when Claude Code does not tell which process runs it, most reliable
/// first (see `winctl::matches`): a common word like a project name must never match some unrelated path.
fn tab_patterns(sid: &str, project_name: &str, cwd: &str, claimed: &[i64]) -> Vec<String> {
    let mut p = vec![format!("s:{}", short_sid(sid))];
    p.extend(claimed.iter().map(|id| format!("s:{project_name} #{id}")));
    if let Some(folder) = cwd.rsplit('/').next().filter(|f| *f != project_name) {
        p.push(format!("w:{folder}"));
    }
    p.push(format!("w:{project_name}"));
    p
}

/// Claude stores sessions per directory: a removed worktree must come back at the same path.
pub fn ensure_cwd(state: &AppState, cwd: &str, branch: Option<String>) -> anyhow::Result<()> {
    if std::path::Path::new(&state.win_path(cwd)).exists() {
        return Ok(());
    }
    let (project, branch) = cwd.split_once(".worktrees/").zip(branch).map(|((p, _), b)| (p, b)).ok_or_else(|| anyhow::anyhow!("folder {cwd} no longer exists"))?;
    let out = wsl_command(state).args(["-e", "git", "-C", project, "worktree", "add", cwd, &branch]).output()?;
    anyhow::ensure!(out.status.success(), "could not recreate worktree: {}", String::from_utf8_lossy(&out.stderr));
    Ok(())
}

/// Go to the session's tab when it is still running ("focused"), else open a new one with `claude --resume`
/// ("opened"). A running session whose tab is not found is left alone ("not_found"): a second claude on the
/// same conversation would mix them up.
pub fn resume(state: &AppState, sid: &str) -> anyhow::Result<&'static str> {
    anyhow::ensure!(paths::safe_session_id(sid), "invalid session id");
    if crate::pty::show(state, sid) {
        return Ok("focused");
    }
    let (cwd, branch, project_name, live, project) = {
        let conn = state.db.lock().unwrap();
        conn.query_row(
            "SELECT s.cwd, s.branch, p.name, s.state != 'ended', s.project_id FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?1",
            [sid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?, r.get::<_, i64>(4)?)),
        )?
    };
    let focused = match terminal::live(state) {
        Some(all) => match all.iter().find(|l| l.session_id == sid) {
            Some(l) if terminal::focus(state, l)? => true,
            Some(_) => return Ok("not_found"),
            None => false,
        },
        None if live => {
            let claimed: Vec<i64> = {
                let conn = state.db.lock().unwrap();
                let mut st = conn.prepare("SELECT id FROM items WHERE claimed_by = ?1")?;
                let ids = st.query_map([sid], |r| r.get(0))?.collect::<Result<_, _>>()?;
                ids
            };
            crate::winctl::focus_tab(&tab_patterns(sid, &project_name, &cwd, &claimed))?
        }
        None => false,
    };
    if focused {
        db::log_event(&state.db.lock().unwrap(), Some(sid), None, "focused", "")?;
        return Ok("focused");
    }
    anyhow::ensure!(paths::safe_for_command(&cwd), "unsupported characters in path {cwd}");
    ensure_cwd(state, &cwd, branch)?;
    let s = state.settings();
    let title = paths::sanitize(&format!("{project_name} · {}", short_sid(sid)));
    run(&servers::for_terminal(state, Some(project), render(&s.resume_command, &[("distro", &state.distro()), ("cwd", &cwd), ("shell", &s.shell), ("session", sid), ("title", &title)]))?)?;
    let conn = state.db.lock().unwrap();
    db::log_event(&conn, Some(sid), None, "resumed", "")?;
    Ok("opened")
}

/// What an agent is told about a ticket, and the ticket itself.
pub fn item_prompt(state: &AppState, item_id: i64) -> anyhow::Result<(String, serde_json::Value)> {
    let item = {
        let conn = state.db.lock().unwrap();
        db::query_one(&conn, "SELECT i.*, p.name AS project_name, p.path AS project_path FROM items i JOIN projects p ON p.id = i.project_id WHERE i.id = ?1", &[&item_id])?
    }
    .ok_or_else(|| anyhow::anyhow!("item #{item_id} has no project"))?;
    let prompt = format!(
        "Hubkeep ticket #{id} ({kind}, priority {priority}) for project {project}.\n\n# {title}\n\n{body}\n\n{plan}\n\n\
Work in your own git worktree, following the project's rules. When you start, call the hubkeep MCP tool update_item with id {id} and status \"doing\"; \
when finished, set it to \"review\" (the developer moves it to done after checking) and summarize what you did in a comment with add_comment.",
        id = item_id,
        kind = item["kind"].as_str().unwrap_or(""),
        priority = item["priority"].as_str().unwrap_or(""),
        project = item["project_name"].as_str().unwrap_or(""),
        title = item["title"].as_str().unwrap_or(""),
        body = item["body"].as_str().unwrap_or(""),
        plan = item["plan"].as_str().map(|p| format!("## Plan\n\n{p}")).unwrap_or_default(),
    );
    Ok((prompt, item))
}

pub fn launch_item(state: &AppState, item_id: i64) -> anyhow::Result<()> {
    let (prompt, item) = item_prompt(state, item_id)?;
    let cwd = item["project_path"].as_str().unwrap_or("");
    anyhow::ensure!(paths::safe_for_command(cwd), "unsupported characters in path {cwd}");
    let file = state.data_dir.join("prompts").join(format!("item-{item_id}.md"));
    std::fs::write(&file, prompt)?;
    let prompt_file = paths::windows_to_wsl(&file.to_string_lossy());
    anyhow::ensure!(paths::safe_for_command(&prompt_file), "unsupported characters in {prompt_file}");
    let s = state.settings();
    let title = paths::sanitize(&format!("{} #{item_id}", item["project_name"].as_str().unwrap_or("")));
    run(&servers::for_terminal(state, item["project_id"].as_i64(), render(&s.launch_command, &[("distro", &state.distro()), ("cwd", cwd), ("shell", &s.shell), ("prompt_file", &prompt_file), ("title", &title)]))?)?;
    let conn = state.db.lock().unwrap();
    db::log_event(&conn, None, item["project_id"].as_i64(), "agent_launched", &format!("#{item_id}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn renders_templates() {
        assert_eq!(super::render("a {x} {y} {x}", &[("x", "1"), ("y", "2")]), "a 1 2 1");
    }

    #[test]
    fn tab_patterns_most_reliable_first() {
        let p = super::tab_patterns("8e70e766-65e5", "Hubkeep", "/mnt/e/ProjectDev/Hubkeep.worktrees/feat-x", &[5]);
        assert_eq!(p, vec!["s:8e70e766", "s:Hubkeep #5", "w:feat-x", "w:Hubkeep"]);
        assert_eq!(super::tab_patterns("abc", "App", "/p/App", &[]), vec!["s:abc", "w:App"]);
    }
}
