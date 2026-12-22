//! The assistant: one of the user's coding agents, started without a conversation, that may only read.
//! It answers in JSON and Hubkeep applies it, so that no agent changes a file or a ticket by itself.
use crate::agents::{self, Answer, Ask, File, Out, Proto, Start};
use crate::convo::{self, Process};
use crate::{db, launcher, paths, tools, AppState, Shared};
use base64::Engine;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::Emitter;

const TURN_LIMIT: Duration = Duration::from_secs(20 * 60);
const MAX_IMAGES: usize = 5;

fn lang(state: &AppState) -> &'static str {
    if state.settings().language == "en" { "English" } else { "French" }
}

/// Reading is all it may do: inside its folder, or a file attached to the ticket.
fn may_read(ask: &Ask, cwd: &str, files: &[String]) -> bool {
    let (request, call) = (&ask.raw["request"], &ask.raw["params"]["toolCall"]);
    let paths: Vec<&str> = if matches!(request["tool_name"].as_str(), Some("Read" | "Grep" | "Glob")) {
        ["file_path", "path"].iter().filter_map(|k| request["input"][*k].as_str()).collect()
    } else if matches!(call["kind"].as_str(), Some("read" | "search")) {
        call["locations"].as_array().into_iter().flatten().filter_map(|l| l["path"].as_str()).collect()
    } else {
        return false;
    };
    let inside = |p: &str| !p.split('/').any(|x| x == "..") && (p == cwd || p.strip_prefix(cwd).is_some_and(|r| r.starts_with('/')));
    !paths.is_empty() && paths.iter().all(|p| inside(p) || files.iter().any(|f| f == p))
}

/// The JSON object in a reply, with or without text or a code fence around it.
fn json_of(text: &str) -> anyhow::Result<Value> {
    let (a, b) = text.find('{').zip(text.rfind('}')).filter(|(a, b)| a < b).ok_or_else(|| anyhow::anyhow!("no JSON object"))?;
    Ok(serde_json::from_str(&text[a..=b])?)
}

/// One agent at work, for one or more turns.
struct Talk<'a> {
    state: &'a Shared,
    agent: String,
    cwd: String,
    proto: Proto,
    p: Process,
    ready: bool,
}

