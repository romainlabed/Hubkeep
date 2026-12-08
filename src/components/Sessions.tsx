import { GitBranch, Play, Sparkles, Trash2 } from "lucide-react";
import { api, type Session } from "../lib/api";
import { dateTime, timeAgo } from "../lib/format";
import { useAction } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";
import { ErrorLine, Markdown, Spinner, StateBadge } from "./ui";

export function SessionCard({ s, onProject, full }: { s: Session; onProject?: () => void; full?: boolean }) {
  const t = useT();
  const lang = useLang();
  const { busy, error, run } = useAction();
  return (
    <article className={`session-card state-${s.state}`}>
      <header>
        {onProject && s.project_name ? (
          <button className="link strong" onClick={onProject}>{s.project_name}</button>
        ) : (
          <span className="strong">{dateTime(s.started_at, lang)}</span>
        )}
        <StateBadge state={s.state} />
      </header>
      {s.branch && <div className="muted small row gap"><GitBranch size={12} /> {s.branch}</div>}
      <p className="task">{s.task || s.last_prompt || "—"}</p>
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
          <button className="btn small" onClick={() => run(() => api.resumeSession(s.id))}>
            <Play size={14} /> {t("resume")}
          </button>
        </div>
      </footer>
      <ErrorLine error={error} />
    </article>
  );
}
