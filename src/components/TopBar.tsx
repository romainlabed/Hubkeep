import { Bot } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { AgentColors, AgentId, AgentInfo, Session, TopBar } from "../lib/api";
import { AGENT_IDS, AgentLogo, AgentMark, AGENTS, bubbles, LimitPill, useAgents, useFreshAgents } from "../lib/agents";
import { useT, type Key } from "../lib/i18n";
import type { Page } from "./Shell";

/** What the title bar can show of the running agents, the most urgent first. */
export const BAR_STATES: [keyof AgentColors, Key][] = [["waiting", "waitingForYou"], ["working", "gWorking"], ["background", "gBackground"], ["idle", "gIdle"]];
const MANY = 8; // from here on, a number reads better than a row of dots

/** The running agents as colored shapes, grouped by state. */
export function AgentDots({ sessions, bar }: { sessions: Pick<Session, "state" | "agent">[]; bar: TopBar }) {
  const t = useT();
  const groups = BAR_STATES.filter(([s]) => bar.states.includes(s)).map(([state, label]) => ({ state, label, list: sessions.filter((x) => x.state === state) })).filter((g) => g.list.length > 0);
  if (!groups.length) return <><Bot size={14} /> {t("agents")}</>;
  const all = groups.map((g) => `${t(g.label)} : ${g.list.length}`);
  const color = (state: typeof groups[number]["state"], n = 1) => ({ "--dot": `var(--st-${state})`, "--n": n }) as CSSProperties;
  if (bar.display === "meter") return (
    <span className={`agent-dots motion-${bar.motion}`} role="img" aria-label={all.join(", ")} title={all.join("\n")}>
      <span className="dots-meter">{groups.map(({ state, list }) => <i key={state} className={state} style={color(state, list.length)}>{list.length}</i>)}</span>
    </span>
  );
  return (
    <span className={`agent-dots motion-${bar.motion} ${bar.overlap ? "overlap" : ""}`} role="img" aria-label={all.join(", ")} title={all.join("\n")}>
      {groups.map(({ state, list }) => {
        const each = bar.display !== "count" && list.length < MANY;
        return (
          <span key={state} className={`dots-group ${state}`} style={color(state)}>
            {(each ? list : list.slice(0, 1)).map((s, i) => {
              const logo = (bar.shape === "logo" || bar.shape === "color") && each;
              return <i key={i} className={`shape shape-${logo || bar.shape !== "logo" && bar.shape !== "color" ? bar.shape : "dot"}`} style={{ "--i": i } as CSSProperties}>{logo && (bar.shape === "logo" ? <AgentLogo agent={s.agent} /> : <AgentMark agent={s.agent} size={13} />)}</i>;
            })}
            {(!each || bar.display === "both") && <b>{list.length}</b>}
          </span>
        );
      })}
    </span>
  );
}

/** The limits of a plan that the settings ask for. */
export const shownLimits = (bar: TopBar, info?: AgentInfo) => (info?.limits ?? []).filter((l) => ((l.minutes ?? Infinity) < 1440 ? bar.quota_short : bar.quota_long));

/** One AI and its quotas, in small for the title bar or as a card for the dashboard. `children`: what to say when it has none. */
export function QuotaItem({ id, info, bar, card, title, go, children }: { id: AgentId; info?: AgentInfo; bar: TopBar; card?: boolean; title?: string; go?: (p: Page) => void; children?: ReactNode }) {
  const limits = shownLimits(bar, info);
  return (
    <button className={`${card ? "quota" : "tb-text tb-quota"} ai-${id}`} {...(card ? {} : bubbles(bar.quota_size, bar.quota_even))} title={title ?? AGENTS[id].name} aria-label={AGENTS[id].name} onClick={() => go?.({ name: "chat", agent: id })}>
      {bar.quota_logo && <AgentMark agent={id} size={card ? 26 : 18} />}
      {bar.quota_name && (card ? <b>{AGENTS[id].name}</b> : <span>{AGENTS[id].name}</span>)}
      {limits.length ? limits.map((l, i) => <LimitPill key={i} l={l} look={bar.quota_style} reset={bar.quota_reset} />) : children}
    </button>
  );
}

/** The plans' quotas in small: all of them, or one AI at a time. */
export function QuotaTicker({ bar, go }: { bar: TopBar; go?: (p: Page) => void }) {
  const info = useAgents();
  const [turn, setTurn] = useState(0);
  const [paused, setPaused] = useState(false);
  useFreshAgents();
  const list = AGENT_IDS.filter((id) => bar.quota_agents.includes(id)).filter((id) => shownLimits(bar, info[id]).length > 0);
  const rotates = bar.quota_rotate && list.length > 1;
  useEffect(() => {
    if (!rotates || paused) return;
    const id = setInterval(() => setTurn((n) => n + 1), Math.max(2, bar.quota_seconds) * 1000);
    return () => clearInterval(id);
  }, [rotates, paused, bar.quota_seconds]);
  const shown = rotates ? [list[turn % list.length]] : list;
  return (
    <span className="tb-quotas" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      {shown.map((id) => <QuotaItem key={id} id={id} info={info[id]} bar={bar} go={go} />)}
    </span>
  );
}
