import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { BarChart3, Bell, BellOff, Bot, Hourglass, FolderKanban, Inbox, LayoutDashboard, LayoutGrid, MessageSquarePlus, MessagesSquare, Minus, Moon, NotebookText, Plug, Settings, Sparkles, Square, Sun, X, Zap } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type AgentId, type Dashboard, type TopBar } from "../lib/api";
import { eventMeta } from "../lib/events";
import { timeAgo } from "../lib/format";
import { AgentsButton } from "./AgentsPanel";
import { useAction, useLive } from "../lib/hooks";
import { ChatList } from "./ChatList";
import { Popover } from "./controls";
import { openTerminal } from "./Sessions";
import { QuotaTicker } from "./TopBar";
import { ErrorLine, Spinner } from "./ui";
import { useLang, useT } from "../lib/i18n";

export type Page = { name: "dashboard" | "stats" | "projects" | "project" | "inbox" | "assistant" | "tools" | "recaps" | "settings" | "chat"; projectId?: number; tab?: string; chatId?: number; workspaceId?: number; moduleId?: number; agent?: AgentId; draft?: string }; // chat without an id: a new conversation, with `agent`

export function TitleBar({ dash, bar, theme, onTheme, go, onCapture }: { dash: Dashboard | null; bar: TopBar; theme: "light" | "dark"; onTheme: () => void; go: (p: Page) => void; onCapture?: () => void }) {
  const t = useT();
  const w = getCurrentWindow();
  const waiting = dash?.sessions.filter((s) => s.state === "waiting").length ?? 0;
  const serverOk = dash ? !dash.server_error : true;
  const bell = useRef<HTMLButtonElement>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const box = useRef<HTMLButtonElement>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const inbox = dash?.stats.inbox ?? 0;
  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src="/logo.svg" alt="" width={18} height={18} />
        <span data-tauri-drag-region>Hubkeep</span>
      </div>
      <div className="tb-info" data-tauri-drag-region>
        {bar.quotas && <QuotaTicker bar={bar} go={go} />}
        {bar.agents && <AgentsButton dash={dash} bar={bar} go={go} />}
        <button className={`tb-text tb-live ${serverOk ? "" : "bad"}`} onClick={() => go({ name: "settings", tab: "integration" })} title={dash?.server_error ?? t("tbServerOk")}>
          <span className="tb-dot" /> {serverOk ? t("tbOnline") : t("tbOffline")}
        </button>
        {onCapture && <button className="tb-icon" onClick={onCapture} title={t("capture")} aria-label={t("capture")}><Zap size={16} /></button>}
        <button ref={box} className={`tb-icon ${inboxOpen ? "on" : ""}`} onClick={() => setInboxOpen(!inboxOpen)} title={t("inbox")} aria-label={t("inbox")} aria-expanded={inboxOpen}>
          <Inbox size={16} />
          {inbox > 0 && <span className="tb-badge">{inbox}</span>}
        </button>
        {inboxOpen && box.current && <InboxPanel anchor={box.current} go={(p) => { setInboxOpen(false); go(p); }} onClose={() => setInboxOpen(false)} />}
        <button ref={bell} className={`tb-icon ${notifOpen ? "on" : ""}`} onClick={() => setNotifOpen(!notifOpen)} aria-label={t("tbNotifications")} aria-expanded={notifOpen}>
          <Bell size={16} />
          {waiting > 0 && <span className="tb-badge warn">{waiting}</span>}
        </button>
        {notifOpen && bell.current && <Notifications anchor={bell.current} dash={dash} go={(p) => { setNotifOpen(false); go(p); }} onClose={() => setNotifOpen(false)} />}
        <button className="tb-icon" onClick={onTheme} title={theme === "dark" ? t("tbLight") : t("tbDark")} aria-label={theme === "dark" ? t("tbLight") : t("tbDark")}>
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button className="tb-icon" onClick={() => go({ name: "settings" })} title={t("settings")} aria-label={t("settings")}><Settings size={16} /></button>
      </div>
      <div className="win-controls">
        <button onClick={() => w.minimize()} aria-label="Minimize"><Minus size={15} /></button>
        <button onClick={() => w.toggleMaximize()} aria-label="Maximize"><Square size={12} /></button>
        <button className="close" onClick={() => w.close()} aria-label="Close"><X size={16} /></button>
      </div>
    </div>
  );
}