impl<'a> Talk<'a> {
    async fn open(state: &'a Shared, cwd: Option<String>, model: String) -> anyhow::Result<Self> {
        let s = state.settings();
        let st = state.clone();
        let (path, cwd) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
            let cwd = match cwd {
                Some(d) => {
                    launcher::ensure_cwd(&st, &d, None)?;
                    d
                }
                None => convo::own_folder(&st)?,
            };
            Ok((convo::user_path(&st)?, cwd))
        })
        .await??;
        let mut proto = Proto::new(Start { agent: s.assistant_agent.clone(), cwd: cwd.clone(), model, effort: s.assistant_effort, mode: "study".into(), ..Default::default() });
        let mut p = Process::spawn(convo::command(state, &path, Some(&cwd), agents::program(&s.assistant_agent), &proto.args()))?;
        for m in proto.hello() {
            p.write(&m).await;
        }
        Ok(Self { state, agent: s.assistant_agent, cwd, proto, p, ready: false })
    }

    /// Send a message and return the text of the answer. `on_tool`: what it is reading.
    async fn turn(&mut self, text: &str, files: &[File], on_tool: &(dyn Fn(&str) + Sync)) -> anyhow::Result<String> {
        match tokio::time::timeout(TURN_LIMIT, self.follow(text, files, on_tool)).await {
            Ok(r) => r,
            Err(_) => anyhow::bail!("no answer after {} minutes", TURN_LIMIT.as_secs() / 60),
        }
    }

    async fn follow(&mut self, text: &str, files: &[File], on_tool: &(dyn Fn(&str) + Sync)) -> anyhow::Result<String> {
        let attached: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
        let mut sent = false;
        let mut parts: Vec<(String, String)> = vec![];
        let mut seen = std::collections::HashSet::new();
        loop {
            if self.ready && !sent {
                sent = true;
                for m in self.proto.prompt(text, files) {
                    self.p.write(&m).await;
                }
            }
            let Ok(Some(line)) = self.p.lines.next_line().await else {
                let reason = self.p.reason();
                anyhow::bail!(if self.p.missing().await { "agent_missing".into() } else if reason.is_empty() { format!("{} stopped", self.agent) } else { reason });
            };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            for out in self.proto.read(&v) {
                match out {
                    Out::Write(m) => {
                        self.p.write(&m).await;
                    }
                    Out::Ready => self.ready = true,
                    Out::Ask(ask) => {
                        let m = self.proto.answer(&ask, &Answer { allow: may_read(&ask, &self.cwd, &attached), ..Default::default() });
                        self.p.write(&m).await;
                    }
                    Out::Entry { key, kind: "tool", data } => {
                        if seen.insert(key) {
                            parts.clear(); // what it says before looking further is not the answer
                            let title = data["title"].as_str().unwrap_or("");
                            on_tool(title.strip_prefix(&format!("{}/", self.cwd)).unwrap_or(title));
                        }
                    }
                    Out::Entry { key, kind: "text", data } => {
                        let text = data["text"].as_str().unwrap_or("").to_string();
                        match parts.iter_mut().find(|p| p.0 == key) {
                            Some(p) => p.1 = text,
                            None => parts.push((key, text)),
                        }
                    }
                    Out::Delta { key, kind: "text", text } => match parts.iter_mut().find(|p| p.0 == key) {
                        Some(p) => p.1.push_str(&text),
                        None => parts.push((key, text)),
                    },
                    Out::Limits(l) => {
                        let _ = convo::save_info(&self.state.db.lock().unwrap(), &self.agent, "limits", &l);
                        let _ = self.state.app.emit("hub://agents", ());
                    }
                    Out::Done(Some(e)) => anyhow::bail!(e),
                    Out::Done(None) if sent => return Ok(parts.into_iter().map(|p| p.1).collect::<Vec<_>>().join("\n").trim().to_string()),
                    _ => {}
                }
            }
        }
    }

    /// Same, for an answer in JSON. A malformed one gets a second chance.
    async fn ask(&mut self, text: &str, files: &[File], on_tool: &(dyn Fn(&str) + Sync)) -> anyhow::Result<Value> {
        let reply = self.turn(text, files, on_tool).await?;
        let Err(e) = json_of(&reply) else { return json_of(&reply) };
        let again = self.turn(&format!("Your reply could not be read as JSON ({e}). Send the same answer again as one valid JSON object, and nothing else."), &[], on_tool).await?;
        json_of(&again).map_err(|e| anyhow::anyhow!("unreadable answer ({e}): {}", again.chars().take(300).collect::<String>()))
    }

    async fn close(self) {
        self.p.stop(self.state).await;
    }
}

/// A text written from what it is given, without looking anywhere.
async fn write(state: &Shared, instruction: &str, content: &str) -> anyhow::Result<String> {
    let s = state.settings();
    let model = if s.assistant_summary_model.is_empty() { s.assistant_model } else { s.assistant_summary_model };
    let mut talk = Talk::open(state, None, model).await?;
    let out = talk.turn(&format!("{instruction}\nDo not use any tool: everything you need is below.\n\n{content}"), &[], &|_| {}).await;
    talk.close().await;
    let out = out?;
    anyhow::ensure!(!out.is_empty(), "empty answer");
    Ok(out)
}

const NOTE_TITLES: [&str; 2] = ["Original note", "Note d'origine"];

