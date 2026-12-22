import { useState, type ReactNode } from "react";

/** Bottom to top (or toward `to`), one continuous gradient through the color of each part, placed by its share. Between two colors it
 *  leans on the accent: opposite ones (blue, orange) would meet in gray. Parts under 2 % are left to the tooltip. */
export function blend(parts: { color: string; value: number }[], to: "top" | "right" = "top"): string {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const used = parts.filter((p) => p.value > total * 0.02);
  if (used.length === 1) return `linear-gradient(to ${to} in oklab, ${used[0].color}, color-mix(in oklab, ${used[0].color} 62%, white))`;
  let start = 0;
  const stops = used.flatMap((p, i) => {
    const share = (p.value / total) * 100;
    const at = i === 0 ? 0 : i === used.length - 1 ? 100 : start + share / 2;
    const between = i ? [`color-mix(in oklab, color-mix(in oklab, ${used[i - 1].color}, ${p.color}), var(--accent) 45%) ${start}%`] : [];
    start += share;
    return [...between, `${p.color} ${at}%`];
  });
  return `linear-gradient(to ${to} in oklab, ${stops.join(", ")})`;
}

/** Shares of a whole as a ring, the total in its middle; the legend carries names and numbers. */
export function Donut({ parts, label, format }: { parts: { key: string; name: ReactNode; value: number; color: string; onClick?: () => void }[]; label: string; format: (n: number) => string }) {
  const [on, setOn] = useState<string | null>(null);
  const total = parts.reduce((a, p) => a + p.value, 0);
  const gap = parts.length > 1 ? 1.2 : 0;
  let start = 0;
  return (
    <div className="donut">
      <div className="donut-ring" role="img" aria-label={label}>
        <svg viewBox="0 0 120 120" aria-hidden>
          <circle className="donut-track" cx="60" cy="60" r="48" pathLength="100" />
          {parts.map((p) => {
            const share = (p.value / total) * 100;
            const from = start;
            start += share;
            return <circle key={p.key} className={on && on !== p.key ? "off" : ""} cx="60" cy="60" r="48" pathLength="100" stroke={p.color} strokeDasharray={`${Math.max(0.4, share - gap)} 100`} strokeDashoffset={-from}
              onMouseEnter={() => setOn(p.key)} onMouseLeave={() => setOn(null)} />;
          })}
        </svg>
        <strong>{format(parts.find((p) => p.key === on)?.value ?? total)}</strong>
      </div>
      <ul>
        {parts.map((p) => (
          <li key={p.key} onMouseEnter={() => setOn(p.key)} onMouseLeave={() => setOn(null)}>
            <button onClick={p.onClick} disabled={!p.onClick}><i style={{ background: p.color }} /><span className="donut-name">{p.name}</span><b>{format(p.value)}</b></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One horizontal stacked bar (categorical slots --s1..) with a legend that carries the numbers. */
export function StackBar({ parts, label, format = String }: { parts: { name: string; value: number }[]; label: string; format?: (n: number) => string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className="stack-chart">
      <div className="sc-bar" role="img" aria-label={label}>
        {total === 0 ? <div className="sc-empty" /> : parts.map((p, i) => p.value > 0 && (
          <div key={p.name} className="sc-seg" style={{ flexGrow: p.value, background: `var(--s${i + 1})` }} title={`${p.name} : ${format(p.value)}`} />
        ))}
      </div>
      <ul className="sc-legend">
        {parts.map((p, i) => (
          <li key={p.name}><i style={{ background: `var(--s${i + 1})` }} />{p.name}<b>{format(p.value)}</b></li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked list with a bar per row, one series. `big`: thick bars that fill the height. */
export function RankBars({ rows, format = String, big }: { big?: boolean; rows: { key: string | number; name: ReactNode; value: number; note?: string; fill?: string; onClick?: () => void }[]; format?: (n: number) => string }) {
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  return (
    <ul className={`rank-bars ${big ? "big" : ""}`}>
      {rows.map((r) => (
        <li key={r.key}>
          <button className="rb-row" onClick={r.onClick} disabled={!r.onClick}>
            <span className="rb-name">{r.name}</span>
            <b>{r.note && <small>{r.note}</small>}{format(r.value)}</b>
            <span className="rb-track"><span style={{ width: `${(r.value / max) * 100}%`, background: r.fill }} /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export type Series = { id: string; name: string; color: string };

/** About four round steps up to `max`, in multiples of `unit` (minutes for a duration) and never a fraction of it. */
function ticks(max: number, unit?: number): number[] {
  const u = unit ?? 1;
  const rough = max / u / 4;
  const p = 10 ** Math.floor(Math.log10(rough));
  // hours and minutes do not count in tens
  const nice = u === 60_000 ? [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200, 14400] : [1, 2, 2.5, 5, 10].map((k) => k * p);
  let step = nice.find((s) => s >= rough) ?? Math.ceil(rough);
  if (unit) step = Math.max(1, Math.ceil(step));
  return Array.from({ length: Math.ceil(max / u / step - 1e-9) + 1 }, (_, i) => i * step * u);
}

/** One bar per step of time, in a gradient of its series' colors, or running totals (`curve`). Hover for the total and its split by series, drag to zoom on a range (`onZoom`). */
export function TimeChart({ label, points, series, format, unit, average, curve, onZoom, height = 280 }: {
  label: string;
  points: { key: string; x: string; title: string; values: number[]; dim?: boolean }[]; // dim: shown for comparison
  series: Series[];
  format: (n: number) => string;
  unit?: number;
  average?: { name: string; value: number };
  curve?: { now: number[]; past?: number[]; nowName: string; pastName: string };
  onZoom?: (from: number, to: number) => void;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const n = points.length;
  const totals = points.map((p) => p.values.reduce((a, v) => a + v, 0));
  const scale = ticks(Math.max(...(curve ? [...curve.now, ...(curve.past ?? [])] : totals)) || 1, unit);
  const top = scale[scale.length - 1];
  const every = Math.ceil(n / 10);
  const line = (values: number[]) => values.map((v, i) => `${i ? "L" : "M"}${((i + 0.5) / n) * 100},${100 - (v / top) * 100}`).join("");
  const at = hover !== null && hover < n ? hover : null;
  const indexAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const picked = drag !== null && at !== null ? [Math.min(drag, at), Math.max(drag, at)] : null;
  const center = at === null ? 0 : ((at + 0.5) / n) * 100;

  return (
    <div className="time-chart" role="img" aria-label={label}>
      <div className="tc-y" style={{ height }}>{scale.map((v) => <span key={v} style={{ bottom: `${(v / top) * 100}%` }}>{format(v).replace(/[.,]00(?!\d)/, "")}</span>)}</div>
      <div className={`tc-plot ${onZoom ? "zoomable" : ""}`} style={{ height }}
        onPointerDown={(e) => { if (onZoom && e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setDrag(indexAt(e)); } }}
        onPointerMove={(e) => setHover(indexAt(e))}
        onPointerUp={(e) => { if (drag !== null) { const i = indexAt(e); setDrag(null); setHover(null); onZoom?.(Math.min(drag, i), Math.max(drag, i)); } }}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => setHover(null)}>
        {scale.map((v) => <hr key={v} style={{ bottom: `${(v / top) * 100}%` }} />)}
        {picked && <div className="tc-pick" style={{ left: `${(picked[0] / n) * 100}%`, width: `${((picked[1] - picked[0] + 1) / n) * 100}%` }} />}
        {curve ? (
          <>
            {at !== null && <span className="tc-cross" style={{ left: `${center}%` }} />}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              <path className="tc-area" d={`${line(curve.now)}L${((n - 0.5) / n) * 100},100L${50 / n},100Z`} />
              {curve.past && <path className="tc-line past" d={line(curve.past)} />}
              <path className="tc-line" d={line(curve.now)} />
            </svg>
            {at !== null && <span className="tc-dot" style={{ left: `${center}%`, bottom: `${(curve.now[at] / top) * 100}%` }} />}
          </>
        ) : (
          <div className="tc-cols" style={{ gap: n > 120 ? 0 : n > 40 ? 2 : 6 }}>
            {points.map((p, i) => (
              <div key={p.key} className={`tc-col ${i === at ? "on" : ""} ${p.dim ? "dim" : ""}`}>
                <div className={totals[i] ? "tc-bar" : "tc-none"} style={totals[i] ? { height: `${(totals[i] / top) * 100}%`, background: blend(series.map((s, j) => ({ color: s.color, value: p.values[j] }))) } : undefined} />
              </div>
            ))}
          </div>
        )}
        {average && average.value > 0 && <div className="tc-average" style={{ bottom: `${(average.value / top) * 100}%` }}><span>{average.name} {format(average.value)}</span></div>}
        {at !== null && (
          <div className="tc-tip" style={center < 50 ? { left: `calc(${center}% + 18px)` } : { right: `calc(${100 - center}% + 18px)` }}>
            <span>{points[at].title}</span>
            <strong>{format(curve ? curve.now[at] : totals[at])}</strong>
            {curve ? (
              <>
                <span className="tip-row"><span><i style={{ background: "var(--accent)" }} />{curve.nowName}</span> <b>{format(curve.now[at])}</b></span>
                {curve.past && <span className="tip-row"><span><i style={{ background: "var(--text-3)" }} />{curve.pastName}</span> <b>{format(curve.past[at])}</b></span>}
              </>
            ) : (
              <>
                {[...series.keys()].filter((j) => points[at].values[j] > 0).map((j) => <span key={series[j].id} className="tip-row"><span><i style={{ background: series[j].color }} />{series[j].name}</span> <b>{format(points[at].values[j])}</b></span>)}
              </>
            )}
          </div>
        )}
      </div>
      <div className="tc-x">{points.map((p, i) => i % every === 0 && <span key={p.key} style={{ left: `${((i + 0.5) / n) * 100}%` }}>{p.x}</span>)}</div>
    </div>
  );
}

/** Grid of cells, darker = more; null leaves a hole. */
export function Heatmap({ label, rows, columns, cells, less, more }: { label: string; rows: string[]; columns: string[]; cells: ({ value: number; title: string; onClick?: () => void } | null)[][]; less: string; more: string }) {
  // levels by rank, not by value: one huge day would make all the others look the same
  const values = cells.flat().flatMap((c) => (c && c.value > 0 ? [c.value] : [])).sort((a, b) => a - b);
  const level = (v: number) => (v > 0 ? 1 + Math.min(3, Math.floor((values.indexOf(v) / values.length) * 4)) : 0);
  return (
    <div className="heat">
      <div className="heat-grid" role="group" aria-label={label} style={{ gridTemplateColumns: `auto repeat(${columns.length}, minmax(0, 1fr))` }}>
        <span />
        {columns.map((c, i) => <span key={i} className="heat-col">{c}</span>)}
        {rows.map((r, y) => [
          <span key={r} className="heat-row">{r}</span>,
          ...cells[y].map((c, x) => !c ? <span key={x} /> : c.onClick
            ? <button key={x} className={`heat-cell l${level(c.value)}`} title={c.title} aria-label={c.title} onClick={c.onClick} />
            : <span key={x} className={`heat-cell l${level(c.value)}`} title={c.title} />),
        ])}
      </div>
      <div className="heat-legend muted small">{less} {[0, 1, 2, 3, 4].map((l) => <i key={l} className={`heat-cell l${l}`} />)} {more}</div>
    </div>
  );
}
