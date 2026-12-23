"""Fill an empty Hubkeep database with a fictional demo workspace, for README screenshots and GIFs.

usage: python3 seed-demo.py <hubkeep.db> <wsl folder for the demo projects>
The app must have created the database once (launch it with HUBKEEP_DATA_DIR) and be closed.
"""
import json, os, random, sqlite3, sys
from datetime import datetime, timedelta, timezone

db_path, root = sys.argv[1], sys.argv[2].rstrip("/")
random.seed(7)
now = datetime.now(timezone.utc).replace(microsecond=0)
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
ago = lambda **kw: iso(now - timedelta(**kw))

PROJECTS = [
    ("Orbitly", "Habit tracker with offline sync, React Native and Supabase.", "active", "feat: offline queue for check-ins", 2, [(41, "Offline queue for habit check-ins")]),
    ("Ledgerline", "Personal finance API in Rust (Axum, PostgreSQL), multi-currency.", "active", "fix: store amounts as numeric(14,2)", 0, [(18, "Money precision migration")]),
    ("Pixelforge", "Pixel-art editor for the browser with a WebGL canvas and layers.", "active", "feat: flood fill with tolerance", 5, []),
    ("Tidepool", "Self-hosted RSS reader that summarizes long articles.", "active", "chore: bump feed parser", 0, []),
    ("Nimbus CLI", "Deploy static sites to S3 and CloudFront from the terminal.", "active", "docs: add --dry-run example", 1, []),
    ("Atlas Docs", "Documentation site generator built on Astro.", "paused", "refactor: split sidebar component", 0, []),
]
READMES = {
    "Orbitly": """# Orbitly

Build habits that stick, even offline. Orbitly keeps your streaks on the device and syncs them when the network comes back.

## Features

- [x] Daily and weekly habits with reminders
- [x] Streaks, heatmap and stats
- [ ] Offline queue for check-ins *(in progress)*
- [ ] Shared habits with friends

## Stack

| Layer | Tech |
|---|---|
| App | React Native, Expo |
| Sync | Supabase (Postgres + Realtime) |
| Tests | Jest, Detox |

```bash
npm install
npx expo start
```
""",
}

c = sqlite3.connect(db_path)
c.execute("PRAGMA foreign_keys=ON")
for t in ["assistant_runs", "conversation_entries", "conversations", "agent_info", "session_hours", "session_tools", "comments", "attachments", "items", "events", "sessions", "recaps", "projects"]:
    c.execute(f"DELETE FROM {t}")

pids = {}
for i, (name, desc, status, commit, dirty, prs) in enumerate(PROJECTS):
    path = f"{root}/{name.replace(' ', '')}"
    os.makedirs(path, exist_ok=True)
    if name in READMES:
        open(f"{path}/README.md", "w").write(READMES[name])
    health = {"last_commit_at": ago(hours=2 + i * 20 if status == "active" else 24 * 40), "last_commit_msg": commit, "dirty": dirty,
              "open_prs": [{"number": n, "title": t, "url": f"https://github.com/example/{name.lower()}/pull/{n}"} for n, t in prs],
              "readme": desc, "checked_at": ago(minutes=5)}
    c.execute("INSERT INTO projects (name, path, repo_url, description, status, created_at, last_activity, health) VALUES (?,?,?,?,?,?,?,?)",
              (name, path, f"https://github.com/example/{name.lower().replace(' ', '-')}", desc, status, ago(days=60), ago(minutes=3 + i * 90), json.dumps(health)))
    pids[name] = c.execute("SELECT last_insert_rowid()").fetchone()[0]

def event(kind, detail, at, project, sid=None):
    c.execute("INSERT INTO events (session_id, project_id, kind, detail, at) VALUES (?,?,?,?,?)", (sid, pids[project], kind, detail, at))

