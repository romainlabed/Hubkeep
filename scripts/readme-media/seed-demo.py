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
for t in ["comments", "attachments", "items", "events", "sessions", "recaps", "projects"]:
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
event("agent_message", "Flood fill works with tolerance. Can you try it before I open the PR?", ago(minutes=2), "Pixelforge", "live-pixel")

c.execute("INSERT INTO recaps (period, content, at) VALUES (?,?,?)", ("daily", """## Yesterday

- **Orbitly**: streak heatmap shipped, offline queue started.
- **Ledgerline**: currency rounding bug found, migration planned.
- **Pixelforge**: GIF export done.

**Next**: review the Ledgerline migration, test flood fill.""", ago(hours=14)))
c.commit()
print("seeded", len(pids), "projects,", n, "past sessions,", len(ITEMS), "items")
