import { Bot, ExternalLink, GitBranch, Play, Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Dashboard, Session, SessionState, TopBar } from "../lib/api";
import { AgentMark } from "../lib/agents";
import { timeAgo } from "../lib/format";
import { useLang, useT, type Key } from "../lib/i18n";
import { Popover } from "./controls";
import { SessionDetails } from "./SessionDetails";
import { openTerminal, Progress } from "./Sessions";
import type { Page } from "./Shell";
import { AgentDots } from "./TopBar";
import { ProjectLogo, StateBadge } from "./ui";

const GROUPS: [SessionState, Key][] = [["waiting", "waitingForYou"], ["working", "gWorking"], ["background", "gBackground"], ["idle", "gIdle"], ["ended", "gEnded"]];

function AgentRow({ s, onDetails, onOpen, go }: { s: Session; onDetails: () => void; onOpen: () => void; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const tickets: { id: number; title: string }[] = JSON.parse(s.claimed ?? "[]");
  const live = s.state !== "ended";
  const prompt = s.last_prompt?.trimStart().startsWith("<") ? null : s.last_prompt;
  return (
    <article className={`agent-row session-card state-${s.state} clickable`}>
      <button className="card-hit" onClick={onDetails} aria-label={t("sessionDetails")} title={t("sessionDetails")} />
      <header>
        <span className="row gap"><ProjectLogo name={s.project_name ?? "?"} size={26} project={{ id: s.project_id, color: s.project_color, logo_path: s.project_logo }} /> <b>{s.project_name}</b></span>
        <span className="row gap"><AgentMark agent={s.agent} /> <StateBadge state={s.state} /></span>
      </header>
      <p className="task">{s.task || prompt || "—"}</p>
      {s.state === "waiting" && s.message && <p className="agent-says">{s.message}</p>}
      {tickets.map((i) => (
        <button key={i.id} className="agent-ticket" title={i.title} onClick={() => go({ name: "project", projectId: s.project_id, tab: "backlog" })}><Target size={13} /> <span>#{i.id} {i.title}</span></button>
      ))}
      <Progress s={s} />
      <footer>
        <span className="muted small row gap">{timeAgo(s.ended_at ?? s.last_event_at, lang)}{s.branch && <><GitBranch size={12} /> {s.branch}</>}</span>
        <button className="btn small" onClick={onOpen}>{live ? <><ExternalLink size={14} /> {t(s.conversation_id ? "openChat" : "openTab")}</> : <><Play size={14} /> {t("resume")}</>}</button>
      </footer>
    </article>
  );
}

/** The running agents by state, and those that just ended. */
export function AgentsList({ dash, onDetails, onOpen, go }: { dash: Dashboard | null; onDetails: (s: Session) => void; onOpen: (s: Session) => void; go: (p: Page) => void }) {
  const t = useT();
  const live = dash?.sessions ?? [];
  const ended = (dash?.recent ?? []).filter((s) => s.ended_at && Date.now() - new Date(s.ended_at).getTime() < 86_400_000);
  return (
    <div className="notif agents-panel">
      <header className="notif-head">
        <strong>{t("agents")}</strong>
        <button className="link small" onClick={() => go({ name: "dashboard" })}>{t("dashboard")}</button>
      </header>
      {live.length === 0 && <div className="notif-empty"><Bot size={22} /><span>{t("noAgents")}</span></div>}
      {GROUPS.map(([state, title]) => {
        const list = state === "ended" ? ended : live.filter((s) => s.state === state);
        return list.length > 0 && (
          <section key={state}>
            <h4>{t(title)} <span className="muted">{list.length}</span></h4>
            {list.map((s) => <AgentRow key={s.id} s={s} onDetails={() => onDetails(s)} onOpen={() => onOpen(s)} go={go} />)}
          </section>
        );
      })}
    </div>
  );
}

/** Title bar button: the running agents by state; opens the list of them. */
export function AgentsButton({ dash, bar, go }: { dash: Dashboard | null; bar: TopBar; go: (p: Page) => void }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<Session | null>(null); // outlives the panel, which closes on any click outside
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const show = (s: Session) => { setOpen(false); setDetails(null); openTerminal(s, t); };
  const close = () => setOpen(false);
  return (
    <>
      <button ref={anchor} className={`tb-text ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t("activeAgents")}>
        <AgentDots sessions={dash?.sessions ?? []} bar={bar} />
      </button>
      {open && anchor.current && (
        <Popover anchor={anchor.current} onClose={close} width={474}>
          <AgentsList dash={dash} onDetails={(d) => { close(); setDetails(d); }} onOpen={show} go={(p) => { close(); go(p); }} />
        </Popover>
      )}
      {details && <SessionDetails s={details} onClose={() => setDetails(null)} onOpen={() => show(details)} />}
    </>
  );
}
