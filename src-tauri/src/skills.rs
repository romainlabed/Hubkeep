//! Skills of the coding agents: the global ones, and those of each project.
use crate::{agents, db, homes, paths, AppState};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::hash::{Hash, Hasher};
use std::path::Path;

/// Folders skills are read from. Hubkeep writes in the first two: together they reach the three agents.
const DIRS: &[(&str, &[&str])] = &[
    (".claude/skills", &["claude"]),
    (".agents/skills", &["codex", "antigravity"]),
    (".codex/skills", &["codex"]),
    (".gemini/config/skills", &["antigravity"]),
];
const WRITTEN: usize = 2;

/// Where a copy of a skill is.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct At {
    pub owner: String, // "wsl", "windows", a project's id, or "c" and the id of a conversation in a copy of its project
    pub dir: String,
    pub name: String,
}

struct Found {
    at: At,
    description: String,
    hash: String,
    files: usize,
}

fn is_global(owner: &str) -> bool {
    homes::SIDES.contains(&owner)
}

/// Name and description in the header of a SKILL.md.
fn header(text: &str) -> (Option<String>, String) {
    let mut fields: BTreeMap<&str, String> = BTreeMap::new();
    let mut key = "";
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) == Some("---") {
        for l in lines.take_while(|l| l.trim_end() != "---") {
            if l.starts_with([' ', '\t']) {
                // a value on several lines
                let v = fields.entry(key).or_default();
                if !v.is_empty() {
                    v.push(' ');
                }
                v.push_str(l.trim());
            } else if let Some((k, v)) = l.split_once(':') {
                key = k.trim();
                let v = v.trim();
                fields.insert(key, if matches!(v, ">" | "|" | ">-" | "|-" | ">+" | "|+") { String::new() } else { v.into() });
            }
        }
    }
    let mut value = |k: &str| {
        let v = fields.remove(k).unwrap_or_default();
        if v.len() > 1 && v.starts_with('"') && v.ends_with('"') {
            return serde_json::from_str(&v).unwrap_or_else(|_| v[1..v.len() - 1].to_string());
        }
        if v.len() > 1 && v.starts_with('\'') && v.ends_with('\'') {
            return v[1..v.len() - 1].replace("''", "'");
        }
        v
    };
    (Some(value("name")).filter(|n| !n.is_empty()), value("description"))
}

/// Every file of a skill, by path in it. Links are left out: they could lead anywhere.
fn files(dir: &Path, prefix: &str, out: &mut BTreeMap<String, Vec<u8>>) -> std::io::Result<()> {
    for e in std::fs::read_dir(dir)?.flatten() {
        let (name, kind) = (format!("{prefix}{}", e.file_name().to_string_lossy()), e.file_type()?);
        if kind.is_dir() {
            files(&e.path(), &format!("{name}/"), out)?;
        } else if kind.is_file() {
            out.insert(name, std::fs::read(e.path())?);
        }
    }
    Ok(())
}

/// The same text with Windows or Linux line ends is the same skill.
fn fingerprint(files: &BTreeMap<String, Vec<u8>>) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for (name, bytes) in files {
        name.hash(&mut h);
        bytes.iter().filter(|b| **b != b'\r').copied().collect::<Vec<u8>>().hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

fn scan(base: &Path, owner: &str) -> Vec<Found> {
    let dirs = if is_global(owner) { DIRS } else { &DIRS[..WRITTEN] };
    let mut out = vec![];
    for (dir, _) in dirs {
        for e in std::fs::read_dir(base.join(dir)).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(text) = std::fs::read(e.path().join("SKILL.md")) else { continue };
            let mut all = BTreeMap::new();
            if name.starts_with('.') || files(&e.path(), "", &mut all).is_err() {
                continue;
            }
            let description = header(&String::from_utf8_lossy(&text)).1;
            out.push(Found { at: At { owner: owner.into(), dir: dir.to_string(), name }, description, hash: fingerprint(&all), files: all.len() });
        }
    }
    out
}

