import { ExternalLink, GitBranch, Play, Sparkles, Terminal, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, type Session } from "../lib/api";
import { dateTime, timeAgo } from "../lib/format";
import { useAction } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { toast } from "./controls";
import { SessionDetails } from "./SessionDetails";
import { ErrorLine, Markdown, Spinner, StateBadge } from "./ui";

/** Show the terminal the agent runs in; a closed session is resumed in a new tab. */
export async function openTerminal(s: Session, t: (k: Key) => string) {
  const r = await api.resumeSession(s.id).catch((e) => void toast(String(e), true));
  if (r === "not_found") toast(t("tabNotFound"), true);
  if (r === "opened" && s.state !== "ended") toast(t("newTabOpened"));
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
        <StateBadge state={s.state} />
      </header>
      {s.branch && <div className="muted small row gap"><GitBranch size={12} /> {s.branch}</div>}
      <p className="task">{s.task || (s.last_prompt?.trimStart().startsWith("<") ? null : s.last_prompt) || "—"}</p>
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
              <button className="icon-btn" title={t("delete")} onClick={() => confirm(t("confirmDelete")) && run(() => api.deleteSession(s.id))}>
                <Trash2 size={14} />
              </button>
              <button className="btn small ghost" disabled={busy} onClick={() => run(() => api.summarizeSession(s.id))}>
                {busy ? <Spinner /> : <Sparkles size={14} />} {t("summarize")}
              </button>
            </>
          )}
          <button className="btn small" disabled={busy} onClick={open}>
            {live ? <><ExternalLink size={14} /> {t("openTab")}</> : <><Play size={14} /> {t("resume")}</>}
          </button>
        </div>
      </footer>
      <ErrorLine error={error} />
    </article>
  );
}
