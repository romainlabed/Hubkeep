import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { BarChart3, Bell, BellOff, Bot, Hourglass, FolderKanban, Inbox, LayoutDashboard, Minus, Moon, NotebookText, Plus, Settings, Square, Sun, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Dashboard, type Item } from "../lib/api";
import { eventMeta } from "../lib/events";
import { timeAgo } from "../lib/format";
import { Popover } from "./controls";
import { openTerminal } from "./Sessions";
import { useLang, useT } from "../lib/i18n";

export type Page = { name: "dashboard" | "stats" | "projects" | "project" | "inbox" | "assistant" | "recaps" | "settings"; projectId?: number; tab?: string };

export function TitleBar({ dash, theme, onTheme, go }: { dash: Dashboard | null; theme: "light" | "dark"; onTheme: () => void; go: (p: Page) => void }) {
  const t = useT();
  const w = getCurrentWindow();
  const working = dash?.sessions.filter((s) => s.state === "working").length ?? 0;
  const waiting = dash?.sessions.filter((s) => s.state === "waiting").length ?? 0;
  const serverOk = dash ? !dash.server_error : true;
  const bell = useRef<HTMLButtonElement>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src="/logo.svg" alt="" width={18} height={18} />
        <span data-tauri-drag-region>Hubkeep</span>
      </div>
      <div className="tb-info" data-tauri-drag-region>
        {working > 0 && (
          <button className="tb-text" onClick={() => go({ name: "dashboard" })} title={t("activeAgents")}>
            <Bot size={14} /> {working} {t("tbWorking")}
          </button>
        )}
        <button className={`tb-text tb-live ${serverOk ? "" : "bad"}`} onClick={() => go({ name: "settings", tab: "integration" })} title={dash?.server_error ?? t("tbServerOk")}>
          <span className="tb-dot" /> {serverOk ? t("tbOnline") : t("tbOffline")}
        </button>
        <button ref={bell} className={`tb-icon ${notifOpen ? "on" : ""}`} onClick={() => setNotifOpen(!notifOpen)} aria-label={t("tbNotifications")} aria-expanded={notifOpen}>
          <Bell size={16} />
          {waiting + (dash?.stats.inbox ?? 0) > 0 && <span className={`tb-badge ${waiting ? "warn" : ""}`}>{waiting + (dash?.stats.inbox ?? 0)}</span>}
        </button>
        {notifOpen && bell.current && <Notifications anchor={bell.current} dash={dash} go={(p) => { setNotifOpen(false); go(p); }} onClose={() => setNotifOpen(false)} />}
        <button className="tb-icon" onClick={onTheme} title={theme === "dark" ? t("tbLight") : t("tbDark")} aria-label={theme === "dark" ? t("tbLight") : t("tbDark")}>
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
      <div className="win-controls">
        <button onClick={() => w.minimize()} aria-label="Minimize"><Minus size={15} /></button>
        <button onClick={() => w.toggleMaximize()} aria-label="Maximize"><Square size={12} /></button>
        <button className="close" onClick={() => w.close()} aria-label="Close"><X size={16} /></button>
      </div>
    </div>
  );
}

export function Sidebar({ page, go, inboxCount, onCapture }: { page: Page; go: (p: Page) => void; inboxCount: number; onCapture: () => void }) {
  const t = useT();
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion);
  }, []);
  const nav: [Page["name"], ReactNode, string, number?][] = [
    ["dashboard", <LayoutDashboard size={18} />, t("dashboard")],
    ["stats", <BarChart3 size={18} />, t("stats")],
    ["projects", <FolderKanban size={18} />, t("projects")],
    ["inbox", <Inbox size={18} />, t("inbox"), inboxCount],
    ["assistant", <Bot size={18} />, t("assistant")],
    ["recaps", <NotebookText size={18} />, t("recaps")],
    ["settings", <Settings size={18} />, t("settings")],
  ];
  const current = page.name === "project" ? "projects" : page.name;
  return (
    <nav className="sidebar">
      {nav.map(([name, icon, label, count]) => (
        <button key={name} className={`nav ${current === name ? "active" : ""}`} onClick={() => go({ name })}>
          {icon}
          <span>{label}</span>
          {!!count && <span className="count">{count}</span>}
        </button>
      ))}
      <div className="grow" />
      <button className="capture-btn" onClick={onCapture}>
        <Plus size={18} />
        <span>{t("capture")}</span>
      </button>
      {version && <span className="sidebar-version">Hubkeep v{version}</span>}
    </nav>
  );
}