/// The ticket's text, and the user's own words kept at its end.
fn split_note(body: &str) -> (&str, Option<&str>) {
    let mut at = 0;
    for line in body.split_inclusive('\n') {
        let title = line.trim().trim_start_matches('#').trim().trim_matches('*').replace('\u{2019}', "'");
        if line.starts_with('#') && NOTE_TITLES.iter().any(|t| title.eq_ignore_ascii_case(t)) {
            return (body[..at].trim_end(), Some(&body[at..]));
        }
        at += line.len();
    }
    (body.trim_end(), None)
}

/// Its text, followed by the user's note word for word: never left to the agent.
fn with_note(text: &str, before: &str, title: &str, french: bool) -> String {
    let text = split_note(text).0;
    let note = match split_note(before).1 {
        Some(n) => n.to_string(),
        None => {
            let raw = if before.trim().is_empty() { title } else { before.trim() };
            format!("## {}\n\n{}", NOTE_TITLES[french as usize], raw.lines().map(|l| format!("> {l}")).collect::<Vec<_>>().join("\n"))
        }
    };
    format!("{text}\n\n{note}")
}

/// The fields of an answer that can go to a ticket as they are.
fn fields(a: &Value) -> Value {
    let mut out = json!({});
    for (k, allowed) in [("kind", tools::KINDS), ("priority", tools::PRIORITIES)] {
        if let Some(v) = a[k].as_str().filter(|v| allowed.contains(v)) {
            out[k] = json!(v);
        }
    }
    if let Some(t) = a["title"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
        out["title"] = json!(t);
    }
    out
}

fn text_in<'v>(a: &'v Value, key: &str) -> Option<&'v str> {
    a[key].as_str().map(str::trim).filter(|t| !t.is_empty())
}

/// What a triage changes on the ticket itself: the arguments of `update_item`.
fn triaged(a: &Value, item: &Value, project: Option<i64>, open: &[Value], french: bool) -> Value {
    let (body, title) = (item["body"].as_str().unwrap_or(""), item["title"].as_str().unwrap_or(""));
    let mut u = fields(a);
    u["id"] = item["id"].clone();
    let twin = a["duplicate_of"].as_i64().and_then(|d| open.iter().find(|o| o["id"] == d));
    let text = match twin {
        Some(o) => {
            u["status"] = json!("wontfix");
            format!("{} #{} : {}", if french { "Doublon de" } else { "Duplicate of" }, o["id"], o["title"].as_str().unwrap_or(""))
        }
        None => {
            if project.is_some() {
                u["status"] = json!("todo");
            }
            text_in(a, "body").unwrap_or(title).to_string()
        }
    };
    if let Some(p) = project {
        u["project"] = json!(p);
    }
    u["body"] = json!(with_note(&text, body, title, french));
    u
}

fn plan_rules(lang: &str) -> String {
    let [goal, today, steps, watch, checks, open] = if lang == "French" {
        ["Objectif", "Fonctionnement actuel", "Étapes", "Points de vigilance", "Vérifications", "Questions ouvertes"]
    } else {
        ["Goal", "How it works today", "Steps", "Watch out for", "Checks", "Open questions"]
    };
    format!(
        "The plan is what matters most: another agent, who has not seen this conversation, must be able to carry it out without searching again. \
Read the code before writing it: follow the feature from the interface to the data, find what already exists and can be reused, how the project is tested, and its own rules (CLAUDE.md, AGENTS.md, README, .claude/skills). \
Never name a file, a function or a behavior you have not seen. Write it in {lang}, in markdown, with these headings:\n\
## {goal}: what changes for the user, in one or two sentences.\n\
## {today}: the code involved, as `path:line`, and the cause if it is a bug.\n\
## {steps}: numbered, in order. For each: the files and functions to change, what to change exactly, and why when it is not obvious.\n\
## {watch}: edge cases, data already saved, other callers, what could break.\n\
## {checks}: the exact commands and the actions that prove it works.\n\
## {open}: only what the developer must decide; leave it out if there is nothing.\n\
As long as the ticket needs and no longer: a small fix takes a few lines."
    )
}

