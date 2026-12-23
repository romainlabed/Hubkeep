import { listen } from "@tauri-apps/api/event";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { duration } from "./format";
import { api, type AgentId, type AgentInfo, type Limit, type TopBar } from "./api";
import { useLang, useT, type Key, type Lang } from "./i18n";

type Meta = { name: string; install: string; login: string };

/** Colors are in styles.css (.ai-*). */
export const AGENTS: Record<AgentId, Meta> = {
  claude: { name: "Claude", install: "curl -fsSL https://claude.ai/install.sh | bash", login: "claude auth login" },
  codex: { name: "Codex", install: "npm install -g @openai/codex", login: "codex login" },
  antigravity: { name: "Antigravity", install: "curl -fsSL https://antigravity.google/cli/install.sh | bash", login: "agy" },
};
export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

/** The logo in its own colors. */
export function AgentMark({ agent, size = 18 }: { agent: AgentId; size?: number }) {
  return <img className="ai-mark" src={`/ai/${agent}-color.svg`} width={size} height={size} alt={AGENTS[agent].name} title={AGENTS[agent].name} draggable={false} />;
}
/** The logo in the color of the text around it. */
export const AgentLogo = ({ agent }: { agent: AgentId }) => <i className="ai-logo" style={{ "--logo": `url(/ai/${agent}.svg)` } as React.CSSProperties} aria-hidden />;

/** Models, limits and problems of each agent, as last seen. */
export function useAgents(): Partial<Record<AgentId, AgentInfo>> {
  const [info, setInfo] = useState<Partial<Record<AgentId, AgentInfo>>>({});
  useEffect(() => {
    const load = () => api.agentsInfo().then((l) => setInfo(Object.fromEntries(l.map((a) => [a.agent, a]))), () => {});
    load();
    const un = listen("hub://agents", load);
    return () => { un.then((f) => f()); };
  }, []);
  return info;
}

