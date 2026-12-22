import { Activity, BarChart3, CalendarDays, Clock, Cpu, FolderKanban, Layers, Lightbulb, Trophy, Undo2, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Heatmap, RankBars, StackBar, TimeChart, type Series } from "../components/charts";
import { Select } from "../components/controls";
import { addDays, Calendar, dayKey, daysBetween, listDays, rank, sum, toDate, useMetrics, type Metric } from "../components/usage";
import { modelName, SessionDetails } from "../components/SessionDetails";
import { openTerminal } from "../components/Sessions";
import type { Page } from "../components/Shell";
import { ErrorLine, projectColor, ProjectLogo } from "../components/ui";
import { api, type Session, type UsageRow } from "../lib/api";
import { compact, duration, usd } from "../lib/format";
import { useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";

type Split = "project" | "model" | "kind";
type Step = "hour" | "day" | "week" | "month";
type Range = { from: string | null; to: string }; // from null: since the beginning

const KINDS = ["input", "cache_write", "cache_read", "output"] as const;
const PRESETS: [Key, number | null][] = [["today", 1], ["days7", 7], ["days30", 30], ["days90", 90], ["year1", 365], ["allTime", null]];
const LISTED = { project: 7, model: 5, kind: 4 }; // listed one by one, the rest is grouped as "others"; models and kinds: --s1..--s5

/** "mcp__hubkeep__add_item" -> "hubkeep · add_item" */
const toolName = (tool: string) => tool.replace(/^mcp__(.+?)__(.+)$/, "$1 · $2");

function Fact({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="ud-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} className={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}

export function StatsPage({ go, day }: { go: (p: Page) => void; day?: string }) {
  const t = useT();
  const lang = useLang();
  const metrics = useMetrics();
  const today = dayKey(new Date());
  const [range, setRange] = useState<Range>(() => (day ? { from: day, to: day } : { from: addDays(today, -29), to: today }));
  const [zooms, setZooms] = useState<Range[]>([]); // ranges to go back to
  const [project, setProject] = useState<number | null>(null);
  const [metric, setMetric] = useState<Metric>("cost");
  const [splitWanted, setSplit] = useState<Split>("project");
  const [stepWanted, setStep] = useState<Step | null>(null);
  const [view, setView] = useState<"bars" | "total" | "table">("bars");
  const [hidden, setHidden] = useState<string[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const { data, error } = useLive(() => api.stats(range.from ?? "", range.to, project), [range.from, range.to, project]);

  if (!data) return <div className="page"><ErrorLine error={error} /></div>;

  const pick = (r: Range) => { setRange(r); setZooms([]); setStep(null); };
  const zoom = (r: Range) => { setZooms([...zooms, range]); setRange(r); setStep(null); };
  const presetFrom = (n: number | null) => (n === null ? null : addDays(today, 1 - n));

  // ---- rows of the range, and of the same length of time just before
  const first = data.days[0]?.day ?? today;
  const from = range.from ?? (first < range.to ? first : range.to);
  const length = daysBetween(from, range.to) + 1;
  const all = data.days.filter((r) => project === null || r.project === project);
  const rows = all.filter((r) => r.day >= from && r.day <= range.to);
  const beforeFrom = addDays(from, -length);
  const before = all.filter((r) => r.day >= beforeFrom && r.day < from);
  const comparable = range.from !== null && beforeFrom >= first; // else the days before were not followed
  const days = listDays(from, range.to);

  // ---- metrics
  const { label, format, unit } = metrics[metric];
  const value = (r: UsageRow) => r[metric];
  const total = sum(rows, value);
  const change = (m: Metric) => {
    if (!comparable) return t("notComparable");
    const old = sum(before, (r) => r[m]);
    if (!old) return t("emptyBefore");
    return t("vsBefore", { d: (sum(rows, (r) => r[m]) / old - 1).toLocaleString(lang, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }) });
  };

  // ---- series: what a bar is made of, in the tooltip, the legend and the table
  const byModel = metric === "cost" || metric === "tokens"; // the others are not known by model
  const split: Split = splitWanted === "kind" ? (metric === "tokens" ? "kind" : "project") : splitWanted === "model" && !byModel ? "project" : splitWanted;
  const projectOf = (id: number) => data.projects.find((p) => p.id === id);
  const idOf = (r: UsageRow) => (split === "model" ? r.model : String(r.project));
  const order = rank(data.days, idOf, (r) => r.tokens).map(([id]) => id);
  const slotOf = (r: UsageRow) => {
    const id = idOf(r);
    return order.indexOf(id) >= 0 && order.indexOf(id) < LISTED[split] ? id : "other";
  };
  const candidates: Series[] = split === "kind"
    ? KINDS.map((k, i) => ({ id: k, name: t(({ input: "udInput", cache_write: "udCacheWrite", cache_read: "udCacheRead", output: "udOutput" } as const)[k]), color: `var(--s${i + 1})` }))
    : [
        ...order.slice(0, LISTED[split]).map((id, i) => {
          const p = projectOf(Number(id));
          return split === "model" ? { id, name: modelName(id), color: `var(--s${i + 1})` } : { id, name: p?.name ?? "?", color: projectColor(p?.name ?? "?", p?.color) };
        }),
        { id: "other", name: t("others"), color: "var(--text-3)" },
      ];
  const part = (list: UsageRow[], id: string) => (split === "kind" ? sum(list, (r) => r[id as (typeof KINDS)[number]]) : sum(list.filter((r) => slotOf(r) === id), value));
  const series = candidates.map((s) => ({ ...s, total: part(rows, s.id) })).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
  const shown = series.filter((s) => !hidden.includes(s.id));

  // ---- time buckets
  const steps: Step[] = length === 1 ? ["hour"] : ["day", "week", "month"];
  const step: Step = length === 1 ? "hour" : stepWanted ?? (length <= 62 ? "day" : length <= 370 ? "week" : "month");
  const bucketOf = (day: string) => (step === "month" ? `${day.slice(0, 7)}-01` : step === "week" ? addDays(day, -((toDate(day).getDay() + 6) % 7)) : day);
  const date = (day: string, o: Intl.DateTimeFormatOptions) => toDate(day).toLocaleDateString(lang, o);
  const short: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: length > 330 ? "2-digit" : undefined };
  const point = (key: string, x: string, title: string, list: UsageRow[]) => ({ key, x, title, values: shown.map((s) => part(list, s.id)) });
  const grouped = new Map<string, UsageRow[]>();
  for (const r of rows) grouped.set(bucketOf(r.day), [...(grouped.get(bucketOf(r.day)) ?? []), r]);
  const buckets = step === "hour" ? [] : [...new Set(days.map(bucketOf))];
  const points = step === "hour"
    ? Array.from({ length: 24 }, (_, h) => point(String(h), `${h} h`, `${h} h – ${h + 1} h`, data.hours.filter((r) => r.hour === h)))
    : buckets.map((b) => point(
        b,
        date(b, step === "month" ? { month: "short", year: "2-digit" } : short),
        step === "month" ? date(b, { month: "long", year: "numeric" }) : step === "week" ? t("weekOf", { d: date(b, { day: "numeric", month: "long" }) }) : date(b, { weekday: "long", day: "numeric", month: "long" }),
        grouped.get(b) ?? [],
      ));
  const bucketEnd = (b: string) => days.filter((d) => bucketOf(d) === b).at(-1)!;
  const onZoom = length === 1 ? undefined : (a: number, b: number) => {
    const next = { from: buckets[a] < from ? from : buckets[a], to: bucketEnd(buckets[b]) };
    if (next.from !== from || next.to !== range.to) zoom(next);
  };
  // running totals, against the same number of days before
  const visible = (list: UsageRow[]) => sum(shown, (s) => part(list, s.id));
  let run = 0;
  const now = points.map((p) => (run += sum(p.values, (v) => v)));
  let old = 0;
  const past = comparable && step === "day" ? days.map((_, i) => (old += visible(before.filter((r) => r.day === addDays(beforeFrom, i))))) : undefined;

  // ---- calendar: the last 12 months, or the months of the range when it is older
  const lastDay = range.to < addDays(today, -364) ? range.to : today;
  const weekdays = Array.from({ length: 7 }, (_, i) => date(addDays("2024-01-01", i), { weekday: "short" })); // a Monday
  const inWeek = weekdays.map((name, w) => Array.from({ length: 24 }, (_, h) => {
    const v = sum(data.hours.filter((r) => (r.weekday + 6) % 7 === w && r.hour === h), value);
    return { value: v, title: `${name} ${h} h – ${h + 1} h : ${format(v)}` };
  }));

  // ---- rankings and facts
  const projects = rank(rows, (r) => r.project, value);
  const models = rank(rows.filter((r) => r.model), (r) => r.model, (r) => r.tokens).map(([id, tokens]) => {
    const list = rows.filter((r) => r.model === id);
    return { id, tokens, calls: sum(list, (r) => r.calls), cached: sum(list, (r) => r.cache_read) / (sum(list, (r) => r.input + r.cache_write + r.cache_read) || 1), cost: sum(list, (r) => r.cost), unpriced: sum(list, (r) => r.unpriced) };
  }).sort((a, b) => b.cost - a.cost);
  const s = (k: keyof Omit<UsageRow, "day" | "project" | "model">) => sum(rows, (r) => r[k]);
  const cost = s("cost");
  const activeDays = rank(rows, (r) => r.day, (r) => r.tokens).map(([d]) => d).sort();
  let streak = 0;
  let best = 0;
  activeDays.forEach((d, i) => { streak = i && daysBetween(activeDays[i - 1], d) === 1 ? streak + 1 : 1; best = Math.max(best, streak); });
  const topDay = rank(rows, (r) => r.day, value)[0];
  const topHour = rank(data.hours, (r) => r.hour, value)[0];
  const prompt = s("input") + s("cache_write") + s("cache_read");
  const percent = (n: number) => n.toLocaleString(lang, { style: "percent", maximumFractionDigits: n < 0.1 ? 1 : 0 });
  const per = (n: number, by: number) => (by ? usd(n / by, lang) : "—");
  const costSign = s("unpriced") ? "≥ " : "≈ ";
  const toolTotal = sum(data.tools, (x) => x.uses);

  return (
    <div className="page stats">
      <header className="page-head">
        <h1>{t("stats")}</h1>
        <span className="muted">{length === 1 ? date(from, { dateStyle: "full" }) : t("statsRange", { a: date(from, { dateStyle: "medium" }), b: date(range.to, { dateStyle: "medium" }), n: length })}</span>
      </header>
      <ErrorLine error={error} />

      <div className="stats-filters">
        <div className="segmented" role="group" aria-label={t("period")}>
          {PRESETS.map(([key, n]) => {
            const on = range.to === today && range.from === presetFrom(n);
            return <button key={key} className={on ? "on" : ""} aria-pressed={on} onClick={() => pick({ from: presetFrom(n), to: today })}>{t(key)}</button>;
          })}
        </div>
        <label className="row gap small">{t("from")} <input type="date" value={from} max={range.to} onChange={(e) => e.target.value && e.target.value <= range.to && pick({ from: e.target.value, to: range.to })} /></label>
        <label className="row gap small">{t("to")} <input type="date" value={range.to} min={from} max={today} onChange={(e) => e.target.value && e.target.value >= from && e.target.value <= today && pick({ from, to: e.target.value })} /></label>
        <Select label={t("projects")} value={project} onChange={setProject} options={[{ value: null, label: t("allProjects") }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} />
        {zooms.length > 0 && <button className="btn small ghost" onClick={() => { setRange(zooms[zooms.length - 1]); setZooms(zooms.slice(0, -1)); setStep(null); }}><Undo2 size={14} /> {t("zoomOut")}</button>}
      </div>

      <div className="tiles">
        {(Object.keys(metrics) as Metric[]).map((m) => (
          <button key={m} className={`tile metric ${m === metric ? "hero" : ""}`} aria-pressed={m === metric} onClick={() => setMetric(m)}>
            <span className="tile-label">{metrics[m].icon} {metrics[m].label}</span>
            <span className="tile-value">{m === "cost" && costSign}{metrics[m].format(s(m))}</span>
            <span className="muted small">{change(m)}</span>
          </button>
        ))}
      </div>

      <section className="panel">
        <div className="section-head wrap">
          <h2><BarChart3 size={16} /> {label}</h2>
          <div className="row gap wrap">
            {byModel && <Segmented label={t("splitBy")} value={split} onChange={(v) => { setSplit(v); setHidden([]); }} options={[["project", t("byProject")], ["model", t("byModel")], ...(metric === "tokens" ? [["kind", t("byKind")] as [Split, string]] : [])]} />}
            {steps.length > 1 && <Segmented label={t("step")} value={step} onChange={setStep} options={steps.map((x) => [x, t(({ hour: "stepHour", day: "stepDay", week: "stepWeek", month: "stepMonth" } as const)[x])])} />}
            <Segmented label={t("view")} value={view} onChange={setView} options={[["bars", t("viewBars")], ["total", t("viewTotal")], ["table", t("viewTable")]]} />
          </div>
        </div>
        {total === 0 ? <p className="muted">{t("noData")}</p> : view === "table" ? (
          <div className="stats-scroll">
            <table className="ud-models">
              <thead><tr><th>{t("period")}</th>{shown.map((x) => <th key={x.id}>{x.name}</th>)}<th>{t("total")}</th></tr></thead>
              <tbody>{points.map((p) => <tr key={p.key}><td>{p.title}</td>{p.values.map((v, i) => <td key={i}>{v ? format(v) : "—"}</td>)}<td><b>{format(sum(p.values, (v) => v))}</b></td></tr>)}</tbody>
            </table>
          </div>
        ) : (
          <TimeChart label={label} points={points} series={shown} format={format} unit={unit} onZoom={onZoom}
            average={view === "bars" && points.length > 2 ? { name: t("average"), value: sum(points, (p) => sum(p.values, (v) => v)) / points.length } : undefined}
            curve={view === "total" ? { now, past, nowName: t("thisPeriod"), pastName: t("periodBefore") } : undefined} />
        )}
        <ul className="legend">
          {view === "total" ? (
            <>
              <li><i style={{ background: "var(--accent)" }} />{t("thisPeriod")} <b>{format(now.at(-1) ?? 0)}</b></li>
              {past && <li><i style={{ background: "var(--text-3)" }} />{t("periodBefore")} <b>{format(past.at(-1) ?? 0)}</b></li>}
            </>
          ) : series.map((x) => {
            const off = hidden.includes(x.id);
            return (
              <li key={x.id}>
                <button aria-pressed={!off} title={t("legendHint")} onClick={() => setHidden(off ? hidden.filter((h) => h !== x.id) : [...hidden, x.id])}>
                  <i style={{ background: x.color }} />{x.name} <b>{format(x.total)}</b> <span className="muted">{percent(x.total / sum(series, (y) => y.total))}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {onZoom && view !== "table" && total > 0 && <p className="muted small">{t("zoomHint")}</p>}
      </section>

      <section className="panel">
        <div className="section-head"><h2><CalendarDays size={16} /> {t("calendar")}</h2><span className="muted small">{label} · {t("calendarHint")}</span></div>
        <Calendar rows={all} metric={metric} last={lastDay} days={365} onDay={(day) => zoom({ from: day, to: day })} />
      </section>

      <div className="stats-two">
        <section className="panel">
          <div className="section-head"><h2><Clock size={16} /> {t("rhythm")}</h2><span className="muted small">{label}</span></div>
          <Heatmap label={t("rhythm")} rows={weekdays} columns={Array.from({ length: 24 }, (_, h) => (h % 3 ? "" : `${h} h`))} cells={inWeek} less={t("less")} more={t("more")} />
        </section>
        <section className="panel">
          <h2><Lightbulb size={16} /> {t("facts")}</h2>
          <dl className="ud-grid stats-facts">
            <Fact label={t("fTopDay")} value={topDay ? format(topDay[1]) : "—"} hint={topDay && date(topDay[0], { weekday: "short", day: "numeric", month: "short" })} />
            <Fact label={t("fTopHour")} value={topHour ? `${topHour[0]} h – ${topHour[0] + 1} h` : "—"} hint={topHour && format(topHour[1])} />
            <Fact label={t("fActiveDays")} value={`${activeDays.length} / ${length}`} hint={t("fStreak", { n: best })} />
            <Fact label={t("fPerDay")} value={per(cost, activeDays.length)} />
            <Fact label={t("fPerHour")} value={per(cost, s("work_ms") / 3_600_000)} />
            <Fact label={t("fPerTurn")} value={per(cost, s("turns"))} />
            <Fact label={t("fCache")} value={prompt ? percent(s("cache_read") / prompt) : "—"} hint={t("fSaved", { c: usd(s("saved"), lang) })} />
            <Fact label={t("fThinking")} value={s("output") ? percent(s("thinking") / s("output")) : "—"} />
            <Fact label={t("fSub")} value={cost ? percent(s("sub_cost") / cost) : "—"} hint={usd(s("sub_cost"), lang)} />
            <Fact label={t("fPrompts")} value={compact(data.events.prompts, lang)} />
            <Fact label={t("fWaits")} value={compact(data.events.waits, lang)} />
            <Fact label={t("fTurn")} value={s("turns") ? duration(s("work_ms") / s("turns")) : "—"} />
          </dl>
        </section>
      </div>

      <div className="stats-two">
        <section className="panel">
          <div className="section-head"><h2><FolderKanban size={16} /> {t("projects")}</h2><span className="muted small">{label}</span></div>
          {projects.length === 0 ? <p className="muted">{t("noData")}</p> : (
            <RankBars format={format} rows={projects.slice(0, 10).map(([id, v]) => {
              const p = projectOf(id);
              return { key: id, value: v, fill: p && projectColor(p.name, p.color), name: <>{p && <ProjectLogo name={p.name} size={22} project={p} />} {p?.name}</>, onClick: () => go({ name: "project", projectId: id }) };
            })} />
          )}
        </section>
        <section className="panel">
          <h2><Cpu size={16} /> {t("models")}</h2>
          {models.length === 0 ? <p className="muted">{t("noData")}</p> : (
            <table className="ud-models">
              <thead><tr><th>{t("udModel")}</th><th>{t("udCalls")}</th><th>Tokens</th><th>{t("fromCache")}</th><th>{t("udCostShort")}</th></tr></thead>
              <tbody>{models.map((m) => <tr key={m.id}><td>{modelName(m.id)}</td><td>{m.calls.toLocaleString(lang)}</td><td>{compact(m.tokens, lang)}</td><td>{percent(m.cached)}</td><td>{m.unpriced === m.calls ? t("udNoPrice") : usd(m.cost, lang)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="muted small">{t("callsNote")}</p>
          <h3 className="ud-h"><Layers size={14} /> {t("udTokens")}</h3>
          <StackBar label={t("udTokens")} format={(n) => compact(n, lang)} parts={[{ name: t("udInput"), value: s("input") }, { name: t("udCacheWrite"), value: s("cache_write") }, { name: t("udCacheRead"), value: s("cache_read") }, { name: t("udOutput"), value: s("output") }]} />
        </section>
      </div>

      <div className="stats-two">
        <section className="panel">
          <div className="section-head"><h2><Trophy size={16} /> {t("topSessions")}</h2><span className="muted small">{t("mCost")}</span></div>
          {data.sessions.length === 0 ? <p className="muted">{t("noData")}</p> : (
            <RankBars format={(n) => usd(n, lang)} rows={data.sessions.map((x) => ({
              key: x.id,
              value: x.cost,
              name: <><ProjectLogo name={x.project_name ?? "?"} size={22} project={{ id: x.project_id, color: x.project_color, logo_path: x.project_logo }} /> <span className="clamp1" title={x.task ?? undefined}>{x.task || x.project_name}</span> <span className="muted small">{duration(x.work_ms)}</span></>,
              onClick: () => setSession(x),
            }))} />
          )}
        </section>
        <section className="panel">
          <div className="section-head"><h2><Wrench size={16} /> {t("toolsUsed")}</h2><span className="muted small">{t("toolCalls", { n: toolTotal.toLocaleString(lang) })}</span></div>
          {data.tools.length === 0 ? <p className="muted">{t("noData")}</p> : <RankBars format={(n) => n.toLocaleString(lang)} rows={data.tools.slice(0, 10).map((x) => ({ key: x.tool, value: x.uses, name: toolName(x.tool) }))} />}
        </section>
      </div>

      <p className="muted small"><Activity size={12} /> {t("statsNote", { d: date(first, { dateStyle: "long" }) })}</p>
      {session && <SessionDetails s={session} onClose={() => setSession(null)} onOpen={() => { setSession(null); openTerminal(session, t); }} />}
    </div>
  );
}