fn who(state: &AppState) -> String {
    let s = state.settings();
    let mut p = format!(
        "You are the assistant of Hubkeep, the app where a solo developer keeps the tickets of all their projects. You prepare tickets, you do not carry them out: \
you may only read files, in the current folder. Do not change anything, do not run any program, and do not ask questions: nobody can answer. Write in {}. Today is {}.\n\
What the developer wrote was probably dictated: fix the transcription errors from the context.",
        lang(state),
        chrono::Local::now().format("%Y-%m-%d")
    );
    if !s.assistant_instructions.trim().is_empty() {
        p.push_str(&format!("\n\nThe developer's instructions:\n{}", s.assistant_instructions));
    }
    p
}

/// The ticket as the agent gets it: its text, and its files.
fn ticket(state: &AppState, id: i64) -> anyhow::Result<(Value, String, Vec<File>)> {
    let conn = state.db.lock().unwrap();
    let mut item = db::query_one(&conn, "SELECT i.*, p.name AS project_name, p.path AS project_path FROM items i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id = ?1", &[&id])?.ok_or_else(|| anyhow::anyhow!("unknown item #{id}"))?;
    let comments = db::query(&conn, "SELECT author, body, at FROM comments WHERE item_id = ?1 ORDER BY id", &[&id])?;
    let attached = db::query(&conn, "SELECT file_name, mime, path FROM attachments WHERE item_id = ?1 ORDER BY id", &[&id])?;
    drop(conn);
    let mut images = 0;
    let files = attached
        .iter()
        .map(|a| {
            let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
            let image = matches!(a["mime"].as_str(), Some("image/png" | "image/jpeg" | "image/gif" | "image/webp")) && images < MAX_IMAGES;
            let data = if image { std::fs::read(s("path")).map(|b| base64::engine::general_purpose::STANDARD.encode(b)).unwrap_or_default() } else { String::new() };
            images += !data.is_empty() as usize;
            File { name: s("file_name"), mime: s("mime"), path: paths::windows_to_wsl(&s("path")), data }
        })
        .collect();
    item["comments"] = json!(comments);
    let shown: serde_json::Map<String, Value> = ["id", "project_name", "kind", "title", "body", "status", "priority", "plan", "comments"].iter().map(|k| (k.to_string(), item[*k].clone())).collect();
    Ok((item, serde_json::to_string_pretty(&shown)?, files))
}

/// How a run tells where it is: a step, and what it is reading.
pub type OnStep<'a> = &'a (dyn Fn(&str, &str) + Sync);

/// The answer of a run, ready to be applied.
pub struct Work {
    pub update: Value, // arguments of update_item
    pub plan: Option<String>,
    pub extra: Vec<Value>, // other tickets, with their plan
    pub said: String,
}

/// Which project a note is about, from its text and its screenshots alone.
async fn find_project(state: &Shared, text: &str, files: &[File]) -> anyhow::Result<Option<i64>> {
    let projects = db::query(&state.db.lock().unwrap(), "SELECT id, name, path, description FROM projects WHERE status != 'archived' ORDER BY last_activity DESC", &[])?;
    if projects.is_empty() {
        return Ok(None);
    }
    let mut talk = Talk::open(state, None, state.settings().assistant_model).await?;
    let out = talk
        .ask(
            &format!(
                "{}\n\nWhich project is this note about? Go by the names, apps, windows, file paths and interfaces it mentions or shows. Do not use any tool. \
If you are not confident, answer null.\nReply only with JSON: {{\"project_id\": number or null}}\n\nThe note:\n{text}\n\nThe projects:\n{}",
                who(state),
                json!(projects)
            ),
            files,
            &|_| {},
        )
        .await;
    talk.close().await;
    let id = out?["project_id"].as_i64();
    Ok(id.filter(|i| projects.iter().any(|p| p["id"] == *i)))
}

