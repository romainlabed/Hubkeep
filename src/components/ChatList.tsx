import { Archive, ArchiveRestore, ChevronRight, CircleCheck, Hourglass, Loader2, MessageSquare, MoreHorizontal, Pencil, Plus, Search, Terminal, Trash2, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { api, type Conversation, type Dashboard, type Session } from "../lib/api";
import { AgentMark } from "../lib/agents";
import { timeAgo } from "../lib/format";
import { useLang, useT, type Key } from "../lib/i18n";
import { Popover, toast } from "./controls";
import { openTerminal } from "./Sessions";
import type { Page } from "./Shell";
import { Modal, ProjectLogo } from "./ui";

type Group = { id: number | null; name: string; color: string | null; logo: string | null; at: string; convos: Conversation[]; terminals: Session[] };

const CLOSED_KEY = "hubkeep.chatClosed"; // folded projects
const loadClosed = (): string[] => JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");

/** Conversations by project, the most recently active first, with the agents that run in a terminal. */
export function ChatList({ convos, dash, current, go }: { convos: Conversation[] | null; dash: Dashboard | null; current: number | null; go: (p: Page) => void }) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [closed, setClosed] = useState(loadClosed);
  const [deleting, setDeleting] = useState<Conversation | null>(null);

  const groups = new Map<number | null, Group>();
  const group = (id: number | null, name: string, color: string | null, logo: string | null, at: string) => {
    if (!groups.has(id)) groups.set(id, { id, name, color, logo, at, convos: [], terminals: [] });
    const g = groups.get(id)!;
    if (at > g.at) g.at = at;
    return g;
  };
  const q = search.trim().toLowerCase();
  const match = (...texts: (string | null | undefined)[]) => !q || texts.some((x) => x?.toLowerCase().includes(q));
  const old = convos?.filter((c) => c.archived) ?? [];
  for (const c of convos ?? []) {
    if (!!c.archived !== archived || !match(c.title, c.project_name)) continue;
    group(c.project_id, c.project_name ?? t("cNoProject"), c.project_color, c.project_logo, c.updated_at).convos.push(c);
  }
  for (const s of archived ? [] : dash?.sessions ?? []) {
    if (s.conversation_id || !match(s.task, s.last_prompt, s.project_name)) continue;
    group(s.project_id, s.project_name ?? "?", s.project_color ?? null, s.project_logo ?? null, s.last_event_at).terminals.push(s);
  }
  const list = [...groups.values()].sort((a, b) => b.at.localeCompare(a.at));
  const toggle = (id: string) => {
    const next = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id];
    setClosed(next);
    localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
  };
  const act = (p: Promise<unknown>) => p.catch((e) => toast(String(e), true));

  return (
    <div className="chat-list">
      <button className={`nav new-chat ${current === null ? "active" : ""}`} onClick={() => go({ name: "chat" })}><Plus size={18} /> <span>{t("cNew")}</span></button>
      <label className="chat-search"><Search size={14} /><input value={search} placeholder={t("cSearch")} aria-label={t("cSearch")} onChange={(e) => setSearch(e.target.value)} /></label>
      <div className="chat-groups">
        {convos && !list.length && <p className="muted small chat-none">{q || archived ? t("cNoMatch") : t("cNone")}</p>}
        {list.map((g) => {
          const id = String(g.id);
          const open = !!q || !closed.includes(id);
          return (
            <section key={id}>
              <header>
                <button className="chat-project" aria-expanded={open} onClick={() => toggle(id)}>
                  <ChevronRight size={13} className={open ? "open" : ""} />
                  {g.id === null ? <MessageSquare size={15} /> : <ProjectLogo name={g.name} size={18} project={{ id: g.id, color: g.color, logo_path: g.logo }} />}
                  <span>{g.name}</span>
                </button>
                <button className="icon-btn" title={t("cNewIn", { p: g.name })} aria-label={t("cNewIn", { p: g.name })} onClick={() => go({ name: "chat", projectId: g.id ?? undefined, tab: g.id === null ? "none" : undefined })}><Plus size={14} /></button>
              </header>
              {open && g.terminals.map((s) => <TerminalRow key={s.id} s={s} />)}
              {open && g.convos.map((c) => (
                <Row key={c.id} c={c} on={c.id === current} open={() => go({ name: "chat", chatId: c.id })}
                  onArchive={() => act(api.updateConversation(c.id, { archived: !c.archived }).then(() => { if (!c.archived && c.id === current) go({ name: "chat" }); }))}
                  onRename={(title) => act(api.updateConversation(c.id, { title }))}
                  onDelete={() => setDeleting(c)} />
              ))}
            </section>
          );
        })}
      </div>
      {(old.length > 0 || archived) && <button className={`link small chat-archived ${archived ? "on" : ""}`} aria-pressed={archived} onClick={() => setArchived(!archived)}><Archive size={13} /> {t("cArchived", { n: old.length })}</button>}
      {deleting && (
        <Modal small title={deleting.title} onClose={() => setDeleting(null)} footer={
          <>
            <button className="btn" autoFocus onClick={() => setDeleting(null)}>{t("cancel")}</button>
            <button className="btn danger" onClick={() => { act(api.deleteConversation(deleting.id)); if (deleting.id === current) go({ name: "chat" }); setDeleting(null); }}><Trash2 size={15} /> {t("delete")}</button>
          </>
        }>
          <p>{t("cDeleteText")}</p>
        </Modal>
      )}
    </div>
  );
}