let refreshing: Promise<void> | null = null;
/** Read the agents again, all callers sharing one reading: it starts the three tools. */
export function refreshAgents(): Promise<void> {
  return (refreshing ??= api.refreshAgents().finally(() => { refreshing = null; }));
}
/** Minutes between two readings; App keeps it in step with the settings. */
export const quotaRefresh = { min: 5 };
/** The same, only when the last reading is older than that. */
export async function refreshStale(): Promise<void> {
  const l = await api.agentsInfo();
  if (AGENT_IDS.some((id) => Date.now() - new Date(l.find((a) => a.agent === id)?.checked_at ?? 0).getTime() >= Math.max(1, quotaRefresh.min) * 60_000)) await refreshAgents();
}
/** Keep the quotas up to date for as long as they are on screen. */
export function useFreshAgents() {
  useEffect(() => {
    const look = () => { if (!document.hidden) refreshStale().catch(() => {}); };
    look();
    const id = setInterval(look, 10_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", look); };
  }, []);
}

/** 300 -> "5 h", 10080 -> "7 j" */
function windowName(l: Limit, lang: Lang): string {
  if (!l.minutes) return l.name ?? "";
  return l.minutes < 1440 ? `${Math.round(l.minutes / 60)} h` : `${Math.round(l.minutes / 1440)} ${lang === "en" ? "d" : "j"}`;
}

/** The time left ("1 h 52") for a window of a few hours; else "14:00" today, "21/01" later; `full` for the tooltip. */
function resetTime(l: Limit, lang: Lang, full = false): string | null {
  if (!l.resets_at) return null;
  const d = new Date(l.resets_at * 1000);
  if (full) return d.toLocaleString(lang, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  if ((l.minutes ?? Infinity) < 1440) return duration(Math.max(60_000, d.getTime() - Date.now())).replace(/( h \d\d) min$/, "$1");
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(lang, { day: "2-digit", month: "2-digit" });
}

/** A window that started again since the last reading is empty. */
const usedNow = (l: Limit) => (l.resets_at && l.resets_at * 1000 < Date.now() ? 0 : l.used);

export function problemKind(error: string | null | undefined): "cMissing" | "cLoggedOut" | null {
  if (!error) return null;
  if (error === "agent_missing") return "cMissing";
  return error === "not_signed_in" || /\b(not logged in|not signed in|please (log|sign) ?in|run \/login|codex login|unauthori[sz]ed|authentication (required|failed|error)|invalid authentication|401)\b/i.test(error) ? "cLoggedOut" : null;
}

/** The model and effort an agent uses when none is chosen, and the efforts to choose from. `model`: the one chosen, if any. */
export function defaultsOf(info: AgentInfo | undefined, model = ""): { model?: string; effort?: string | null; efforts?: string[] | null } {
  const { models = [], defaults: d } = info ?? {};
  const base = d?.model ? models.find((m) => m.value === d.model || m.id === d.model) : models.find((m) => m.default);
  const used = model ? models.find((m) => m.value === model) : base;
  // the effort set by the user holds for every model in Codex, for theirs elsewhere
  const effort = info?.agent === "codex" || used === base ? d?.effort ?? used?.effort : null;
  return { model: base?.name ?? d?.model ?? undefined, effort, efforts: used?.efforts };
}

/** Share used, as a ring in a bubble: green, then amber, then red when little is left. */
const snap = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio;
/** Size of the bubbles of a bar. Whole pixels of the screen: with a Windows zoom, equal gaps would otherwise differ by one. */
export const bubbles = (size: number, even: boolean) => ({ style: { "--h": `${snap(size)}px`, "--gap": `${snap(5)}px` } as React.CSSProperties, "data-even": even || undefined });
/** The same for the width of one bubble, which comes from its text. */
export function useWhole() {
  const ref = useRef<HTMLSpanElement>(null);
  const fit = useCallback(() => {
    const e = ref.current;
    if (!e) return;
    e.style.width = "";
    const w = parseFloat(getComputedStyle(e).width); // not touched by the zoom of a canvas
    if (w) e.style.width = `${Math.ceil(w * devicePixelRatio - 0.05) / devicePixelRatio}px`;
  }, []);
  useLayoutEffect(fit);
  useEffect(() => { window.addEventListener("resize", fit); return () => window.removeEventListener("resize", fit); }, [fit]);
  return ref;
}

/** `color`: instead of green; orange and red stay, they are a warning. */
export function UsePill({ value, title, look = "ring", className = "", color, children }: { value: number; title?: string; look?: TopBar["quota_style"]; className?: string; color?: string; children: React.ReactNode }) {
  const n = Math.min(100, Math.max(0, Math.round(value)));
  const ref = useWhole();
  return (
    <span ref={ref} className={`use-pill look-${look} ${className} ${n >= 85 ? "bad" : n >= 60 ? "warn" : ""}`} style={{ "--v": n, ...(color && n < 60 ? { "--use": color, "--use-2": color } : {}) } as React.CSSProperties} title={title}>
      {look === "blocks" ? <i className="use-blocks" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <i key={i} className={n > i * 20 ? "on" : ""} />)}</i>
        : look !== "fill" && look !== "text" && <i className={look === "bar" ? "use-bar" : "ring"} aria-hidden />}
      <b>{n} %</b><small>{children}</small>
    </span>
  );
}

/** One limit of a plan: share used, window, and when it starts again. */
export function LimitPill({ l, look, reset: showReset = true, words = true, ...pill }: { l: Limit; look?: TopBar["quota_style"]; reset?: boolean; words?: boolean; className?: string; color?: string }) {
  const t = useT();
  const lang = useLang();
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(id); }, []); // the time left goes down
  const used = usedNow(l);
  const reset = used > 0 && resetTime(l, lang);
  return (
    <UsePill {...pill} value={used} look={look} title={[l.name, reset && t("iReset", { d: resetTime(l, lang, true)! })].filter(Boolean).join(" · ")}>
      {words && windowName(l, lang)}{showReset && reset && <span className="reset"><RotateCcw size={12} aria-label={t("iReset", { d: "" })} />{reset}</span>}
    </UsePill>
  );
}

/** Why a run of the assistant failed, in words when it is a known reason. */
const ERRORS: Record<string, Key> = { interrupted: "runInterrupted", item_changed: "runChanged", no_project: "runNoProject" };
export function runError(error: string | null, t: ReturnType<typeof useT>) {
  const key = ERRORS[error ?? ""] ?? problemKind(error);
  return key ? t(key) : error;
}