/// Copies of one skill together. Two projects often have their own skill of the same name ("release"): those are
/// different skills, unless one was copied from the other, both are the same, or a global one links them.
fn families(found: Vec<Found>, copies: &[(String, String, String)]) -> Vec<Vec<Found>> {
    let related = |a: &Found, b: &Found| {
        a.at.name == b.at.name
            && (a.at.owner == b.at.owner || a.hash == b.hash || is_global(&a.at.owner) || is_global(&b.at.owner)
                || copies.iter().any(|(n, x, y)| *n == a.at.name && ((*x == a.at.owner && *y == b.at.owner) || (*y == a.at.owner && *x == b.at.owner))))
    };
    let mut out: Vec<Vec<Found>> = vec![];
    for f in found {
        let (same, mut rest): (Vec<_>, Vec<_>) = out.into_iter().partition(|g| g.iter().any(|x| related(x, &f)));
        let mut group: Vec<Found> = same.into_iter().flatten().collect();
        group.push(f);
        rest.push(group);
        out = rest;
    }
    out.sort_by(|a, b| a[0].at.name.to_lowercase().cmp(&b[0].at.name.to_lowercase()).then(a[0].at.owner.cmp(&b[0].at.owner)));
    out
}

/// The copy of the project (a worktree Hubkeep made) a conversation works in, if it does.
fn copy_path(state: &AppState, convo: i64) -> Option<String> {
    let sql = "SELECT c.cwd, p.path FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.id = ?1";
    let (cwd, project): (String, String) = state.db.lock().unwrap().query_row(sql, [convo], |r| Ok((r.get(0)?, r.get(1)?))).ok()?;
    cwd.starts_with(&format!("{}.worktrees/", project.trim_end_matches('/'))).then_some(cwd)
}

fn project_path(state: &AppState, owner: &str) -> anyhow::Result<String> {
    if let Some(id) = owner.strip_prefix('c') {
        return copy_path(state, id.parse()?).ok_or_else(|| anyhow::anyhow!("unknown conversation {id}"));
    }
    Ok(state.db.lock().unwrap().query_row("SELECT path FROM projects WHERE id = ?1", [owner.parse::<i64>()?], |r| r.get(0))?)
}

/// WSL path of a skill. Only folders Hubkeep knows: the page cannot name any other.
fn path(state: &AppState, at: &At) -> anyhow::Result<String> {
    anyhow::ensure!(DIRS.iter().any(|(d, _)| *d == at.dir), "unknown folder {}", at.dir);
    anyhow::ensure!(!at.name.is_empty() && !at.name.starts_with('.') && !at.name.contains(['/', '\\', '\0', ':']), "invalid name {}", at.name);
    let base = if is_global(&at.owner) { homes::home(state, &at.owner)? } else { project_path(state, &at.owner)? };
    Ok(format!("{}/{}/{}", base.trim_end_matches('/'), at.dir, at.name))
}

fn load(state: &AppState, at: &At) -> anyhow::Result<BTreeMap<String, Vec<u8>>> {
    let mut all = BTreeMap::new();
    files(Path::new(&state.win_path(&path(state, at)?)), "", &mut all).map_err(|e| anyhow::anyhow!("{}: {e}", at.name))?;
    Ok(all)
}

fn exists(state: &AppState, at: &At) -> anyhow::Result<bool> {
    Ok(Path::new(&state.win_path(&path(state, at)?)).exists())
}

/// Where the previous version of a skill goes before it changes.
fn backup(state: &AppState, at: &At) -> String {
    let when = chrono::Local::now().format("%Y%m%d-%H%M%S%3f");
    format!("{}/skill-backups/{when}/{}{}/{}", paths::windows_to_wsl(&state.data_dir.to_string_lossy()), at.owner, at.dir.replace('/', "-"), at.name)
}