fn project_path(state: &AppState, id: Option<i64>) -> Option<String> {
    id.and_then(|p| state.db.lock().unwrap().query_row("SELECT path FROM projects WHERE id = ?1", [p], |r| r.get(0)).ok())
}

/// Turn one raw inbox note into a ticket an agent can pick up, with a plan drawn from the project's code.
pub async fn triage(state: &Shared, id: i64, step: OnStep<'_>) -> anyhow::Result<Work> {
    let (item, text, files) = ticket(state, id)?;
    let project = match item["project_id"].as_i64() {
        Some(p) => Some(p),
        None => {
            step("project", "");
            find_project(state, &text, &files).await?
        }
    };
    let open = match project {
        Some(p) => db::query(&state.db.lock().unwrap(), "SELECT id, kind, title, status FROM items WHERE project_id = ?1 AND id != ?2 AND status NOT IN ('done','wontfix') ORDER BY id DESC LIMIT 200", &[&p, &id])?,
        None => vec![],
    };
    step("code", "");
    let lang = lang(state);
    let place = if project.is_some() {
        format!("The current folder is the project's code. {}", plan_rules(lang))
    } else {
        "No project was found for it: do not read any file, and answer null for the plan.".to_string()
    };
    let prompt = format!(
        "{}\n\nTurn this raw note into a ticket for an AI coding agent. {place}\n\n\
If it holds several unrelated requests, keep the first one here and put each of the others in \"extra\". \
If an open ticket already covers it, give its id in \"duplicate_of\" and leave the plan null.\n\n\
Reply only with one JSON object, the texts in {lang}:\n\
{{\"kind\": \"bug|idea|improvement|task\", \"priority\": \"low|medium|high\", \"title\": \"short and specific\", \
\"body\": \"markdown: the context, what to do, the expected result, what the screenshots show; self-contained, without the plan and without quoting the note, which is added automatically\", \
\"plan\": \"markdown\" or null, \"duplicate_of\": id or null, \
\"extra\": [{{\"kind\": …, \"priority\": …, \"title\": …, \"body\": …, \"plan\": …}}], \
\"summary\": \"one sentence for the developer: what you understood and what the plan proposes\"}}\n\n\
The note:\n{text}\n\nOpen tickets of the project:\n{}",
        who(state),
        json!(open)
    );
    let mut talk = Talk::open(state, project_path(state, project), state.settings().assistant_model).await?;
    let out = talk.ask(&prompt, &files, &|what| step("code", what)).await;
    talk.close().await;
    let a = out?;
    anyhow::ensure!(text_in(&a, "title").is_some() || a["duplicate_of"].is_i64(), "the answer holds no ticket");
    let update = triaged(&a, &item, project, &open, lang == "French");
    let extra = a["extra"].as_array().into_iter().flatten().filter(|x| project.is_some() && text_in(x, "title").is_some());
    let extra = extra
        .map(|x| {
            let mut args = fields(x);
            args["project"] = json!(project);
            args["body"] = json!(text_in(x, "body").unwrap_or(""));
            args["plan"] = json!(text_in(x, "plan"));
            args
        })
        .collect();
    let plan = text_in(&a, "plan").filter(|_| project.is_some() && update["status"] != "wontfix").map(String::from);
    Ok(Work { update, plan, extra, said: text_in(&a, "summary").unwrap_or("").into() })
}

/// Write the plan of a ticket again, from the code as it is now.
pub async fn plan(state: &Shared, id: i64, step: OnStep<'_>) -> anyhow::Result<Work> {
    let (item, text, files) = ticket(state, id)?;
    let dir = project_path(state, item["project_id"].as_i64()).ok_or_else(|| anyhow::anyhow!("no_project"))?;
    step("code", "");
    let mut talk = Talk::open(state, Some(dir), state.settings().assistant_model).await?;
    let prompt = format!(
        "{}\n\nWrite the plan of this ticket. The current folder is the project's code. {}\n\nReply only with one JSON object: {{\"plan\": \"markdown\", \"summary\": \"one sentence for the developer: what the plan proposes\"}}\n\nThe ticket:\n{text}",
        who(state),
        plan_rules(lang(state))
    );
    let out = talk.ask(&prompt, &files, &|what| step("code", what)).await;
    talk.close().await;
    let a = out?;
    let plan = text_in(&a, "plan").ok_or_else(|| anyhow::anyhow!("the answer holds no plan"))?.to_string();
    Ok(Work { update: json!({}), plan: Some(plan), extra: vec![], said: text_in(&a, "summary").unwrap_or("").into() })
}

