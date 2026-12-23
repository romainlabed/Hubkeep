import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Block, type Query, type Row } from "../lib/api";
import { compact, duration, usd } from "../lib/format";
import { useLive, useTheme } from "../lib/hooks";
import { useLang, useT, type Key, type Lang } from "../lib/i18n";
import { Donut, RankBars, StackBar, TimeChart } from "./charts";
import { RichMarkdown } from "./Readme";
import { ErrorLine } from "./ui";
import { shortDay } from "./usage";

// Modules made by the orchestrator: ready-made blocks bound to live data, or a page of its own in an isolated frame.

type Rows = Record<string, Row[]>;
/** Live rows of several queries, by name. */
function useQueries(project: number, queries: Record<string, Query>) {
  const key = JSON.stringify(queries);
  return useLive(async (): Promise<Rows> => {
    const all = await Promise.all(Object.entries(queries).map(async ([name, q]) => [name, await api.queryData(project, q)] as const));
    return Object.fromEntries(all);
  }, [project, key]);
}

const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);
const str = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
function format(q: Query | undefined, unit: string | undefined, lang: Lang) {
  const u = unit ?? (q?.source === "usage" ? { work_ms: "ms", cost: "$", undefined: "$" }[String(q.metric)] : undefined);
  return (n: number) => (u === "$" ? usd(n, lang) : u === "ms" ? (n ? duration(n) : "0") : `${Math.abs(n) >= 10_000 ? compact(n, lang) : new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(n)}${u ? ` ${u}` : ""}`);
}

export function BlocksModule({ project, blocks, height }: { project: number; blocks: Block[]; height: number }) {
  const queries = Object.fromEntries(blocks.flatMap((b, i) => (b.query ? [[String(i), b.query]] : [])));
  const { data, error } = useQueries(project, queries);
  return (
    <div className="blocks">
      <ErrorLine error={error} />
      {blocks.map((b, i) => (
        <section key={i} className={`block-${b.type}`}>
          {b.title && <h3>{b.title}</h3>}
          <BlockView b={b} rows={b.query ? data?.[i] ?? null : b.rows ?? []} project={project} height={Math.max(130, Math.min(300, height - 130))} />
        </section>
      ))}
    </div>
  );
}

function BlockView({ b, rows, project, height }: { b: Block; rows: Row[] | null; project: number; height: number }) {
  const t = useT();
  const lang = useLang();
  if (!rows) return null; // loading
  const f = format(b.query, b.unit, lang);
  const label = b.title ?? b.type;
  // a ticket's status, kind and priority read as they do in the backlog
  const named = b.query?.source === "items" && ["status", "kind", "priority"].includes(b.query.group_by ?? "");
  const parts = rows.map((r) => ({ name: named ? t(r.label as Key) : str(r.label), value: Math.max(0, num(r.value)) }));
  const total = parts.reduce((a, p) => a + p.value, 0);
  const chart = ["time", "rank", "donut", "stack"].includes(b.type);
  if (chart && !total) return <p className="muted small">{t("wNoData")}</p>;
  switch (b.type) {
    case "stat": {
      // of a query: the sum of its groups, or how many rows it has
      const v = b.query ? (b.query.group_by ? total : rows.length) : b.value;
      return <div className="stat"><strong>{typeof v === "number" ? f(v) : str(v)}</strong>{b.hint && <span className="muted small">{b.hint}</span>}</div>;
    }
    case "time":
      return <TimeChart label={label} height={height} format={f} series={[{ id: "v", name: label, color: "var(--accent)" }]}
        points={parts.map((p, i) => ({ key: `${i}`, x: /^\d{4}-\d\d-\d\d$/.test(p.name) ? shortDay(p.name, lang) : p.name, title: p.name, values: [p.value] }))} />;
    case "rank":
      return <RankBars format={f} rows={parts.map((p, i) => ({ key: i, name: p.name, value: p.value }))} />;
    case "donut":
    case "stack": {
      // five colors: the rest is one part
      const shown = parts.length > 5 ? [...parts.slice(0, 4), { name: t("wOthers"), value: parts.slice(4).reduce((a, p) => a + p.value, 0) }] : parts;
      return b.type === "stack" ? <StackBar label={label} format={f} parts={shown} />
        : <Donut label={label} format={f} parts={shown.map((p, i) => ({ key: `${i}`, name: p.name, value: p.value, color: `var(--s${i + 1})` }))} />;
    }
    case "table": {
      const columns = b.columns?.length ? b.columns : [...new Set(rows.flatMap((r) => Object.keys(r)))];
      return (
        <div className="block-scroll"><table>
          <thead><tr>{columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((c) => <td key={c}>{str(r[c])}</td>)}</tr>)}</tbody>
        </table></div>
      );
    }
    case "list": {
      const items = b.query ? rows.map((r) => str(r.title ?? r.task ?? r.detail ?? r.label)) : (b.items ?? []).map(str);
      return items.length ? <ul className="block-items">{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="muted small">{t("wNoData")}</p>;
    }
    case "markdown":
      return <RichMarkdown text={str(b.text ?? "")} projectId={project} />;
    case "progress": {
      const max = num(b.max) || 100, v = num(b.query ? total : b.value);
      return (
        <div className="progress">
          <div className="row between small"><b>{Math.round((v / max) * 100)} %</b><span className="muted">{f(v)} / {f(max)}</span></div>
          <div className="progress-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={v}><i style={{ width: `${Math.min(100, Math.max(0, (v / max) * 100))}%` }} /></div>
        </div>
      );
    }
    default:
      return <p className="muted small">{b.type} ?</p>;
  }
}

const TOKENS = ["--text", "--text-2", "--text-3", "--surface", "--surface-2", "--surface-3", "--border", "--border-strong", "--accent", "--accent-text", "--good", "--warn", "--bad", "--s1", "--s2", "--s3", "--s4", "--s5", "--font", "--mono"];
// nothing from the network, nothing to it; what the page may show is what Hubkeep hands it
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'";
// Tauri puts its own bridge in every frame; calls from this one are refused, but it has no use for it either
const BRIDGE = `for(const [o,k] of [[window,"__TAURI_INTERNALS__"],[window,"ipc"],[window.chrome||{},"webview"]])try{delete o[k]}catch{}
const hub=(()=>{let fn,data;addEventListener("message",e=>{if(e.source!==parent)return;data=e.data;fn&&fn(data)});return{onData(f){fn=f;if(data)f(data)}}})();`;

/** A page written by the orchestrator. The frame has no origin of its own: it reaches neither the app, nor its files, nor the network. */
export function HtmlModule({ project, title, html, queries }: { project: number; title: string; html: string; queries: Record<string, Query> }) {
  const theme = useTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const { data, error } = useQueries(project, queries);
  const [loaded, setLoaded] = useState(0);
  const page = useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const vars = TOKENS.map((v) => `${v}:${css.getPropertyValue(v)}`).join(";");
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>:root{color-scheme:${theme};${vars}}*{box-sizing:border-box}body{margin:0;padding:12px;font:14px/1.45 var(--font);color:var(--text);background:var(--surface)}</style><script>${BRIDGE}</script></head><body>${html}</body></html>`;
  }, [html, theme]);
  useEffect(() => {
    if (loaded && data) frame.current?.contentWindow?.postMessage(data, "*");
  }, [data, loaded]);
  return (
    <>
      <ErrorLine error={error} />
      <iframe ref={frame} className="module-frame" title={title} sandbox="allow-scripts" srcDoc={page} onLoad={() => setLoaded((n) => n + 1)} />
    </>
  );
}
