import type { ReactNode } from "react";

/** Vertical bars, one series, hover tooltip per bar; x labels on first, middle and last bars. */
export function BarChart({ data, height = 150, label }: { data: { x: string; value: number; tip: ReactNode }[]; height?: number; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const mid = Math.floor(data.length / 2);
  return (
    <div className="bar-chart" role="img" aria-label={label}>
      <div className="bc-plot" style={{ height }}>
        <span className="bc-max">{max}</span>
        {data.map((d) => (
          <div key={d.x} className="bc-col">
            <div className="bc-bar" style={{ height: `${(d.value / max) * 100}%` }} />
            <div className="bc-tip">{d.tip}</div>
          </div>
        ))}
      </div>
      <div className="bc-axis">
        {data.map((d, i) => <span key={d.x}>{i === 0 || i === mid || i === data.length - 1 ? d.x : ""}</span>)}
      </div>
    </div>
  );
}

/** One horizontal stacked bar (categorical slots --s1..) with a legend that carries the numbers. */
export function StackBar({ parts, label }: { parts: { name: string; value: number }[]; label: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className="stack-chart">
      <div className="sc-bar" role="img" aria-label={label}>
        {total === 0 ? <div className="sc-empty" /> : parts.map((p, i) => p.value > 0 && (
          <div key={p.name} className="sc-seg" style={{ flexGrow: p.value, background: `var(--s${i + 1})` }} title={`${p.name} : ${p.value}`} />
        ))}
      </div>
      <ul className="sc-legend">
        {parts.map((p, i) => (
          <li key={p.name}><i style={{ background: `var(--s${i + 1})` }} />{p.name}<b>{p.value}</b></li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked list with a bar per row, one series. */
export function RankBars({ rows }: { rows: { key: number; name: ReactNode; value: number; onClick?: () => void }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="rank-bars">
      {rows.map((r) => (
        <li key={r.key}>
          <button className="rb-row" onClick={r.onClick} disabled={!r.onClick}>
            <span className="rb-name">{r.name}</span>
            <b>{r.value}</b>
            <span className="rb-track"><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}