const STATES: Record<string, [Key, React.ReactNode, string]> = {
  working: ["cWorking", <Loader2 size={12} className="spin" />, "working"],
  background: ["background", <Terminal size={12} />, "background"],
  waiting: ["cWaiting", <Hourglass size={12} />, "waiting"],
  error: ["cError", <TriangleAlert size={12} />, "error"],
  unread: ["cDone", <CircleCheck size={12} />, "done"],
};

function RowState({ state, at }: { state: string; at: string }) {
  const t = useT();
  const lang = useLang();
  const s = STATES[state];
  return s ? <span className={`chat-state ${s[2]}`}>{s[1]} {t(s[0])}</span> : <span className="chat-state">{timeAgo(at, lang)}</span>;
}

function Row({ c, on, open, onRename, onArchive, onDelete }: { c: Conversation; on: boolean; open: () => void; onRename: (t: string) => void; onArchive: () => void; onDelete: () => void }) {
  const t = useT();
  const row = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const rename = () => { if (title?.trim() && title !== c.title) onRename(title); setTitle(null); };
  const item = (icon: React.ReactNode, label: string, f: () => void, danger = false) => (
    <button role="menuitem" className={`menu-item ${danger ? "danger" : ""}`} onClick={() => { setMenu(false); f(); }}>{icon} {label}</button>
  );
  return (
    <div ref={row} className={`chat-row ${on ? "on" : ""} ${menu ? "menu" : ""}`} onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}>
      {title !== null ? (
        <input className="chat-rename" autoFocus value={title} aria-label={t("cRename")} onChange={(e) => setTitle(e.target.value)} onBlur={rename}
          onKeyDown={(e) => { if (e.key === "Enter") rename(); else if (e.key === "Escape") { e.stopPropagation(); setTitle(null); } }} />
      ) : (
        <button className="chat-open" onClick={open} title={c.title} aria-current={on || undefined}>
          <AgentMark agent={c.agent} />
          <span><b>{c.title}</b><RowState state={c.state === "idle" && c.unread ? "unread" : c.state} at={c.updated_at} /></span>
        </button>
      )}
      <button className="icon-btn chat-more" aria-label={t("cMenu")} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={15} /></button>
      {menu && row.current && (
        <Popover anchor={row.current} onClose={() => setMenu(false)}>
          <div role="menu" onKeyDown={(e) => e.key === "Escape" && setMenu(false)}>
            {item(<Pencil size={14} />, t("cRename"), () => setTitle(c.title))}
            {item(c.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, t(c.archived ? "cUnarchive" : "cArchive"), onArchive)}
            {item(<Trash2 size={14} />, t("delete"), onDelete, true)}
          </div>
        </Popover>
      )}
    </div>
  );
}

function TerminalRow({ s }: { s: Session }) {
  const t = useT();
  const prompt = s.last_prompt?.trimStart().startsWith("<") ? null : s.last_prompt;
  const title = s.task || prompt || s.branch || "—";
  return (
    <div className="chat-row">
      <button className="chat-open" title={`${t("cInTerminal")} · ${title}`} onClick={() => openTerminal(s, t)}>
        <span className={`ai-mark ai-${s.agent}`} style={{ width: 18, height: 18 }} role="img" aria-label={t("cInTerminal")}><Terminal size={12} /></span>
        <span><b>{title}</b><RowState state={s.state} at={s.last_event_at} /></span>
      </button>
    </div>
  );
}
