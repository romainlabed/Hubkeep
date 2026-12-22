import { Bot, ExternalLink, GitBranch, Play, Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Dashboard, Session, SessionState } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useLang, useT, type Key } from "../lib/i18n";
import { Popover } from "./controls";
import { SessionDetails } from "./SessionDetails";
import { openTerminal, Progress } from "./Sessions";
import type { Page } from "./Shell";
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
        <StateBadge state={s.state} />
      </header>
      <p className="task">{s.task || prompt || "—"}</p>
      {s.state === "waiting" && s.message && <p className="agent-says">{s.message}</p>}
      {tickets.map((i) => (
        <button key={i.id} className="agent-ticket" title={i.title} onClick={() => go({ name: "project", projectId: s.project_id, tab: "backlog" })}><Target size={13} /> <span>#{i.id} {i.title}</span></button>
      ))}
      <Progress s={s} />
      <footer>
        <span className="muted small row gap">{timeAgo(s.ended_at ?? s.last_event_at, lang)}{s.branch && <><GitBranch size={12} /> {s.branch}</>}</span>
        <button className="btn small" onClick={onOpen}>{live ? <><ExternalLink size={14} /> {t("openTab")}</> : <><Play size={14} /> {t("resume")}</>}</button>
      </footer>
    </article>
  );
}

/** Title bar button: how many agents run; opens the list of all of them, and of those that just ended. */
export function AgentsButton({ dash, go }: { dash: Dashboard | null; go: (p: Page) => void }) {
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
  const live = dash?.sessions ?? [];
  const ended = (dash?.recent ?? []).filter((s) => s.ended_at && Date.now() - new Date(s.ended_at).getTime() < 86_400_000);
  const count = (state: SessionState) => live.filter((s) => s.state === state).length;
  const show = (s: Session) => { setOpen(false); setDetails(null); openTerminal(s, t); };
  const close = () => setOpen(false);
  return (
    <>
      <button ref={anchor} className={`tb-text ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t("activeAgents")}>
        <Bot size={14} /> {count("working") > 0 ? `${count("working")} ${t("tbWorking")}` : t("agents")}
        {count("waiting") > 0 && <span className="tb-wait">{count("waiting")} {t("tbWaiting")}</span>}
      </button>
      {open && anchor.current && (
        <Popover anchor={anchor.current} onClose={close} width={474}>
          <div className="notif agents-panel">
            <header className="notif-head">
              <strong>{t("agents")}</strong>
              <button className="link small" onClick={() => { close(); go({ name: "dashboard" }); }}>{t("dashboard")}</button>
            </header>
            {live.length + ended.length === 0 && <div className="notif-empty"><Bot size={22} /><span>{t("noAgents")}</span></div>}
            {GROUPS.map(([state, title]) => {
              const list = state === "ended" ? ended : live.filter((s) => s.state === state);
              return list.length > 0 && (
                <section key={state}>
                  <h4>{t(title)} <span className="muted">{list.length}</span></h4>
                  {list.map((s) => <AgentRow key={s.id} s={s} onDetails={() => { close(); setDetails(s); }} onOpen={() => show(s)} go={(p) => { close(); go(p); }} />)}
                </section>
              );
            })}
          </div>
        </Popover>
      )}
      {details && <SessionDetails s={details} onClose={() => setDetails(null)} onOpen={() => show(details)} />}
    </>
  );
}
