import { ArrowDownWideNarrow, ArrowUpNarrowWide, Braces, Download, FileSpreadsheet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type HubEvent } from "../lib/api";
import { eventMeta } from "../lib/events";
import { useLang, useT } from "../lib/i18n";
import { ErrorLine, Spinner } from "./ui";

const PERIODS = [["1", "24h"], ["7", "7j"], ["30", "30j"], ["", "∞"]] as const;

function download(name: string, mime: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Event log as a colored timeline: filter by kind, period and text, sort, export CSV/JSON. Same data as the MCP tool list_events. */
export function EventsView({ projectId }: { projectId: number | null }) {
  const t = useT();
  const lang = useLang();
  const [events, setEvents] = useState<HubEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<string>("7");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);
  const [asc, setAsc] = useState(false);

  useEffect(() => {
    const since = from ? new Date(from + "T00:00:00").toISOString() : (days ? new Date(Date.now() - Number(days) * 86_400_000).toISOString() : undefined);
    // `to` is a day: keep events of that whole day
    const until = to ? new Date(new Date(to + "T00:00:00").getTime() + 86_400_000).toISOString() : undefined;
    setEvents(null);
    api.tool("list_events", { project: projectId, since, until, limit: 2000 })
      .then((out) => { setEvents(JSON.parse(out)); setError(null); }, (e) => setError(String(e)));
  }, [projectId, days, from, to]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of events ?? []) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [events]);

  const shown = (events ?? [])
    .filter((e) => (!kinds.length || kinds.includes(e.kind)) && (`${e.detail ?? ""} ${e.project_name ?? ""}`).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (asc ? a.id - b.id : b.id - a.id));

  // group by local day for the timeline headers
  const groups: [string, HubEvent[]][] = [];
  for (const e of shown) {
    const day = new Date(e.at).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    if (groups.at(-1)?.[0] !== day) groups.push([day, []]);
    groups.at(-1)![1].push(e);
  }

  const label = (kind: string) => eventMeta(kind).label[lang === "en" ? 0 : 1];
  const stamp = new Date().toISOString().slice(0, 10);
  const exportCsv = () => download(`hubkeep-events-${stamp}.csv`, "text/csv;charset=utf-8",
    "﻿" + ["at,kind,project,session,detail", ...shown.map((e) => [e.at, e.kind, e.project_name, e.session_id, e.detail].map(csvCell).join(","))].join("\r\n"));
  const exportJson = () => download(`hubkeep-events-${stamp}.json`, "application/json", JSON.stringify(shown, null, 2));

  return (
    <div className="events-view">
      <div className="toolbar">
        <input className="search" placeholder={t("searchEvents")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segmented">
          {PERIODS.map(([v, l]) => (
            <button key={v} className={days === v && !from ? "on" : ""} onClick={() => { setDays(v); setFrom(""); }}>{v === "" ? t("all") : l}</button>
          ))}
        </div>
        <label className="date-range">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t("from")} />
          <span>→</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={t("to")} />
        </label>
        <button className="btn ghost" onClick={() => setAsc(!asc)}>{asc ? <ArrowUpNarrowWide size={15} /> : <ArrowDownWideNarrow size={15} />} {asc ? t("oldest") : t("newest")}</button>
        <span className="grow" />
        <div className="row gap">
          <button className="btn" disabled={!shown.length} onClick={exportCsv}><FileSpreadsheet size={15} /> CSV</button>
          <button className="btn" disabled={!shown.length} onClick={exportJson}><Braces size={15} /> JSON</button>
        </div>
      </div>

      {counts.length > 0 && (
        <div className="kind-filters">
          {counts.map(([k, n]) => {
            const m = eventMeta(k);
            const on = kinds.includes(k);
            return (
              <button key={k} className={`kind-filter tone-${m.tone} ${on ? "on" : ""}`} aria-pressed={on} onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])}>
                {m.icon} {label(k)} <b>{n}</b>
              </button>
            );
          })}
          {kinds.length > 0 && <button className="btn small ghost" onClick={() => setKinds([])}>{t("clear")}</button>}
        </div>
      )}

      <ErrorLine error={error} />
      {events === null && !error ? <Spinner /> : shown.length === 0 ? <p className="muted">{t("noEvents")}</p> : (
        <div className="timeline">
          {groups.map(([day, list]) => (
            <section key={day} className="tl-day">
              <h3>{day} <span className="muted">{list.length}</span></h3>
              <ol>
                {list.map((e) => {
                  const m = eventMeta(e.kind);
                  return (
                    <li key={e.id} className={`tl-item tone-${m.tone}`}>
                      <span className="tl-dot">{m.icon}</span>
                      <div className="tl-card">
                        <div className="tl-top">
                          <strong>{label(e.kind)}</strong>
                          {projectId === null && e.project_name && <span className="chip">{e.project_name}</span>}
                          {e.session_id && <span className="mono muted small" title={e.session_id}>{e.session_id.slice(0, 8)}</span>}
                          <span className="grow" />
                          <time className="muted small">{new Date(e.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })}</time>
                        </div>
                        {e.detail && <p className="tl-detail">{e.detail}</p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
      {events && events.length >= 2000 && <p className="muted small"><Download size={12} /> {t("eventsCapped")}</p>}
    </div>
  );
}