pub fn list(state: &AppState, convo: Option<i64>) -> anyhow::Result<Value> {
    let (projects, copies) = {
        let conn = state.db.lock().unwrap();
        let copies = db::query(&conn, "SELECT name, source, target FROM skill_copies", &[])?;
        (db::query(&conn, "SELECT id, path FROM projects", &[])?, copies)
    };
    let s = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
    let copies: Vec<_> = copies.iter().map(|c| (s(c, "name"), s(c, "source"), s(c, "target"))).collect();
    let homes = homes::homes(state);
    let mut owners: Vec<(String, String)> = homes.iter().map(|(side, h)| (side.to_string(), state.win_path(h))).collect();
    owners.extend(projects.iter().map(|p| (p["id"].to_string(), state.win_path(&s(p, "path")))));
    let here = convo.and_then(|id| Some((format!("c{id}"), copy_path(state, id)?)));
    owners.extend(here.iter().map(|(o, p)| (o.clone(), state.win_path(p))));
    // one thread each: reading a WSL folder from Windows is mostly waiting
    let found: Vec<Found> = std::thread::scope(|t| {
        let all: Vec<_> = owners.iter().map(|(o, p)| t.spawn(move || scan(Path::new(p), o))).collect();
        all.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    let skills: Vec<Value> = families(found, &copies).into_iter().map(|g| json!({
        "name": g[0].at.name,
        "description": g.iter().map(|f| f.description.as_str()).find(|d| !d.is_empty()).unwrap_or(""),
        "drift": g.iter().any(|f| f.hash != g[0].hash),
        "places": g.iter().map(|f| json!({"at": f.at, "hash": f.hash, "files": f.files, "agents": DIRS.iter().find(|(d, _)| *d == f.at.dir).map(|(_, a)| a)})).collect::<Vec<_>>(),
    })).collect();
    Ok(json!({"here": here.map(|h| h.0), "sides": homes.iter().map(|(s, _)| s).collect::<Vec<_>>(), "dirs": DIRS[..WRITTEN].iter().map(|(d, _)| d).collect::<Vec<_>>(), "skills": skills}))
}

pub fn read(state: &AppState, at: &At) -> anyhow::Result<Value> {
    let all = load(state, at)?;
    let text = all.get("SKILL.md").ok_or_else(|| anyhow::anyhow!("SKILL.md not found"))?;
    Ok(json!({"text": String::from_utf8_lossy(text), "files": all.keys().collect::<Vec<_>>(), "path": path(state, at)?}))
}

/// Change a SKILL.md, and its identical copies for the other agents in the same place. `before`: what the user edited.
pub fn save(state: &AppState, at: &At, before: &str, text: &str) -> anyhow::Result<()> {
    let all = load(state, at)?;
    anyhow::ensure!(all.get("SKILL.md").is_some_and(|t| String::from_utf8_lossy(t) == before), "skill_changed");
    anyhow::ensure!(header(text).0.is_some() && !header(text).1.is_empty(), "skill_header");
    let hash = fingerprint(&all);
    for (dir, _) in DIRS {
        let twin = At { dir: dir.to_string(), ..at.clone() };
        let Ok(files) = load(state, &twin) else { continue };
        if fingerprint(&files) != hash {
            continue;
        }
        // the editor gives Linux line ends: keep those of the file
        let crlf = files.get("SKILL.md").is_some_and(|t| t.windows(2).any(|w| w == b"\r\n"));
        let text = text.replace("\r\n", "\n");
        homes::write(state, &format!("{}/SKILL.md", path(state, &twin)?), &if crlf { text.replace('\n', "\r\n") } else { text }, &format!("{}/SKILL.md", backup(state, &twin)))?;
    }
    Ok(())
}

pub fn create(state: &AppState, owner: &str, name: &str, description: &str, body: &str) -> anyhow::Result<()> {
    let ok = name.len() <= 64 && name.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    anyhow::ensure!(ok, "skill_name");
    anyhow::ensure!(!description.trim().is_empty(), "skill_header");
    let all: Vec<At> = DIRS[..WRITTEN].iter().map(|(d, _)| At { owner: owner.into(), dir: d.to_string(), name: name.into() }).collect();
    for at in &all {
        anyhow::ensure!(!exists(state, at)?, "skill_exists");
    }
    // a JSON string is a valid YAML one, whatever is in it
    let text = format!("---\nname: {name}\ndescription: {}\n---\n\n{}\n", json!(description.trim()), body.trim());
    for at in &all {
        homes::write(state, &format!("{}/SKILL.md", path(state, at)?), &text, &format!("{}/SKILL.md", backup(state, at)))?;
    }
    Ok(())
}

/// Copy a skill to other places. One that differs there is replaced only with `overwrite`, and kept aside.
pub fn copy(state: &AppState, from: &At, to: &[At], overwrite: bool) -> anyhow::Result<()> {
    const SCRIPT: &str = r#"set -e
t="$2.hubkeep-tmp"; mkdir -p "$(dirname "$2")"; rm -rf "$t"; cp -RL "$1" "$t"
if [ -e "$2" ] || [ -L "$2" ]; then mkdir -p "$3"; cp -RL "$2/." "$3"; rm -rf "$2"; fi
mv "$t" "$2""#;
    let source = load(state, from)?;
    anyhow::ensure!(source.contains_key("SKILL.md"), "SKILL.md not found");
    let mut todo = vec![];
    for at in to.iter().filter(|a| *a != from) {
        anyhow::ensure!(at.name == from.name, "invalid name {}", at.name);
        if exists(state, at)? {
            if load(state, at).is_ok_and(|f| fingerprint(&f) == fingerprint(&source)) {
                continue;
            }
            anyhow::ensure!(overwrite, "skill_exists");
        }
        todo.push(at);
    }
    for at in todo {
        homes::sh(state, SCRIPT, &[&path(state, from)?, &path(state, at)?, &backup(state, at)], "")?;
    }
    let conn = state.db.lock().unwrap();
    for at in to.iter().filter(|a| a.owner != from.owner && !a.owner.starts_with('c') && !from.owner.starts_with('c')) {
        conn.execute("INSERT OR IGNORE INTO skill_copies (name, source, target) VALUES (?1, ?2, ?3)", (&from.name, &from.owner, &at.owner))?;
    }
    Ok(())
}

/// Delete copies of a skill, each kept aside.
pub fn delete(state: &AppState, all: &[At]) -> anyhow::Result<()> {
    for at in all {
        homes::sh(state, r#"set -e; mkdir -p "$2"; cp -RL "$1/." "$2"; rm -rf "$1""#, &[&path(state, at)?, &backup(state, at)], "")?;
    }
    Ok(())
}

/// What changes from one copy to another, file by file.
pub fn compare(state: &AppState, a: &At, b: &At) -> anyhow::Result<Vec<Value>> {
    let (a, b) = (load(state, a)?, load(state, b)?);
    let text = |f: Option<&Vec<u8>>| f.map_or(Some(String::new()), |b| String::from_utf8(b.clone()).ok()).map(|t| t.replace('\r', ""));
    let names: std::collections::BTreeSet<&String> = a.keys().chain(b.keys()).collect();
    Ok(names.into_iter().filter_map(|n| {
        let (x, y) = (a.get(n), b.get(n));
        match (text(x), text(y)) {
            (Some(old), Some(new)) => (old != new || x.is_none() != y.is_none()).then(|| json!({"path": n, "diff": agents::diff(&old, &new)})),
            _ => (x != y).then(|| json!({"path": n, "diff": ""})), // not text
        }
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_headers() {
        assert_eq!(header("---\nname: a\ndescription: Do: this\n---\nx"), (Some("a".into()), "Do: this".into()));
        assert_eq!(header("---\r\nname: a\r\ndescription: >-\r\n  one\r\n  two\r\n---\r\n").1, "one two");
        assert_eq!(header("---\nname: 'a'\ndescription: \"say \\\"hi\\\"\"\n---"), (Some("a".into()), "say \"hi\"".into()));
        assert_eq!(header("# no header\ndescription: x"), (None, String::new()));
    }

    #[test]
    fn groups_copies_not_namesakes() {
        let f = |owner: &str, dir: &str, hash: &str| Found { at: At { owner: owner.into(), dir: dir.into(), name: "release".into() }, description: String::new(), hash: hash.into(), files: 1 };
        let (c, a) = (".claude/skills", ".agents/skills");
        // two projects with their own "release", one of them out of step between its agents
        let g = families(vec![f("1", c, "x"), f("2", c, "y"), f("1", a, "z")], &[]);
        assert_eq!(g.iter().map(Vec::len).collect::<Vec<_>>(), [2, 1]);
        // copied from one to the other
        assert_eq!(families(vec![f("1", c, "x"), f("2", c, "y")], &[("release".into(), "2".into(), "1".into())]).len(), 1);
        assert_eq!(families(vec![f("1", c, "x"), f("2", c, "y")], &[("other".into(), "2".into(), "1".into())]).len(), 2);
        // same content, and a global one joining two groups
        assert_eq!(families(vec![f("1", c, "x"), f("2", c, "x")], &[]).len(), 1);
        assert_eq!(families(vec![f("1", c, "x"), f("2", c, "y"), f("wsl", c, "z")], &[]).len(), 1);
    }

    #[test]
    fn scans_folders_and_ignores_line_ends() {
        let base = std::env::temp_dir().join(format!("hubkeep-skills-{}", std::process::id()));
        for (dir, text) in [(".claude/skills/a", "---\nname: a\ndescription: d\n---\n"), (".agents/skills/a", "---\r\nname: a\r\ndescription: d\r\n---\r\n"), (".claude/skills/.trash", "x")] {
            std::fs::create_dir_all(base.join(dir).join("references")).unwrap();
            std::fs::write(base.join(dir).join("SKILL.md"), text).unwrap();
            std::fs::write(base.join(dir).join("references/r.md"), "r").unwrap();
        }
        std::fs::create_dir_all(base.join(".claude/skills/synced")).unwrap(); // no SKILL.md
        let found = scan(&base, "1");
        std::fs::remove_dir_all(&base).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!((found[0].hash == found[1].hash, found[0].files, found[0].description.as_str()), (true, 2, "d"));
    }
}
