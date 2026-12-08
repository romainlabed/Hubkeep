import { Activity, AlertTriangle, Bot, CheckCircle2, FolderKanban, Hourglass, Inbox, Plug, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { Page } from "../components/Shell";
import { SessionCard } from "../components/Sessions";
import { Empty, ErrorLine, Markdown, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";

const EVENT_LABEL: Record<string, [string, string]> = {
  session_start: ["started a session", "a démarré une session"],
  session_end: ["ended a session", "a terminé une session"],
  task: ["task", "tâche"],
  waiting: ["is waiting", "attend une réponse"],
  item_added: ["new item", "nouveau ticket"],
  item_updated: ["item updated", "ticket mis à jour"],
  captured: ["captured", "capture"],
  summary: ["session summarized", "session résumée"],
  conflict: ["conflict risk", "risque de conflit"],
  project_registered: ["project registered", "projet enregistré"],
  agent_launched: ["agent launched", "agent lancé"],
  resumed: ["session resumed", "session reprise"],
  summary_skipped: ["summary skipped", "résumé ignoré"],
  recap_skipped: ["recap skipped", "récap ignoré"],
};

export function Dashboard({ go }: { go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const { data, error } = useLive(api.dashboard);
  const [hooksOk, setHooksOk] = useState(true);
  const recap = useAction();

  useEffect(() => {
    api.integration().then((i) => setHooksOk(i.hooks_installed));
  }, []);

  if (!data) return <ErrorLine error={error} />;
  const working = data.sessions.filter((s) => s.state === "working").length;
  const waiting = data.sessions.filter((s) => s.state === "waiting").length;
  const tiles = [
    { label: t("activeAgents"), value: data.sessions.length, sub: `${working} ${t("working").toLowerCase()}`, icon: <Bot size={18} />, page: undefined },
    { label: t("waitingForYou"), value: waiting, icon: <Hourglass size={18} />, warn: waiting > 0 },
    { label: t("openItems"), value: data.stats.open_items, icon: <FolderKanban size={18} />, page: { name: "projects" } as Page },
    { label: t("inbox"), value: data.stats.inbox, icon: <Inbox size={18} />, page: { name: "inbox" } as Page },
    { label: t("doneWeek"), value: data.stats.done_week, icon: <CheckCircle2 size={18} /> },
  ];

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("dashboard")}</h1>
      </header>
      {data.server_error && <p className="notice danger"><AlertTriangle size={16} /> {t("serverError", { e: data.server_error })}</p>}
      {!hooksOk && (
        <div className="callout">
          <Plug size={20} />
          <div>
            <strong>{t("setupTitle")}</strong>
            <p>{t("setupBody")}</p>
          </div>
          <button className="btn primary" onClick={() => go({ name: "settings", tab: "integration" })}>{t("openSettings")}</button>
        </div>
      )}
      <div className="tiles">
        {tiles.map((tile) => (
          <button key={tile.label} className={`tile ${tile.warn ? "warn" : ""}`} disabled={!tile.page} onClick={() => tile.page && go(tile.page)}>
            <span className="tile-label">{tile.icon} {tile.label}</span>
            <span className="tile-value">{tile.value}</span>
            {tile.sub && <span className="muted small">{tile.sub}</span>}
          </button>
        ))}
      </div>

      <div className="dash-grid">
        <section className="panel span-2">
          <h2>{t("liveAgents")}</h2>
          {data.sessions.length === 0 ? (
            <Empty icon={<Bot size={28} />}>{t("noAgents")}</Empty>
          ) : (
            <div className="cards">
              {data.sessions.map((s) => (
                <SessionCard key={s.id} s={s} onProject={() => go({ name: "project", projectId: s.project_id })} />
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="section-head">
            <h2>{t("latestRecap")}</h2>
            <button className="btn small ghost" disabled={recap.busy} onClick={() => recap.run(() => api.generateRecap("daily"))}>
              {recap.busy ? <Spinner /> : <Sparkles size={14} />} {t("generate")}
            </button>
          </div>
          <ErrorLine error={recap.error} />
          {data.recap ? (
            <div className="recap-box">
              <span className="muted small">{timeAgo(data.recap.at, lang)}</span>
              <Markdown text={data.recap.content} />
            </div>
          ) : (
            <p className="muted">{t("noRecaps")}</p>
          )}
        </section>

        <section className="panel span-2">
          <h2>{t("recentSessions")}</h2>
          {data.recent.length === 0 && <p className="muted">{t("noSessions")}</p>}
          <div className="cards">
            {data.recent.map((s) => (
              <SessionCard key={s.id} s={s} onProject={() => go({ name: "project", projectId: s.project_id })} />
            ))}
          </div>
        </section>

        <section className="panel">
          <h2><Activity size={16} /> {t("activity")}</h2>
          <ul className="feed">
            {data.events.map((e) => (
              <li key={e.id}>
                <span className={`dot ev-${e.kind}`} aria-hidden />
                <div>
                  <div>
                    {e.project_name && (
                      <button className="link strong" onClick={() => e.project_id && go({ name: "project", projectId: e.project_id })}>{e.project_name}</button>
                    )}{" "}
                    {EVENT_LABEL[e.kind]?.[lang === "en" ? 0 : 1] ?? e.kind}
                  </div>
                  {e.detail && <div className="muted small clamp">{e.detail}</div>}
                </div>
                <span className="muted small nowrap">{timeAgo(e.at, lang)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
