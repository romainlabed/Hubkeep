import { Activity, AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Bot, CalendarDays, Cpu, FolderKanban, Hourglass, ListTodo, Plug, RefreshCw, Sparkles, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { blend, Donut, RankBars, StackBar, TimeChart } from "../components/charts";
import { modelName } from "../components/SessionDetails";
import { SessionCard } from "../components/Sessions";
import type { Page } from "../components/Shell";
import { QuotaItem, shownLimits } from "../components/TopBar";
import { Empty, ErrorLine, Markdown, projectColor, ProjectLogo, Spinner } from "../components/ui";
import { addDays, Calendar, dayKey, listDays, rank, sum, toDate, useMetrics, type Metric } from "../components/usage";
import { api, type Stats, type TopBar } from "../lib/api";
import { AGENT_IDS, problemKind, refreshAgents, useAgents, useFreshAgents } from "../lib/agents";
import { eventMeta } from "../lib/events";
import { compact, duration, timeAgo, usd } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";

const TILES: Metric[] = ["cost", "work_ms", "tokens", "sessions"];

/** The week in numbers; the tile picked drives the charts. `today`: stats of the current day, with the whole history in `days`. */
function Week({ stats, metric, setMetric, go }: { stats: Stats; metric: Metric; setMetric: (m: Metric) => void; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const metrics = useMetrics();
  const today = dayKey(new Date());
  const days = listDays(addDays(today, -13), today);
  const rows = stats.days.filter((r) => r.day >= days[0]);
  const week = rows.filter((r) => r.day >= days[7]);
  const { label, format, unit } = metrics[metric];
  const project = (id: number) => stats.projects.find((p) => p.id === id);
  const series = rank(rows, (r) => r.project, (r) => r[metric]).map(([id]) => ({ id: String(id), name: project(id)?.name ?? "?", color: projectColor(project(id)?.name ?? "?", project(id)?.color) }));
  const ranking = rank(week, (r) => r.project, (r) => r[metric]);
  const total = sum(ranking, ([, v]) => v);
  // five rows at most, the others together; under 0.5 % they would not be seen
  const others = sum(ranking.slice(5), ([, v]) => v) > total * 0.005;
  const top = ranking.slice(0, others ? 4 : 5);
  const rest = sum(ranking.slice(4), ([, v]) => v);
  const share = (v: number) => (v / total).toLocaleString(lang, { style: "percent", maximumFractionDigits: 0 });

  return (
    <>
      <div className="tiles four">
        {TILES.map((m) => {
          const perDay = days.map((d) => sum(rows.filter((r) => r.day === d), (r) => r[m]));
          const now = sum(perDay.slice(7), (v) => v);
          const old = sum(perDay.slice(0, 7), (v) => v);
          const max = Math.max(...perDay) || 1;
          return (
            <button key={m} className={`tile metric ${m === metric ? "hero" : ""}`} aria-pressed={m === metric} onClick={() => setMetric(m)}>
              <span className="tile-label">{metrics[m].icon} {metrics[m].label}</span>
              <span className="tile-value">{m === "cost" && (sum(week, (r) => r.unpriced) ? "≥ " : "≈ ")}{metrics[m].format(now)}</span>
              <span className="tile-foot">
                <span className="tile-delta" title={t("vsPrevious", { d: "" })}>
                  {old > 0 && <>{now >= old ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}{(now / old - 1).toLocaleString(lang, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 })}</>}
                </span>
                <span className="spark" aria-hidden>{perDay.map((v, i) => <i key={i} className={i < 7 ? "old" : ""} style={{ height: `${Math.max(8, (v / max) * 100)}%` }} />)}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="dash-layout stretch">
        <section className="panel">
          <div className="section-head">
            <h2><BarChart3 size={16} /> {t("perDay", { m: label })}</h2>
            <span className="muted small">{t("chartHint")}</span>
          </div>
          <TimeChart label={t("perDay", { m: label })} height={286} format={format} unit={unit} series={series} points={days.map((d, i) => {
            const list = rows.filter((r) => r.day === d);
            return {
              key: d,
              x: toDate(d).toLocaleDateString(lang, { day: "numeric", month: "short" }),
              title: toDate(d).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" }),
              values: series.map((s) => sum(list.filter((r) => String(r.project) === s.id), (r) => r[metric])),
              dim: i < 7,
            };
          })} />
        </section>
        <section className="panel">
          <div className="section-head"><h2><FolderKanban size={16} /> {t("projectsUsed")}</h2>{total > 0 && <strong className="rank-total">{format(total)}</strong>}</div>
          {ranking.length === 0 ? <p className="muted small">{t("noData")}</p> : (
            <RankBars big format={format} rows={[
              ...top.map(([id, value]) => {
                const p = project(id);
                return { key: id, value, note: share(value), fill: blend([{ color: projectColor(p?.name ?? "?", p?.color), value }], "right"), name: <>{p && <ProjectLogo name={p.name} size={24} project={p} />} {p?.name}</>, onClick: () => go({ name: "project", projectId: id }) };
              }),
              ...(others ? [{ key: "other", value: rest, note: share(rest), fill: "var(--text-3)", name: t("others") }] : []),
            ]} />
          )}
        </section>
      </div>
    </>
  );
}

/** Today: a few numbers, and one lane per project showing the hours its agents worked. */
function Today({ stats }: { stats: Stats }) {
  const t = useT();
  const lang = useLang();
  const now = new Date();
  const rows = stats.hours;
  const lanes = rank(rows, (r) => r.project, (r) => r.work_ms + r.tokens / 1e6).map(([id]) => stats.projects.find((p) => p.id === id)!).filter(Boolean);
  const facts = [
    [t("udCostShort"), usd(sum(rows, (r) => r.cost), lang)],
    [t("fWork"), duration(sum(rows, (r) => r.work_ms))],
    [t("fPrompts"), compact(stats.events.prompts, lang)],
    [t("fWaits"), compact(stats.events.waits, lang)],
  ];
  return (
    <section className="panel">
      <h2><Sun size={16} /> {t("today")}</h2>
      <dl className="ud-grid four">{facts.map(([k, v]) => <div key={k} className="ud-stat"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {lanes.length === 0 ? <p className="muted">{t("noWorkToday")}</p> : (
        <div className="lanes">
          {lanes.map((p) => (
            <div key={p.id} className="lane">
              <span className="lane-name"><ProjectLogo name={p.name} size={20} project={p} /> <span className="clamp1">{p.name}</span></span>
              {Array.from({ length: 24 }, (_, h) => {
                const ms = sum(rows.filter((r) => r.project === p.id && r.hour === h), (r) => r.work_ms);
                const title = `${p.name}, ${h} h – ${h + 1} h : ${ms ? duration(ms) : "0"}`;
                return <span key={h} className={`lane-cell ${h === now.getHours() ? "now" : ""}`} title={title}>{ms > 0 && <i style={{ background: projectColor(p.name, p.color), opacity: 0.3 + 0.7 * Math.min(1, ms / 3_600_000) }} />}</span>;
              })}
            </div>
          ))}
          <div className="lane lane-axis"><span />{Array.from({ length: 24 }, (_, h) => <span key={h}>{h % 3 ? "" : `${h} h`}</span>)}</div>
        </div>
      )}
    </section>
  );
}

/** What is used of each AI plan. */
function Quotas({ bar, go }: { bar: TopBar; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const agents = useAgents();
  const check = useAction();
  const refresh = () => check.run(refreshAgents);
  useFreshAgents();
  const shown = AGENT_IDS.filter((id) => bar.quota_agents.includes(id));
  return (
    <section className={`quotas ${shown.reduce((n, id) => n + shownLimits(bar, agents[id]).length, 0) > 4 ? "many" : ""}`} aria-label={t("quotas")}>
      {shown.map((id) => {
        const a = agents[id];
        return (
          <QuotaItem key={id} id={id} info={a} bar={bar} card go={go} title={a?.limits_at ? t("quotaRead", { d: timeAgo(a.limits_at, lang) }) : undefined}>
            {!a?.limits.length && <small>{a?.error ? t(problemKind(a.error) ?? "cProblem") : check.busy ? t("cChecking") : t("quotaNone")}</small>}
          </QuotaItem>
        );
      })}
      <button className="icon-btn" aria-label={t("cRecheck")} title={t("cRecheck")} disabled={check.busy} onClick={refresh}>{check.busy ? <Spinner /> : <RefreshCw size={14} />}</button>
    </section>
  );
}

export function Dashboard({ bar, go }: { bar: TopBar; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const metrics = useMetrics();
  const { data, error } = useLive(api.dashboard);
  const { data: stats, error: statsError } = useLive(() => { const d = dayKey(new Date()); return api.stats(d, d, null); });
  const [metric, setMetric] = useState<Metric>("cost");
  const [hooksOk, setHooksOk] = useState(true);
  const recap = useAction();

  useEffect(() => {
    api.integration().then((i) => setHooksOk(i.hooks_installed));
  }, []);

  if (!data || !stats) return <ErrorLine error={error ?? statsError} />;
  const waiting = data.sessions.filter((s) => s.state === "waiting").length;
  const today = dayKey(new Date());
  const models = rank(stats.days.filter((r) => r.model && r.day >= addDays(today, -6)), (r) => r.model, (r) => r.tokens).slice(0, 5);

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("dashboard")}</h1>
        <button className="link row gap" onClick={() => go({ name: "stats" })}>{t("allStats")} <ArrowRight size={14} /></button>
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
      {bar.quotas && bar.quota_agents.length > 0 && <Quotas bar={bar} go={go} />}
      <Week stats={stats} metric={metric} setMetric={setMetric} go={go} />

      <section className="panel">
        <div className="section-head">
          <h2><Bot size={16} /> {t("liveAgents")} {data.sessions.length > 0 && <span className="badge">{data.sessions.length}</span>}</h2>
          {waiting > 0 && <span className="badge state-waiting"><Hourglass size={13} /> {t("waitingForYou")} : {waiting}</span>}
        </div>
        {data.sessions.length === 0 ? (
          <Empty icon={<Bot size={28} />}>{t("noAgents")}</Empty>
        ) : (
          <div className="cards live">
            {data.sessions.map((s) => (
              <SessionCard key={s.id} s={s} onProject={() => go({ name: "project", projectId: s.project_id })} />
            ))}
          </div>
        )}
      </section>

      <div className="stats-two">
        <Today stats={stats} />
        <section className="panel dash-calendar">
          <div className="section-head"><h2><CalendarDays size={16} /> {t("last6Months")}</h2><span className="muted small">{metrics[metric].label} · {t("calendarHint")}</span></div>
          <Calendar rows={stats.days} metric={metric} last={today} days={182} onDay={(day) => go({ name: "stats", tab: day })} />
        </section>
      </div>

      <div className="dash-layout">
        <div className="dash-main">
          <section className="panel">
            <h2>{t("recentSessions")}</h2>
            {data.recent.length === 0 && <p className="muted">{t("noSessions")}</p>}
            <div className="cards">
              {data.recent.slice(0, 4).map((s) => (
                <SessionCard key={s.id} s={s} onProject={() => go({ name: "project", projectId: s.project_id })} />
              ))}
            </div>
          </section>

          <section className="panel">
            <h2><Activity size={16} /> {t("activity")}</h2>
            <ul className="feed">
              {data.events.slice(0, 8).map((e) => (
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

        <div className="dash-side">
          <section className="panel">
            <div className="section-head"><h2><Cpu size={16} /> {t("models")}</h2><span className="muted small">{t("mTokens")}, {t("last7").toLowerCase()}</span></div>
            {models.length === 0 ? <p className="muted small">{t("noData")}</p> : (
              <Donut label={t("models")} format={metrics.tokens.format} parts={models.map(([id, value], i) => ({ key: id, value, color: `var(--s${i + 1})`, name: modelName(id) }))} />
            )}
          </section>

          <section className="panel">
            <h2><ListTodo size={16} /> {t("backlogChart")}</h2>
            <StackBar label={t("backlogChart")} parts={(["inbox", "todo", "doing", "review", "done"] as const).map((k) => ({ name: t(k), value: data.backlog[k] }))} />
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
        </div>
      </div>
    </div>
  );
}
