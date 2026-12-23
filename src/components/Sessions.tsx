import { ExternalLink, GitBranch, Play, Sparkles, Terminal, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, type Session } from "../lib/api";
import { dateTime, duration, timeAgo } from "../lib/format";
import { useAction } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { nav } from "../lib/nav";
import { AgentMark } from "../lib/agents";
import { ask, toast } from "./controls";
import { SessionDetails } from "./SessionDetails";
import { ErrorLine, Markdown, Spinner, StateBadge } from "./ui";

/** Show the agent where it runs: its conversation in the app, or its terminal. A closed session is resumed. False: a message said why not. */
export async function openTerminal(s: Session, t: (k: Key) => string): Promise<boolean> {
  const chat = (chatId: number) => { nav.chat({ name: "chat", chatId }); return true; };
  if (s.conversation_id) return chat(s.conversation_id);
  if (s.state === "ended" && nav.inApp) {
    const id = await api.adoptSession(s.id).catch((e) => (String(e) === "session_live" ? null : void toast(String(e), true)));
    if (id) return chat(id);
    if (id === undefined) return false;
  }
  const r = await api.resumeSession(s.id).catch((e) => void toast(String(e), true));
  if (r === "not_found") toast(t("tabNotFound"), true);
  if (r === "opened" && s.state !== "ended") toast(t("newTabOpened"));
  return !!r && r !== "not_found";
}

/** Time worked on the task against the range the agent announced. */
export function Progress({ s }: { s: Session }) {
  const t = useT();
  if (!s.est_min || !s.est_max || s.state === "ended") return null;
  const running = s.state === "working" || s.state === "background";
  const worked = s.worked_s + (running && s.state_since ? Math.max(0, Date.now() / 1000 - s.state_since) : 0);
  const spent = duration(worked * 1000);
  const range = s.est_min === s.est_max ? `${s.est_max} min` : `${s.est_min}–${s.est_max} min`;
  const done = s.state === "idle";
  const late = !done && worked > s.est_max * 60;
  // never 100 % before the agent says it is over
  const percent = done ? 100 : Math.min(99, Math.round((worked / (s.est_max * 60)) * 100));
  return (
    <div className={`progress ${done ? "tone-good" : late ? "tone-warn" : ""}`}>
      <div className="row between small">
        <b>{done ? t("progressDone") : late ? t("progressLate") : `≈ ${percent} %`}</b>
        <span className="muted">{t("progressOf", { spent, range })}</span>
      </div>
      <div className="progress-track" role="progressbar" aria-label={t("progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        {/* from the low estimate on, the agent may finish at any time */}
        {!done && !late && <span className="progress-window" style={{ left: `${(s.est_min / s.est_max) * 100}%` }} />}
        <i style={{ width: `${late ? 100 : percent}%` }} />
      </div>
    </div>
  );
}

export function SessionCard({ s, onProject, full }: { s: Session; onProject?: () => void; full?: boolean }) {
  const t = useT();
  const lang = useLang();
  const { busy, error, run } = useAction();
  const [details, setDetails] = useState(false);
  const live = s.state !== "ended";
  const open = () => run(() => openTerminal(s, t));
  const background: string[] = s.state === "background" && s.background ? JSON.parse(s.background) : [];
  return (
    <article className={`session-card state-${s.state} clickable`}>
      {/* covers the card, under its other buttons */}
      <button className="card-hit" onClick={() => setDetails(true)} aria-label={t("sessionDetails")} title={t("sessionDetails")} />
      {details && <SessionDetails s={s} onClose={() => setDetails(false)} onOpen={() => { setDetails(false); open(); }} />}
      <header>
        {onProject && s.project_name ? (
          <button className="link strong" onClick={onProject}>{s.project_name}</button>
        ) : (
          <span className="strong">{dateTime(s.started_at, lang)}</span>
        )}
        <span className="row gap"><AgentMark agent={s.agent} /> <StateBadge state={s.state} /></span>
      </header>
      {s.branch && <div className="muted small row gap"><GitBranch size={12} /> {s.branch}</div>}
      <p className="task">{s.task || (s.last_prompt?.trimStart().startsWith("<") ? null : s.last_prompt) || "—"}</p>
      <Progress s={s} />
      {live && s.state !== "working" && s.message && <p className="agent-says">{s.message}</p>}
      {background.length > 0 && (
        <ul className="background-tasks" aria-label={t("background")}>
          {background.map((b, i) => <li key={i} title={b}><Terminal size={12} /> <span>{b}</span></li>)}
        </ul>
      )}
      {full && s.summary && <div className="summary"><Markdown text={s.summary} /></div>}
      <footer>
        <span className="muted small" title={dateTime(s.last_event_at, lang)}>{timeAgo(s.last_event_at, lang)}</span>
        <div className="row gap">
          {full && (
            <>
              <button className="icon-btn" title={t("delete")} onClick={async () => (await ask(t("confirmDelete"))) && run(() => api.deleteSession(s.id))}>
                <Trash2 size={14} />
              </button>
              <button className="btn small ghost" disabled={busy} onClick={() => run(() => api.summarizeSession(s.id))}>
                {busy ? <Spinner /> : <Sparkles size={14} />} {t("summarize")}
              </button>
            </>
          )}
          <button className="btn small" disabled={busy} onClick={open}>
            {live ? <><ExternalLink size={14} /> {t(s.conversation_id ? "openChat" : "openTab")}</> : <><Play size={14} /> {t("resume")}</>}
          </button>
        </div>
      </footer>
      <ErrorLine error={error} />
    </article>
  );
}