const NOTIFY_KINDS = ["agent_message", "agent_error", "waiting", "conflict", "session_end", "summary", "item_added", "captured", "agent_launched"];

/** Bell panel: agents waiting for the user, latest inbox notes, recent notable events. */
function Notifications({ anchor, dash, go, onClose }: { anchor: HTMLElement; dash: Dashboard | null; go: (p: Page) => void; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const [inbox, setInbox] = useState<Item[] | null>(null);
  useEffect(() => {
    api.listItems(null, "inbox").then(setInbox, () => setInbox([]));
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const waiting = dash?.sessions.filter((s) => s.state === "waiting") ?? [];
  const events = (dash?.events ?? []).filter((e) => NOTIFY_KINDS.includes(e.kind)).slice(0, 6);
  const empty = !waiting.length && !inbox?.length && !events.length;

  return (
    <Popover anchor={anchor} onClose={onClose} width={380}>
      <div className="notif">
        <header className="notif-head">
          <strong>{t("tbNotifications")}</strong>
          <button className="link small" onClick={() => go({ name: "dashboard" })}>{t("seeAll")}</button>
        </header>
        {empty && <div className="notif-empty"><BellOff size={22} /><span>{t("notifEmpty")}</span></div>}
        {waiting.length > 0 && (
          <section>
            <h4>{t("waitingForYou")}</h4>
            {waiting.map((s) => (
              <button key={s.id} className="notif-row tone-warn" onClick={() => { onClose(); openTerminal(s, t); }}>
                <span className="feed-ico"><Hourglass size={13} /></span>
                <span className="notif-text"><b>{s.project_name}</b><span className="clamp">{s.message || s.task || s.last_prompt || "—"}</span></span>
                <time>{timeAgo(s.last_event_at, lang)}</time>
              </button>
            ))}
          </section>
        )}
        {!!inbox?.length && (
          <section>
            <h4>{t("inbox")} <span className="muted">{inbox.length}</span></h4>
            {inbox.slice(0, 3).map((i) => (
              <button key={i.id} className="notif-row tone-accent" onClick={() => go({ name: "inbox" })}>
                <span className="feed-ico"><Inbox size={13} /></span>
                <span className="notif-text"><b className="clamp">{i.title}</b>{i.project_name && <span>{i.project_name}</span>}</span>
                <time>{timeAgo(i.created_at, lang)}</time>
              </button>
            ))}
          </section>
        )}
        {events.length > 0 && (
          <section>
            <h4>{t("activity")}</h4>
            {events.map((e) => {
              const m = eventMeta(e.kind);
              return (
                <button key={e.id} className={`notif-row tone-${m.tone}`} onClick={() => go(e.project_id ? { name: "project", projectId: e.project_id, tab: "events" } : { name: "dashboard" })}>
                  <span className="feed-ico">{m.icon}</span>
                  <span className="notif-text"><b>{e.project_name ?? "Hubkeep"} <span className="muted">{m.label[lang === "en" ? 0 : 1]}</span></b>{e.detail && <span className="clamp">{e.detail}</span>}</span>
                  <time>{timeAgo(e.at, lang)}</time>
                </button>
              );
            })}
          </section>
        )}
      </div>
    </Popover>
  );
}
