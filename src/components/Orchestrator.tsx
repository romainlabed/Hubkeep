import { ChevronDown, ChevronUp, Plus, ScrollText, Sparkles, Square } from "lucide-react";
import { useState } from "react";
import { AGENT_IDS, AgentMark, AGENTS } from "../lib/agents";
import { api, type AgentId, type AgentInfo } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";
import { Choices, Composer, ConversationView } from "../pages/Chat";
import { Select, toast } from "./controls";
import type { Page } from "./Shell";

const KEY = "hubkeep.orchestrator"; // agent and model chosen last time
type Choice = { agent: AgentId; model: string; effort: string };

/** The bar at the bottom of a workspace: talk to the AI that builds it and runs its agents. */
export function Orchestrator({ project, agents, go }: { project: number; agents: Partial<Record<AgentId, AgentInfo>>; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const { data, reload } = useLive(() => api.orchestrator(project), [project]);
  const [open, setOpen] = useState(false);
  const [journal, setJournal] = useState(false);
  const [fresh, setFresh] = useState(false); // the next message starts a new conversation
  const [choice, setChoice] = useState<Choice>(() => ({ agent: "claude", model: "", effort: "", ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }));
  const [state, setState] = useState("idle");
  const stop = useAction();
  if (!data) return null;
  const id = fresh ? null : data.conversation_id;
  const busy = !!id && (state === "working" || state === "waiting");
  const pick = (p: Partial<Choice>) => {
    const next = { ...choice, ...p };
    setChoice(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };
  const stopAll = () => stop.run(async () => { await api.stopOrchestrator(project); toast(t("oStopped")); });

  return (
    <div className={`orchestrator ${open ? "open" : ""}`}>
      <header>
        <button className="orch-title" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Sparkles size={15} /> <b>{t("orchestrator")}</b>
          {busy && <small className={`chat-state ${state}`}>{t(state === "waiting" ? "waiting" : "working")}</small>}
          {data.working > 0 && <small className="muted">{t("oAgents", { n: data.working })}</small>}
          {!open && !busy && data.log[0] && <small className="muted clamp">{data.log[0].detail}</small>}
        </button>
        {(busy || data.working > 0) && <button className="btn small danger" disabled={stop.busy} onClick={stopAll}><Square size={11} fill="currentColor" /> {t("oStopAll")}</button>}
        {open && <button className={`icon-btn ${journal ? "on" : ""}`} aria-pressed={journal} onClick={() => setJournal(!journal)} title={t("oJournal")} aria-label={t("oJournal")}><ScrollText size={15} /></button>}
        {open && id && <button className="icon-btn" disabled={busy} onClick={() => { setFresh(true); setJournal(false); }} title={t("cNew")} aria-label={t("cNew")}><Plus size={16} /></button>}
        <button className="icon-btn" onClick={() => setOpen(!open)} title={t(open ? "oFold" : "oUnfold")} aria-label={t(open ? "oFold" : "oUnfold")}>{open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}</button>
      </header>
      {open && journal && (
        <ul className="orch-log">
          {data.log.map((l) => <li key={l.id}><span>{l.detail}</span><time className="muted small">{timeAgo(l.at, lang)}</time></li>)}
          {!data.log.length && <li className="muted">{t("oNoJournal")}</li>}
        </ul>
      )}
      {/* stays there when folded, for its state */}
      {id && <div className="orch-talk" hidden={!open || journal}><ConversationView key={id} id={id} embedded agents={agents} go={go} onInfo={(i) => setState(i.state)} onReset={() => setFresh(true)} /></div>}
      {(!open || !id) && !journal && (
        <Composer key={id ?? "new"} quiet draftKey={`orch:${project}`} agent={choice.agent} busy={busy} onStop={() => id && api.interruptConversation(id)} placeholder={t("oPlaceholder")}
          onSend={async (text, files) => {
            if (id) await api.sendMessage(id, text, files);
            else {
              await api.startOrchestrator({ project, ...choice, text, files });
              reload();
              setFresh(false);
            }
            setOpen(true);
          }}>
          {!id && (
            <>
              <Select<AgentId> className="bare" label={t("cAgent")} value={choice.agent} onChange={(agent) => pick({ agent, model: "", effort: "" })}
                options={AGENT_IDS.map((a) => ({ value: a, label: <span className="row gap"><AgentMark agent={a} size={15} /> {AGENTS[a].name}</span> }))} />
              <Choices agent={choice.agent} info={agents[choice.agent]} value={{ model: choice.model, effort: choice.effort }} onChange={({ model, effort }) => pick({ ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) })} />
            </>
          )}
        </Composer>
      )}
    </div>
  );
}