def hours(sid, start, minutes):
    """What a session used, per hour, for the numbers and charts."""
    model = random.choice(["claude-opus-5-6", "claude-opus-5-6", "claude-sonnet-5-6"])
    while minutes > 0:
        local, part = start.astimezone(), min(minutes, 60 - start.minute)
        out = int(part * random.randint(500, 1100))
        cost = out * (20 if "opus" in model else 10) / 1e6 * random.uniform(3, 5)
        c.execute("INSERT INTO session_hours VALUES (?,?,?,?,?,0,?,0,?,?,?,?,?,?,?,?)", (sid, local.strftime("%Y-%m-%d"), local.hour, model, cost, cost * 4,
                  part * 3, out // 20, out * 3, out * 60, out, out // 3, int(part * 60000 * 0.8), max(1, part // 12)))
        for tool in ["Bash", "Read", "Edit", "Grep"]:
            c.execute("INSERT INTO session_tools VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET uses = uses + excluded.uses", (sid, local.strftime("%Y-%m-%d"), tool, random.randint(1, part + 1)))
        start += timedelta(minutes=part)
        minutes -= part

# finished sessions over the last two weeks, for the activity chart and history
TASKS = {
    "Orbitly": ["Streak heatmap component", "Fix reminder timezone bug", "Supabase row-level security", "Onboarding screens"],
    "Ledgerline": ["CSV import for bank statements", "Currency conversion cache", "OpenAPI docs", "Recurring transactions"],
    "Pixelforge": ["Layer panel drag and drop", "Undo/redo stack", "Export to PNG and GIF", "Palette presets"],
    "Tidepool": ["OPML import", "Article summaries with Claude", "Read-later queue"],
    "Nimbus CLI": ["CloudFront invalidation", "Config file validation"],
}
n = 0
for day in range(13, -1, -1):
    for _ in range(random.choice([0, 1, 2, 2, 3, 4])):
        project = random.choice(list(TASKS))
        task = random.choice(TASKS[project])
        start = now - timedelta(days=day, hours=random.randint(1, 9), minutes=random.randint(0, 59))
        end = start + timedelta(minutes=random.randint(12, 95))
        if end > now - timedelta(minutes=40):
            continue
        n += 1
        sid = f"demo-{n:03d}"
        c.execute("INSERT INTO sessions (id, project_id, cwd, branch, state, task, summary, started_at, last_event_at, ended_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                  (sid, pids[project], f"{root}/{project.replace(' ', '')}", "main", "ended", task,
                   f"{task}: done and tested. Left a follow-up ticket for edge cases.", iso(start), iso(end), iso(end)))
        hours(sid, start, int((end - start).total_seconds() // 60))
        event("session_start", task, iso(start), project, sid)
        event("task", task, iso(start + timedelta(minutes=2)), project, sid)
        event("session_end", task, iso(end), project, sid)
        event("summary", f"{task}: done and tested.", iso(end + timedelta(minutes=1)), project, sid)

LIVE = [
    ("live-orbitly", "Orbitly", "feat/offline-queue", "working", "Adding an offline queue for habit check-ins", 1),
    ("live-ledger", "Ledgerline", "fix/money-precision", "waiting", "Migrating the transactions table to numeric(14,2)", 6),
    ("live-pixel", "Pixelforge", "feat/flood-fill", "working", "Implementing the flood-fill tool with tolerance", 3),
    ("live-tide", "Tidepool", "main", "idle", "Summaries for long articles", 12),
]
for sid, project, branch, state, task, mins in LIVE:
    c.execute("INSERT INTO sessions (id, project_id, cwd, branch, state, task, started_at, last_event_at) VALUES (?,?,?,?,?,?,?,?)",
              (sid, pids[project], f"{root}/{project.replace(' ', '')}", branch, state, task, ago(minutes=mins + 35), ago(minutes=mins)))
    hours(sid, now - timedelta(minutes=mins + 35), 35)
    event("session_start", task, ago(minutes=mins + 35), project, sid)
    event("task", task, ago(minutes=mins + 30), project, sid)
event("waiting", "Claude needs your permission to run a database migration", ago(minutes=6), "Ledgerline", "live-ledger")
event("conflict", "2 agents are working in the main checkout of Tidepool", ago(hours=5), "Tidepool")

ITEMS = [  # project, kind, title, status, priority, labels, due (days), claimed by, body
    ("Orbitly", "task", "Offline queue for check-ins", "doing", "high", ["sync", "mobile"], 3, "live-orbitly",
     "Queue check-ins locally while offline and replay them on reconnect.\n\n- [x] Local store (MMKV)\n- [ ] Replay with retries\n- [ ] Conflict rule: latest wins"),
    ("Orbitly", "bug", "Reminder fires twice after DST change", "todo", "high", ["notifications"], 1, None, "Seen on Android 14 after the clock change."),
    ("Orbitly", "idea", "Shared habits with friends", "todo", "low", ["social"], None, None, "Invite a friend, see each other's streaks."),
    ("Orbitly", "improvement", "Heatmap colors in dark mode", "todo", "medium", ["ui"], None, None, "Low contrast on the lowest bucket."),
    ("Orbitly", "note", "Look at Expo SQLite for the queue", "inbox", "medium", [], None, None, "Quick capture from a talk."),
    ("Ledgerline", "bug", "Rounding error on currency conversion", "doing", "high", ["money", "db"], 2, "live-ledger", "1.005 EUR shows as 1.00. Store amounts as numeric(14,2)."),
    ("Ledgerline", "task", "Recurring transactions", "todo", "medium", ["api"], 10, None, ""),
    ("Ledgerline", "improvement", "Paginate /transactions with cursors", "todo", "medium", ["api", "perf"], None, None, ""),
    ("Ledgerline", "task", "OpenAPI docs", "done", "low", ["docs"], None, None, ""),
    ("Pixelforge", "task", "Flood-fill tool with tolerance", "doing", "high", ["tools"], 4, "live-pixel", "Scanline fill, tolerance slider 0-100."),
    ("Pixelforge", "bug", "Layer thumbnails do not refresh after undo", "todo", "medium", ["layers"], None, None, ""),
    ("Pixelforge", "idea", "Onion skin for animations", "todo", "low", ["animation"], None, None, ""),
    ("Pixelforge", "task", "Export to animated GIF", "done", "medium", ["export"], None, None, ""),
    ("Tidepool", "improvement", "Summaries for articles over 5,000 words", "todo", "medium", ["ai"], 7, None, ""),
    ("Tidepool", "bug", "OPML import skips nested folders", "todo", "high", ["import"], None, None, ""),
    ("Nimbus CLI", "task", "Add --dry-run to deploy", "done", "medium", ["cli"], None, None, ""),
    ("Nimbus CLI", "idea", "Preview deploys per branch", "todo", "low", ["cli"], None, None, ""),
    ("Atlas Docs", "note", "Try Starlight before going further", "inbox", "low", [], None, None, ""),
]
for i, (project, kind, title, status, prio, labels, due, claim, body) in enumerate(ITEMS):
    created = ago(days=random.randint(1, 20))
    due_s = (now + timedelta(days=due)).strftime("%Y-%m-%d") if due is not None else None
    c.execute("INSERT INTO items (project_id, kind, title, body, status, priority, labels, due_date, claimed_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
              (pids[project], kind, title, body, status, prio, json.dumps(labels), due_s, claim, created, ago(hours=i + 1)))
    iid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
    event("item_added", f"#{iid} {kind}: {title}", created, project)
    if claim:
        event("item_claimed", f"#{iid}", ago(minutes=20 + i), project, claim)
    if i == 0:
        c.execute("UPDATE items SET plan = ? WHERE id = ?", ("1. Store pending check-ins in MMKV\n2. Replay on reconnect with exponential backoff\n3. Resolve conflicts: latest timestamp wins\n4. E2E test in airplane mode", iid))
        for author, text, m in [("live-orbitly", "Local store is in place, check-ins are queued while offline. Starting the replay logic.", 25),
                                ("user", "Keep the queue under 500 entries, older ones can be dropped.", 15),
                                ("live-orbitly", "Done: capped at 500, oldest dropped first. Tests:\n\n- [x] airplane mode\n- [x] app killed while offline\n- [ ] slow 3G", 4)]:
            c.execute("INSERT INTO comments (item_id, author, body, at) VALUES (?,?,?,?)", (iid, author, text, ago(minutes=m)))
            event("item_commented", f"#{iid} {author}", ago(minutes=m), project)
# the Assistant page: tickets it prepared, one with a detailed plan
PLAN = """## Goal
The daily reminder fires once, at the chosen local time, also on the day the clocks change.

## How it works today
- `src/notifications/schedule.ts:41` adds 24 h to the last reminder, so the next one is an hour off after the change.
- `src/notifications/schedule.ts:58` then plans the missing one again without cancelling the first.

## Steps
1. `schedule.ts:41`: compute the next date from the calendar day and the local time, with `date-fns-tz` (already installed).
2. `schedule.ts:58`: cancel the pending reminder of the habit before planning another.
3. `schedule.test.ts`: add the nights of March 29 and October 25, 2026, in Europe/Paris.

## Watch out for
- Reminders already planned on the phone keep their old date: plan them again when the app starts.

## Checks
- `npm test -- schedule`
- On an emulator, set the date to October 24 and check that a single reminder comes the next day."""
runs = [("Reminder fires twice after DST change", "triage", "The reminder adds 24 hours instead of keeping the local time. The plan computes it from the calendar and cancels the pending one.", 9),
        ("OPML import skips nested folders", "triage", "Only the first level is read. The plan walks the outline and keeps the folder names as tags.", 34),
        ("Paginate /transactions with cursors", "plan", "The plan replaces the offset with a cursor on date and id, and keeps the old parameter for one version.", 130)]
for title, kind, said, m in reversed(runs):
    iid = c.execute("SELECT id FROM items WHERE title = ?", (title,)).fetchone()[0]
    c.execute("INSERT INTO assistant_runs (item_id, kind, state, result, before, after, created_at, started_at, ended_at) VALUES (?,?,'done',?,'{}','{\"x\":1}',?,?,?)", (iid, kind, said, ago(minutes=m + 2), ago(minutes=m + 2), ago(minutes=m)))
c.execute("UPDATE items SET plan = ? WHERE title = ?", (PLAN, runs[0][0]))

event("agent_message", "Flood fill works with tolerance. Can you try it before I open the PR?", ago(minutes=2), "Pixelforge", "live-pixel")

# Chat: conversations with the three agents. A recent check keeps the app from looking at the real ones, and from showing real limits.
EFFORTS = ["low", "medium", "high"]
soon = lambda **kw: int((now + timedelta(**kw)).timestamp())
for agent, models, limits in [
    ("claude", [("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")], [(300, 34, soon(hours=2)), (10080, 21, soon(days=4))]),
    ("codex", [("gpt-6-luna", "GPT-6-Luna")], [(300, 12, soon(hours=3)), (10080, 8, soon(days=5))]),
    ("antigravity", [("gemini-helium", "Gemini Helium")], [(10080, 17, soon(days=3))]),
]:
    c.execute("INSERT INTO agent_info (agent, defaults, models, limits, limits_at, error, checked_at) VALUES (?,?,?,?,?,NULL,?)", (agent, json.dumps({"model": models[0][0], "effort": "medium"}), json.dumps([{"value": v, "name": n, "efforts": EFFORTS} for v, n in models]),
              json.dumps([{"minutes": m, "used": u, "resets_at": r, "name": None} for m, u, r in limits]), iso(now), iso(now + timedelta(hours=1))))

def tool(name, act, title, **kw):
    return ("tool", {"tool": name, "act": act, "title": title, "status": "done", **kw})

CHATS = [  # project, agent, model, title, minutes ago, unread, entries
    ("Orbitly", "claude", "opus", "Retry failed check-ins", 2, 0, [
        ("user", {"text": "The offline queue drops a check-in when the server answers 500. Retry it with a backoff and add a test.", "files": []}),
        ("text", {"text": "I'll look at how the queue replays check-ins first."}),
        tool("Read", "read", "{cwd}/src/sync/queue.ts", output="42 lines"),
        ("text", {"text": "The entry is removed **before** the request succeeds. I'll remove it after, and retry with a growing delay."}),
        tool("Edit", "edit", "{cwd}/src/sync/queue.ts", diffs=[{"path": "{cwd}/src/sync/queue.ts", "diff": " export async function replay(queue: Queue) {\n   for (const entry of queue.pending()) {\n-    queue.remove(entry.id);\n-    await send(entry);\n+    await retry(() => send(entry), { tries: 5, base: 500 });\n+    queue.remove(entry.id);\n   }\n }"}]),
        tool("Bash", "command", "npm test -- queue", output="PASS src/sync/queue.test.ts\n  ✓ replays pending check-ins (12 ms)\n  ✓ keeps an entry until the server accepts it (31 ms)\n\nTests: 2 passed, 2 total"),
        ("text", {"text": "Fixed. A check-in now leaves the queue only once the server accepts it.\n\n- 5 tries, from 0.5 s to 8 s apart\n- 1 new test, both pass"}),
    ]),
    ("Orbitly", "codex", "gpt-6-luna", "Review the heatmap colors", 26, 1, [
        ("user", {"text": "Check the heatmap contrast in dark mode.", "files": []}),
        ("text", {"text": "The lowest bucket has a contrast of 1.4:1. Raising it to `#2f3b52` gives 3.1:1."})]),
    ("Pixelforge", "antigravity", "gemini-helium", "Flood fill edge cases", 48, 0, [
        ("user", {"text": "List the edge cases of the flood fill tool.", "files": []}),
        ("text", {"text": "Three to cover: a fill on the border, a fully transparent layer, and a tolerance of 100."})]),
    ("Ledgerline", "claude", "sonnet", "Plan the numeric migration", 95, 1, [
        ("user", {"text": "Plan the migration of amounts to numeric(14,2).", "files": []}),
        ("text", {"text": "The plan is ready: add the column, copy in batches, then swap."})]),
]
for project, agent, model, title, mins, unread, entries in CHATS:
    cwd = f"{root}/{project}"
    c.execute("INSERT INTO conversations (project_id, agent, title, renamed, cwd, branch, started, model, effort, mode, unread, context, context_window, created_at, updated_at) VALUES (?,?,?,1,?,'main',1,?,'medium','edits',?,?,?,?,?)",
              (pids[project], agent, title, cwd, model, unread, random.randint(30, 90) * 1000, 1000000 if agent == "claude" else 400000, ago(minutes=mins + 5), ago(minutes=mins)))
    cid = c.execute("SELECT last_insert_rowid()").fetchone()[0]
    for i, (kind, data) in enumerate(entries):
        c.execute("INSERT INTO conversation_entries (conversation_id, key, kind, data, at) VALUES (?,?,?,?,?)", (cid, f"demo:{i}", kind, json.dumps(data).replace("{cwd}", cwd), ago(minutes=mins)))

# Orbitly's workspace, as its orchestrator built it
cid = lambda title: c.execute("SELECT id FROM conversations WHERE title = ?", (title,)).fetchone()[0]
c.execute("INSERT INTO workspaces (project_id, name, created_at) VALUES (?, 'Dev', ?), (?, 'Release', ?)", (pids["Orbitly"], ago(days=6), pids["Orbitly"], ago(days=2)))
space = c.execute("SELECT id FROM workspaces WHERE name = 'Dev'").fetchone()[0]
usage = lambda metric, group: {"source": "usage", "metric": metric, "group_by": group, "days": 30}
for z, (kind, title, x, y, w, h, config) in enumerate([
    ("scene", "Release 1.4", -24, -24, 1636, 748, {}),
    ("scene", "Review", 1660, -24, 608, 748, {}),
    ("chat", "", 0, 0, 640, 700, {"conversation_id": cid("Retry failed check-ins")}),
    ("agents", "", 664, 0, 420, 380, {}),
    ("note", "This week", 664, 404, 420, 296, {"text": "## This week\n\n- [x] Streak heatmap\n- [ ] Offline queue\n- [ ] Reminder fired twice\n\n> Beta testers get the build on **Friday**."}),
    ("blocks", "Progress", 1108, 0, 480, 700, {"blocks": [
        {"type": "stat", "title": "Sessions", "hint": "last 30 days", "query": {"source": "sessions", "days": 30}},
        {"type": "stat", "title": "API-equivalent cost", "hint": "last 30 days", "query": usage("cost", "day")},
        {"type": "progress", "title": "Release 1.4", "value": 7, "max": 10, "unit": "tickets"},
        {"type": "time", "title": "Cost per day", "query": usage("cost", "day")},
        {"type": "donut", "title": "Output by model", "query": usage("output", "model")}]}),
    ("chat", "", 1684, 0, 560, 700, {"conversation_id": cid("Review the heatmap colors")}),
]):
    c.execute("INSERT INTO modules (workspace_id, kind, title, x, y, w, h, z, config) VALUES (?,?,?,?,?,?,?,?,?)", (space, kind, title, x, y, w, h, z, json.dumps(config)))
c.execute("INSERT INTO conversations (project_id, agent, title, renamed, cwd, branch, started, model, effort, mode, unread, context, context_window, created_at, updated_at, role) VALUES (?,'claude','Orchestrator',1,?,'main',1,'opus','medium','edits',0,21000,1000000,?,?,'orchestrator')",
          (pids["Orbitly"], f"{root}/Orbitly", ago(minutes=9), ago(minutes=8)))
boss = cid("Orchestrator")
for i, (kind, data) in enumerate([
    ("user", {"text": "Follow release 1.4: progress, cost per day and output by model. Then get someone to check the heatmap contrast.", "files": []}),
    tool("mcp__canvas__add_module", "other", "blocks Progress"),
    tool("mcp__canvas__start_agent", "other", "codex on review/heatmap-contrast"),
    ("text", {"text": "Done.\n\n- **Progress** follows the tickets, the cost and the models, live\n- **Codex** checks the heatmap contrast on its own branch, in the **Review** scene"}),
]):
    c.execute("INSERT INTO conversation_entries (conversation_id, key, kind, data, at) VALUES (?,?,?,?,?)", (boss, f"demo:{i}", kind, json.dumps(data), ago(minutes=8)))

c.execute("INSERT INTO recaps (period, content, at) VALUES (?,?,?)", ("daily", """## Yesterday

- **Orbitly**: streak heatmap shipped, offline queue started.
- **Ledgerline**: currency rounding bug found, migration planned.
- **Pixelforge**: GIF export done.

**Next**: review the Ledgerline migration, test flood fill.""", ago(hours=14)))
c.commit()
print("seeded", len(pids), "projects,", n, "past sessions,", len(ITEMS), "items")
