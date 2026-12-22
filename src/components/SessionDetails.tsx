import { Cpu, ExternalLink, Gauge, GitBranch, Play, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, type Session, type Tokens } from "../lib/api";
import { compact, dateTime, duration, usd } from "../lib/format";
import { useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";
import { ErrorLine, Modal, ProjectLogo, Spinner, StateBadge } from "./ui";

/** "claude-opus-5-6" -> "Opus 5.6" */
export function modelName(id: string): string {
  const m = id.replace(/^claude-/, "").replace(/-\d{8}$/, "").match(/^([a-z]+)-(\d+)(?:-(\d+))?(.*)$/);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}${m[4]}` : id;
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="ud-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

/** Everything known about one session: model, context, cost, tokens. */
export function SessionDetails({ s, onClose, onOpen }: { s: Session; onClose: () => void; onOpen: () => void }) {
  const t = useT();
  const lang = useLang();
  // undefined: still reading; null: the session has no transcript
  const { data, error } = useLive(async () => ({ usage: await api.sessionUsage(s.id) }), [s.id]);
  const u = data?.usage;
  const live = s.state !== "ended";
  const n = (x: number) => compact(x, lang);
  const total = (k: Tokens) => k.input + k.cache_write + k.cache_read + k.output;
  const percent = u?.context_window ? Math.min(100, (u.context / u.context_window) * 100) : null;
  const level = percent === null || percent < 60 ? "good" : percent < 85 ? "warn" : "bad";
  const cost = (c: number | null) => (c === null ? t("udNoPrice") : usd(c, lang));

  return createPortal(
    <Modal
      onClose={onClose}
      title={
        <span className="ud-title">
          <ProjectLogo name={s.project_name ?? "?"} size={38} project={{ id: s.project_id, color: s.project_color, logo_path: s.project_logo }} />
          <span>
            {s.project_name}
            {s.branch && <span className="muted small row gap"><GitBranch size={12} /> {s.branch}</span>}
          </span>
          <StateBadge state={s.state} />
        </span>
      }
      footer={
        <button className="btn primary" onClick={onOpen}>
          {live ? <><ExternalLink size={15} /> {t(s.conversation_id ? "openChatLong" : "udOpenTerminal")}</> : <><Play size={15} /> {t("resume")}</>}
        </button>
      }
    >
      {s.task && <p className="ud-task">{s.task}</p>}
      <ErrorLine error={error} />
      {!data && !error && <p className="muted row gap"><Spinner /> {t("udReading")}</p>}
      {data && !u && <p className="muted">{t("udNone")}</p>}
      {u && (
        <>
          <div className="ud-chips">
            {u.model && <span className="badge ud-model"><Cpu size={13} /> {modelName(u.model)}</span>}
            {u.effort && <span className="badge"><Gauge size={13} /> {t("udEffort")} : {u.effort}</span>}
            {u.fast && <span className="badge"><Zap size={13} /> {t("udFast")}</span>}
          </div>

          <div className="ud-hero">
            <section className="ud-cost">
              <h3>{t("udCost")}</h3>
              <strong>{u.cost_complete ? "≈" : "≥"} {usd(u.cost, lang)}</strong>
              <span>{u.subagent_cost > 0 ? t("udSubCost", { c: usd(u.subagent_cost, lang) }) : t("udCostHint")}</span>
            </section>
            <section className={`ud-context tone-${level}`}>
              <h3>{t("udContext")}</h3>
              <strong>{percent === null ? n(u.context) : `${percent < 10 ? percent.toLocaleString(lang, { maximumFractionDigits: 1 }) : Math.round(percent)} %`}</strong>
              {percent !== null && (
                <div className="ud-meter" role="meter" aria-label={t("udContext")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
                  <i style={{ width: `${percent}%` }} />
                </div>
              )}
              <span>{n(u.context)}{u.context_window ? ` / ${n(u.context_window)}` : ""} tokens</span>
            </section>
          </div>

          <h3 className="ud-h">{t("udTokens")} <span className="muted">{n(total(u.tokens))}</span></h3>
          <dl className="ud-grid four">
            <Stat label={t("udInput")} value={n(u.tokens.input)} />
            <Stat label={t("udCacheWrite")} value={n(u.tokens.cache_write)} />
            <Stat label={t("udCacheRead")} value={n(u.tokens.cache_read)} />
            <Stat label={t("udOutput")} value={n(u.tokens.output)} hint={u.tokens.thinking > 0 ? t("udThinking", { n: n(u.tokens.thinking) }) : undefined} />
          </dl>

          {(u.models.length > 1 || u.models.some((m) => m.cost === null)) && (
            <table className="ud-models">
              <thead><tr><th>{t("udModel")}</th><th>{t("udCalls")}</th><th>Tokens</th><th>{t("udCostShort")}</th></tr></thead>
              <tbody>
                {u.models.map((m) => <tr key={m.model}><td>{modelName(m.model)}</td><td>{n(m.calls)}</td><td>{n(total(m.tokens))}</td><td>{cost(m.cost)}</td></tr>)}
              </tbody>
            </table>
          )}

          <h3 className="ud-h">{t("udActivity")}</h3>
          <dl className="ud-grid">
            <Stat label={t("udTurns")} value={n(u.turns)} />
            <Stat label={t("udActive")} value={duration(u.active_ms)} />
            <Stat label={t("udTools")} value={n(u.tool_calls)} />
            <Stat label={t("udSubagents")} value={n(u.subagents)} />
            <Stat label={t("udCompactions")} value={n(u.compactions)} />
          </dl>
          <p className="muted small">
            {t("udStarted", { d: dateTime(s.started_at, lang) })}{u.version ? ` · Claude Code ${u.version}` : ""}
            <br />{t("udNote")}
          </p>
        </>
      )}
    </Modal>,
    document.body,
  );
}
