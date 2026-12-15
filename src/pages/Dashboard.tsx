import { Activity, AlertTriangle, BarChart3, Bot, CheckCircle2, Flame, FolderKanban, Hourglass, Inbox, ListTodo, Plug, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { Page } from "../components/Shell";
import { SessionCard } from "../components/Sessions";
import { BarChart, RankBars, StackBar } from "../components/charts";
import { Empty, ErrorLine, Markdown, ProjectLogo, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { eventMeta } from "../lib/events";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";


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
    { label: t("activeAgents"), value: data.sessions.length, sub: `${working} ${t("working").toLowerCase()}`, icon: <Bot size={18} />, page: undefined, hero: true },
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
          <button key={tile.label} className={`tile ${tile.hero ? "hero" : ""} ${tile.warn ? "warn" : ""}`} disabled={!tile.page} onClick={() => tile.page && go(tile.page)}>
            <span className="tile-label">{tile.icon} {tile.label}</span>
            <span className="tile-value">{tile.value}</span>
            {tile.sub && <span className="muted small">{tile.sub}</span>}
          </button>
        ))}
      </div>

      <div className="dash-layout">
        <div className="dash-main">
          <section className="panel">
            <div className="section-head">
              <h2><BarChart3 size={16} /> {t("activity14")}</h2>
              <span className="muted small">{data.daily.reduce((a, d) => a + d.sessions, 0)} {t("sessionsStarted")}</span>
            </div>
            <BarChart
              label={t("activity14")}
              data={data.daily.map((d) => {
                const date = new Date(d.day + "T12:00:00");
                return {
                  x: date.toLocaleDateString(lang, { day: "numeric", month: "short" }),
                  value: d.sessions,
                  tip: <><strong>{date.toLocaleDateString(lang, { weekday: "short", day: "numeric", month: "short" })}</strong><br />{d.sessions} {t("sessionsStarted")} · {d.done} {t("done").toLowerCase()}</>,
                };
              })}
            />
          </section>

          <section className="panel">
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
            <h2>{t("recentSessions")}</h2>
            {data.recent.length === 0 && <p className="muted">{t("noSessions")}</p>}
            <div className="cards">
              {data.recent.slice(0, 4).map((s) => (
                <SessionCard key={s.id} s={s} onProject={() => go({ name: "project", projectId: s.project_id })} />
              ))}
            </div>
          </section>
        </div>

        <div className="dash-side">
          <section className="panel">
            <h2><ListTodo size={16} /> {t("backlogChart")}</h2>
            <StackBar label={t("backlogChart")} parts={(["inbox", "todo", "doing", "review", "done"] as const).map((k) => ({ name: t(k), value: data.backlog[k] }))} />
          </section>

          <section className="panel">
            <h2><Flame size={16} /> {t("busiest")}</h2>
            {data.top.length === 0 ? <p className="muted small">{t("noData")}</p> : (
              <RankBars rows={data.top.map((p) => ({ key: p.id, value: p.sessions, name: <><ProjectLogo name={p.name} size={22} project={p} /> {p.name}</>, onClick: () => go({ name: "project", projectId: p.id }) }))} />
            )}
          </section>

          <section className="panel">
            <div className="section-head">
              <h2><Sparkles size={16} /> {t("latestRecap")}</h2>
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

          <section className="panel">
            <h2><Activity size={16} /> {t("activity")}</h2>
            <ul className="feed">
              {data.events.slice(0, 12).map((e) => (
                <li key={e.id}>
                  <span className={`feed-ico tone-${eventMeta(e.kind).tone}`} aria-hidden>{eventMeta(e.kind).icon}</span>
                  <div>
                    <div>
                      {e.project_name && (
                        <button className="link strong" onClick={() => e.project_id && go({ name: "project", projectId: e.project_id })}>{e.project_name}</button>
                      )}{" "}
                      {eventMeta(e.kind).label[lang === "en" ? 0 : 1]}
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
    </div>
  );
}