/// Apply the developer's correction to a ticket, once the assistant has checked its own work.
pub async fn revise(state: &Shared, id: i64, request: &str, step: OnStep<'_>) -> anyhow::Result<Work> {
    let (item, text, files) = ticket(state, id)?;
    step("code", "");
    let shape = "{\"kind\": …, \"priority\": …, \"title\": …, \"body\": …, \"plan\": …, \"verdict\": …}";
    let prompt = format!(
        "{}\n\nThe developer wants this ticket corrected. Change only what the request calls for. If the plan is affected: {}\n\n\
Reply only with one JSON object {shape}, where you leave out every field that does not change. The body and the plan are given whole, in markdown; \
leave out of the body the section that quotes the developer's original note, it is kept automatically.\n\nThe request:\n{request}\n\nThe ticket:\n{text}",
        who(state),
        plan_rules(lang(state))
    );
    let mut talk = Talk::open(state, project_path(state, item["project_id"].as_i64()), state.settings().assistant_model).await?;
    let out = async {
        talk.ask(&prompt, &files, &|what| step("code", what)).await?;
        step("review", "");
        let check = format!(
            "Now check your own work: compare it with the request, the original note and the code. Fix what is missing, wrong or invented. \
Then reply with the final JSON object {shape}: every field that changes compared with the ticket as I gave it to you, and in \"verdict\" your honest assessment, in one to three sentences in {}: what you changed, and what still looks uncertain.",
            lang(state)
        );
        talk.ask(&check, &[], &|what| step("review", what)).await
    }
    .await;
    talk.close().await;
    let a = out?;
    let mut update = fields(&a);
    if let Some(b) = text_in(&a, "body") {
        let before = item["body"].as_str().unwrap_or("");
        update["body"] = json!(match split_note(before).1 {
            Some(_) => with_note(b, before, "", true),
            None => b.to_string(),
        });
    }
    if update.as_object().is_some_and(|o| !o.is_empty()) {
        update["id"] = json!(id);
    }
    Ok(Work { update, plan: text_in(&a, "plan").map(String::from), extra: vec![], said: text_in(&a, "verdict").unwrap_or("").into() })
}

/// Whether the assistant may work without being asked: it is usable, and the plan it uses is not nearly spent.
pub fn may_work_alone(state: &AppState) -> bool {
    let s = state.settings();
    let info = db::query_one(&state.db.lock().unwrap(), "SELECT error, limits FROM agent_info WHERE agent = ?1", &[&s.assistant_agent]).ok().flatten().unwrap_or_default();
    let limits: Value = info["limits"].as_str().and_then(|l| serde_json::from_str(l).ok()).unwrap_or_default();
    info["error"].is_null() && !spent(&limits, s.assistant_max_use, chrono::Utc::now().timestamp())
}

/// A window that started again since it was read counts as empty.
fn spent(limits: &Value, max: u32, now: i64) -> bool {
    max < 100 && limits.as_array().into_iter().flatten().any(|l| l["used"].as_f64().unwrap_or(0.0) >= max as f64 && l["resets_at"].as_i64().is_none_or(|r| r > now))
}