/** Two modes: the hub (projects, stats, tickets) and the conversations with the agents. */
export function Sidebar({ page, mini, go, onMode, dash, onNewChat }: { page: Page; mini?: boolean; go: (p: Page) => void; onMode: (chat: boolean) => void; dash: Dashboard | null; onNewChat: () => void }) {
  const t = useT();
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion);
  }, []);
  const convos = useLive(api.listConversations);
  const chat = page.name === "chat";
  const waiting = convos.data?.filter((c) => c.state === "waiting" && !c.archived).length ?? 0;
  const nav: [Page["name"], ReactNode, string][] = [
    ["dashboard", <LayoutDashboard size={18} />, t("dashboard")],
    ["stats", <BarChart3 size={18} />, t("stats")],
    ["projects", <FolderKanban size={18} />, t("projects")],
    ["assistant", <Bot size={18} />, t("assistant")],
    ["tools", <Plug size={18} />, t("tools")],
    ["recaps", <NotebookText size={18} />, t("recaps")],
  ];
  const current = page.name === "project" ? "projects" : page.name;
  return (
    <nav className={`sidebar ${mini ? "mini" : ""}`}>
      <div className="segmented side-modes">
        <button className={chat ? "" : "on"} aria-pressed={!chat} onClick={() => chat && onMode(false)} title="Hub"><LayoutGrid size={15} /> <span>Hub</span></button>
        <button className={chat ? "on" : ""} aria-pressed={chat} onClick={() => !chat && onMode(true)} title="Chat">
          <MessagesSquare size={15} /> <span>Chat</span>
          {!chat && waiting > 0 && <span className="side-dot" role="img" aria-label={t("waitingForYou")} title={t("waitingForYou")} />}
        </button>
      </div>
      {chat ? <ChatList convos={convos.data} dash={dash} current={page.chatId ?? null} go={go} /> : nav.map(([name, icon, label]) => (
        <button key={name} className={`nav ${current === name ? "active" : ""}`} title={mini ? label : undefined} onClick={() => go({ name })}>
          {icon}
          <span>{label}</span>
        </button>
      ))}
      {!chat && <div className="grow" />}
      <button className="new-chat-btn" onClick={onNewChat} title={mini ? t("newChat") : undefined}>
        <MessageSquarePlus size={18} />
        <span>{t("newChat")}</span>
      </button>
      {version && <span className="sidebar-version">Hubkeep v{version}</span>}
    </nav>
  );
}

const NOTIFY_KINDS = ["agent_message", "agent_error", "waiting", "conflict", "session_end", "summary", "item_added", "captured", "agent_launched"];

/** Inbox panel: the latest notes, and their triage by the assistant. */
function InboxPanel({ anchor, go, onClose }: { anchor: HTMLElement; go: (p: Page) => void; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const { data } = useLive(() => api.listItems(null, "inbox"));
  const { busy, error, run } = useAction();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <Popover anchor={anchor} onClose={onClose} width={380}>
      <div className="notif">
        <header className="notif-head">
          <strong>{t("inbox")}</strong>
          <span className="row gap">
            <button className="btn small" disabled={busy || !data?.length} onClick={() => run(async () => { await api.triageInbox(null); go({ name: "assistant" }); })}>{busy ? <Spinner /> : <Sparkles size={13} />} {t("triage")}</button>
            <button className="link small" onClick={() => go({ name: "inbox" })}>{t("seeAll")}</button>
          </span>
        </header>
        <ErrorLine error={error} />
        {data?.length === 0 && <div className="notif-empty"><Inbox size={22} /><span>{t("inboxEmpty")}</span></div>}
        <section>
          {data?.slice(0, 8).map((i) => (
            <button key={i.id} className="notif-row tone-accent" onClick={() => go({ name: "inbox" })}>
              <span className="feed-ico"><Inbox size={13} /></span>
              <span className="notif-text"><b className="clamp">{i.title}</b>{i.project_name && <span>{i.project_name}</span>}</span>
              <time>{timeAgo(i.created_at, lang)}</time>
            </button>
          ))}
        </section>
      </div>
    </Popover>
  );
}

/** Bell panel: agents waiting for the user, recent notable events. */
function Notifications({ anchor, dash, go, onClose }: { anchor: HTMLElement; dash: Dashboard | null; go: (p: Page) => void; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const waiting = dash?.sessions.filter((s) => s.state === "waiting") ?? [];
  const events = (dash?.events ?? []).filter((e) => NOTIFY_KINDS.includes(e.kind)).slice(0, 6);
  const empty = !waiting.length && !events.length;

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
              <button key={s.id} className="notif-row tone-waiting" onClick={() => { onClose(); openTerminal(s, t); }}>
                <span className="feed-ico"><Hourglass size={13} /></span>
                <span className="notif-text"><b>{s.project_name}</b><span className="clamp">{s.message || s.task || s.last_prompt || "—"}</span></span>
                <time>{timeAgo(s.last_event_at, lang)}</time>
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
