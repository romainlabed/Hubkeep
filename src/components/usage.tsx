import { Clock, Coins, Hash, MessagesSquare, Terminal } from "lucide-react";
import type { ReactNode } from "react";
import type { UsageRow } from "../lib/api";
import { compact, duration, usd } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { Heatmap } from "./charts";

// What the dashboard and the stats page share: local days, sums and metrics.

export const dayKey = (d: Date) => d.toLocaleDateString("sv"); // YYYY-MM-DD, local
export const toDate = (day: string) => new Date(`${day}T12:00:00`);
export const shortDay = (day: string, lang: string) => toDate(day).toLocaleDateString(lang, { day: "numeric", month: "short" });
export const addDays = (day: string, n: number) => {
  const d = toDate(day);
  d.setDate(d.getDate() + n);
  return dayKey(d);
};
export const daysBetween = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);
export const listDays = (from: string, to: string) => Array.from({ length: Math.max(0, daysBetween(from, to) + 1) }, (_, i) => addDays(from, i));
export const sum = <T,>(rows: T[], value: (r: T) => number) => rows.reduce((a, r) => a + value(r), 0);

/** Sum rows by key, biggest first. */
export function rank<T, K>(rows: T[], key: (r: T) => K, value: (r: T) => number): [K, number][] {
  const out = new Map<K, number>();
  for (const r of rows) out.set(key(r), (out.get(key(r)) ?? 0) + value(r));
  return [...out].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
}

export type Metric = "cost" | "work_ms" | "tokens" | "sessions" | "turns";

export function useMetrics(): Record<Metric, { label: string; icon: ReactNode; format: (n: number) => string; unit?: number }> {
  const t = useT();
  const lang = useLang();
  return {
    cost: { label: t("mCost"), icon: <Coins size={18} />, format: (n) => usd(n, lang) },
    work_ms: { label: t("mWork"), icon: <Clock size={18} />, format: (n) => (n ? duration(n) : "0"), unit: 60_000 },
    tokens: { label: t("mTokens"), icon: <Hash size={18} />, format: (n) => compact(n, lang), unit: 1 },
    sessions: { label: t("mSessions"), icon: <Terminal size={18} />, format: (n) => compact(n, lang), unit: 1 },
    turns: { label: t("udTurns"), icon: <MessagesSquare size={18} />, format: (n) => compact(n, lang), unit: 1 },
  };
}

/** One cell per day, one column per week, over the `days` that end on `last`. */
export function Calendar({ rows, metric, last, days, onDay }: { rows: (UsageRow & { day: string })[]; metric: Metric; last: string; days: number; onDay: (day: string) => void }) {
  const t = useT();
  const lang = useLang();
  const { format } = useMetrics()[metric];
  const date = (day: string, o: Intl.DateTimeFormatOptions) => toDate(day).toLocaleDateString(lang, o);
  const from = addDays(last, 1 - days);
  const list = listDays(addDays(from, -((toDate(from).getDay() + 6) % 7)), last);
  const perDay = new Map(rank(rows, (r) => r.day, (r) => r[metric]));
  const weeks = Array.from({ length: Math.ceil(list.length / 7) }, (_, i) => i);
  const weekdays = listDays("2024-01-01", "2024-01-07").map((d) => date(d, { weekday: "short" })); // a Monday first
  return (
    <Heatmap label={t("calendar")} rows={weekdays} less={t("less")} more={t("more")}
      columns={weeks.map((i) => (i === 0 || list[i * 7].slice(0, 7) !== list[(i - 1) * 7].slice(0, 7) ? date(list[i * 7], { month: "short" }) : ""))}
      cells={weekdays.map((_, w) => weeks.map((i) => {
        const day = list[i * 7 + w];
        if (!day) return null;
        const v = perDay.get(day) ?? 0;
        return { value: v, title: `${date(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} : ${format(v)}`, onClick: v ? () => onDay(day) : undefined };
      }))} />
  );
}