fn text_of(content: &Value) -> String {
    content.as_array().map(|a| a.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

/// Condense a Claude Code transcript (JSONL) into user/assistant text lines.
pub fn transcript_text(jsonl: &str) -> String {
    let mut out = String::new();
    for line in jsonl.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let role = v["type"].as_str().unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = &v["message"]["content"];
        let text = match content {
            Value::String(s) => s.clone(),
            Value::Array(_) => {
                let mut parts = vec![text_of(content)];
                for b in content.as_array().unwrap() {
                    if b["type"] == "tool_use" {
                        parts.push(format!("[tool {}]", b["name"].as_str().unwrap_or("")));
                    }
                }
                parts.retain(|p| !p.is_empty());
                parts.join(" ")
            }
            _ => continue,
        };
        if !text.trim().is_empty() {
            out.push_str(&format!("{role}: {}\n", text.trim()));
        }
    }
    out
}

pub async fn summarize_session(state: &Shared, sid: &str) -> anyhow::Result<String> {
    let (transcript, project, task) = {
        let conn = state.db.lock().unwrap();
        conn.query_row("SELECT transcript_path, project_id, task FROM sessions WHERE id = ?1", [sid], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?)))?
    };
    let path = transcript.ok_or_else(|| anyhow::anyhow!("no transcript for this session"))?;
    let raw = std::fs::read_to_string(paths::wsl_to_windows(&path, &state.distro()))?;
    let mut text = transcript_text(&raw);
    // shortcut: long sessions keep their start and end only, so that a summary stays cheap; summarize in parts if this loses too much
    const LIMIT: usize = 120_000;
    let count = text.chars().count();
    if count > LIMIT {
        let head: String = text.chars().take(LIMIT / 4).collect();
        let tail: String = text.chars().skip(count - LIMIT * 3 / 4).collect();
        text = format!("{head}\n[... middle of the session omitted ...]\n{tail}");
    }
    anyhow::ensure!(!text.trim().is_empty(), "empty transcript");
    let instruction = format!("Summarize this coding session for the developer's project history. Write 3 to 6 short bullet points in {}: what was asked, what was done (features, files, decisions), and what is left or blocked. No preamble.", lang(state));
    let summary = write(state, &instruction, &format!("Known task: {}\n\nTranscript:\n{text}", task.unwrap_or_default())).await?;
    let conn = state.db.lock().unwrap();
    conn.execute("UPDATE sessions SET summary = ?1 WHERE id = ?2", (&summary, sid))?;
    db::log_event(&conn, Some(sid), Some(project), "summary", "")?;
    Ok(summary)
}

