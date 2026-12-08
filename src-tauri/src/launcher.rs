//! Open Windows Terminal on a WSL agent: resume a past session, or start one on a ticket.
use crate::{db, paths, AppState};
use std::os::windows::process::CommandExt;
use std::process::Command;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn render(template: &str, vars: &[(&str, &str)]) -> String {
    vars.iter().fold(template.to_string(), |acc, (k, v)| acc.replace(&format!("{{{k}}}"), v))
}

fn run(cmdline: &str) -> anyhow::Result<()> {
    // raw_arg: the template is a full command line, cmd must see it unquoted
    Command::new("cmd.exe").raw_arg(format!("/C {cmdline}")).creation_flags(CREATE_NO_WINDOW).spawn()?;
    Ok(())
}

pub fn wsl_command(state: &AppState) -> Command {
    let mut c = Command::new("wsl.exe");
    c.args(["-d", &state.distro()]).creation_flags(CREATE_NO_WINDOW);
    c
}

pub fn resume(state: &AppState, sid: &str) -> anyhow::Result<()> {
    anyhow::ensure!(paths::safe_session_id(sid), "invalid session id");
    let (cwd, branch, project_path, project_name) = {
        let conn = state.db.lock().unwrap();
        conn.query_row(
            "SELECT s.cwd, s.branch, p.path, p.name FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?1",
            [sid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
        )?
    };
    anyhow::ensure!(paths::safe_for_command(&cwd), "unsupported characters in path {cwd}");
    // Claude stores sessions per directory: a removed worktree must come back at the same path.
    if !std::path::Path::new(&state.win_path(&cwd)).exists() {
        let branch = branch.filter(|_| paths::is_worktree(&cwd)).ok_or_else(|| anyhow::anyhow!("folder {cwd} no longer exists"))?;
        let out = wsl_command(state).args(["-e", "git", "-C", &project_path, "worktree", "add", &cwd, &branch]).output()?;
        anyhow::ensure!(out.status.success(), "could not recreate worktree: {}", String::from_utf8_lossy(&out.stderr));
    }
    let s = state.settings();
    let title = paths::sanitize(&format!("{project_name} (resume)"));
    run(&render(&s.resume_command, &[("distro", &state.distro()), ("cwd", &cwd), ("shell", &s.shell), ("session", sid), ("title", &title)]))?;
    let conn = state.db.lock().unwrap();
    db::log_event(&conn, Some(sid), None, "resumed", "")?;
    Ok(())
}

pub fn launch_item(state: &AppState, item_id: i64) -> anyhow::Result<()> {
    let item = {
        let conn = state.db.lock().unwrap();
        db::query_one(&conn, "SELECT i.*, p.name AS project_name, p.path AS project_path FROM items i JOIN projects p ON p.id = i.project_id WHERE i.id = ?1", &[&item_id])?
    }
    .ok_or_else(|| anyhow::anyhow!("item #{item_id} has no project"))?;
    let cwd = item["project_path"].as_str().unwrap_or("");
    anyhow::ensure!(paths::safe_for_command(cwd), "unsupported characters in path {cwd}");
    let prompt = format!(
        "Hubkeep ticket #{id} ({kind}, priority {priority}) for project {project}.\n\n# {title}\n\n{body}\n\n{plan}\n\n\
Work in your own git worktree, following the project's rules. When you start, call the hubkeep MCP tool update_item with id {id} and status \"doing\"; \
when finished, set it to \"done\" and summarize what you did.",
        id = item_id,
        kind = item["kind"].as_str().unwrap_or(""),
        priority = item["priority"].as_str().unwrap_or(""),
        project = item["project_name"].as_str().unwrap_or(""),
        title = item["title"].as_str().unwrap_or(""),
        body = item["body"].as_str().unwrap_or(""),
        plan = item["plan"].as_str().map(|p| format!("## Plan\n\n{p}")).unwrap_or_default(),
    );
    let file = state.data_dir.join("prompts").join(format!("item-{item_id}.md"));
    std::fs::write(&file, prompt)?;
    let prompt_file = paths::windows_to_wsl(&file.to_string_lossy());
    anyhow::ensure!(paths::safe_for_command(&prompt_file), "unsupported characters in {prompt_file}");
    let s = state.settings();
    let title = paths::sanitize(&format!("{} #{item_id}", item["project_name"].as_str().unwrap_or("")));
    run(&render(&s.launch_command, &[("distro", &state.distro()), ("cwd", cwd), ("shell", &s.shell), ("prompt_file", &prompt_file), ("title", &title)]))?;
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
}