/// Build and store a recap of activity since `since` (RFC 3339).
pub async fn recap(state: &Shared, period: &str, since: &str) -> anyhow::Result<String> {
    let data = {
        let conn = state.db.lock().unwrap();
        let events = db::query(&conn, "SELECT p.name AS project, e.kind, e.detail, e.at FROM events e LEFT JOIN projects p ON p.id = e.project_id
            WHERE e.at >= ?1 AND e.kind IN ('session_start','task','item_added','item_updated','summary','conflict','project_registered') ORDER BY e.at", &[&since])?;
        let sessions = db::query(&conn, "SELECT p.name AS project, s.branch, s.task, s.summary, s.state FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.last_event_at >= ?1", &[&since])?;
        json!({"events": events, "sessions": sessions})
    };
    anyhow::ensure!(["sessions", "events"].iter().any(|k| data[*k].as_array().is_some_and(|a| !a.is_empty())), "no activity to recap");
    let instruction = format!("Write the developer's {period} recap in {}, in markdown: one section per project with what moved forward, then a short 'Next' list of the most useful things to do. Be brief and concrete. No preamble.", lang(state));
    let content = write(state, &instruction, &data.to_string()).await?;
    let conn = state.db.lock().unwrap();
    conn.execute("INSERT INTO recaps (period, content, at) VALUES (?1, ?2, ?3)", (period, &content, db::now()))?;
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn condenses_transcripts() {
        let jsonl = r#"{"type":"user","message":{"role":"user","content":"fix the login bug"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":""},{"type":"text","text":"Looking."},{"type":"tool_use","name":"Read","input":{}}]}}
{"type":"summary","summary":"x"}
not json"#;
        assert_eq!(transcript_text(jsonl), "user: fix the login bug\nassistant: Looking. [tool Read]\n");
    }

    #[test]
    fn reads_json_wrapped_in_text() {
        assert_eq!(json_of("Here:\n```json\n{\"plan\": \"```ts\\n{}\\n```\"}\n```").unwrap()["plan"], "```ts\n{}\n```");
        assert!(json_of("no").is_err() && json_of("} {").is_err() && json_of("{\"a\": ").is_err());
    }

    #[test]
    fn may_only_read_its_folder() {
        let claude = |tool: &str, input: Value| Ask { raw: json!({"request": {"tool_name": tool, "input": input}}), ..Default::default() };
        let agy = |kind: &str, path: &str| Ask { raw: json!({"params": {"toolCall": {"kind": kind, "locations": [{"path": path}]}}}), ..Default::default() };
        let files = ["/mnt/c/shot.txt".to_string()];
        let ok = |a: &Ask| may_read(a, "/p/App", &files);
        assert!(ok(&claude("Read", json!({"file_path": "/p/App/a.rs"}))) && ok(&agy("read", "/p/App/a.rs")) && ok(&claude("Read", json!({"file_path": "/mnt/c/shot.txt"}))));
        for no in [claude("Read", json!({"file_path": "/p/App/../b"})), claude("Read", json!({"file_path": "/p/App2/b"})), claude("Edit", json!({"file_path": "/p/App/a.rs"})), claude("Grep", json!({})), agy("edit", "/p/App/a.rs"), agy("execute", "/p/App")] {
            assert!(!ok(&no), "{}", no.raw);
        }
    }

    #[test]
    fn keeps_the_note_word_for_word() {
        let first = with_note("Fix it.\n\n## Original note\n> invented", "le bouton\nmarche pas", "t", true);
        assert_eq!(first, "Fix it.\n\n## Note d'origine\n\n> le bouton\n> marche pas");
        assert_eq!(with_note("Better.", &first, "t", false), "Better.\n\n## Note d'origine\n\n> le bouton\n> marche pas");
        assert_eq!(split_note("a\n### note d\u{2019}origine\nb").0, "a");
        assert!(with_note("x", "", "only a title", false).ends_with("> only a title"));
    }

    #[test]
    fn turns_an_answer_into_a_ticket() {
        let item = json!({"id": 7, "title": "raw", "body": "raw body"});
        let open = [json!({"id": 3, "title": "Same"})];
        let a = json!({"kind": "bug", "priority": "enormous", "title": " Fix ", "body": "Do it", "duplicate_of": null});
        let u = triaged(&a, &item, Some(2), &open, false);
        assert_eq!((&u["status"], &u["project"], &u["title"], &u["priority"]), (&json!("todo"), &json!(2), &json!("Fix"), &Value::Null));
        assert!(u["body"].as_str().unwrap().starts_with("Do it\n\n## Original note"));
        assert_eq!(triaged(&a, &item, None, &[], false)["status"], Value::Null, "stays in the inbox");
        assert_eq!(triaged(&json!({"duplicate_of": 3}), &item, Some(2), &open, false)["status"], "wontfix");
        assert_eq!(triaged(&json!({"title": "x", "duplicate_of": 99}), &item, Some(2), &open, false)["status"], "todo", "unknown ticket");
    }

    #[test]
    fn stops_alone_when_the_plan_is_nearly_spent() {
        let l = json!([{"used": 85.0, "resets_at": 100}, {"used": 10.0, "resets_at": null}]);
        assert!(spent(&l, 80, 50) && !spent(&l, 90, 50) && !spent(&l, 100, 50));
        assert!(!spent(&l, 80, 200), "started again since");
        assert!(!spent(&Value::Null, 80, 50));
    }
}
