import { ChevronDown, ChevronUp, Plus, ScrollText, Sparkles, Square } from "lucide-react";
import { useRef, useState } from "react";
import { AGENT_IDS, AgentMark, AGENTS } from "../lib/agents";
import { api, HUB_SERVER, type AgentId, type AgentInfo } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT } from "../lib/i18n";
import { Choices, Composer, ConversationView, slashOf, useCommands } from "../pages/Chat";
import { Select, toast } from "./controls";
import { McpPicker, type McpChoice } from "./Servers";
import type { Page } from "./Shell";
import { useSlashTools } from "./slashTools";

const KEY = "hubkeep.orchestrator"; // agent and model chosen last time
type Choice = { agent: AgentId; model: string; effort: string };
const SIZE_KEY = "hubkeep.orchestratorSize"; // as the user sized it once unfolded
type Size = { w?: number; h?: number };
// each handle, and what a move of the pointer adds to the width and to the height: centred, so a side counts twice
const HANDLES = [["left", -2, 0], ["right", 2, 0], ["top", 0, -1], ["tl", -2, -1], ["tr", 2, -1]] as const;
const STEP = 40; // pixels for one arrow key

/** The bar at the bottom of a workspace: talk to the AI that builds it and runs its agents. */
export function Orchestrator({ project, path, agents, go }: { project: number; path: string | null; agents: Partial<Record<AgentId, AgentInfo>>; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const { data, reload } = useLive(() => api.orchestrator(project), [project]);
  const [open, setOpen] = useState(false);
  const [journal, setJournal] = useState(false);
  const [fresh, setFresh] = useState(false); // the next message starts a new conversation
  const [choice, setChoice] = useState<Choice>(() => ({ agent: "claude", model: "", effort: "", ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }));
  const [state, setState] = useState("idle");
  const stop = useAction();
  const [mcp, setMcp] = useState<McpChoice>({});
  const [size, setSize] = useState<Size>(() => JSON.parse(localStorage.getItem(SIZE_KEY) ?? "{}"));
  const box = useRef<HTMLDivElement>(null);
  const { tools, modal } = useSlashTools({ agent: choice.agent, project, hide: HUB_SERVER, mcp, onMcp: setMcp });
  const commands = useCommands(choice.agent, path ?? "", agents);
  if (!data) return null;
  const id = fresh ? null : data.conversation_id;
  const busy = !!id && (state === "working" || state === "waiting");
  const pick = (p: Partial<Choice>) => {
    const next = { ...choice, ...p };
    setChoice(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };
  const change = ({ model, effort }: { model?: string; effort?: string }) => pick({ ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) });
  /** CSS keeps it inside the canvas when the window shrinks: what is kept here is what the user asked for. */
  const resize = (from: DOMRect, dw: number, dh: number) => {
    const room = box.current!.parentElement!;
    const fit = (v: number, min: number, max: number) => Math.round(Math.max(Math.min(min, max), Math.min(v, max)));
    setSize((s) => {
      const next = { ...s, ...(dw ? { w: fit(from.width + dw, 420, room.clientWidth - 24) } : {}), ...(dh ? { h: fit(from.height + dh, 280, room.clientHeight - 28) } : {}) };
      localStorage.setItem(SIZE_KEY, JSON.stringify(next));
      return next;
    });
  };
  const drag = (e: React.PointerEvent<HTMLElement>, fw: number, fh: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget, from = box.current!.getBoundingClientRect(), x = e.clientX, y = e.clientY;
    el.setPointerCapture(e.pointerId);
    const move = (p: PointerEvent) => resize(from, (p.clientX - x) * fw, (p.clientY - y) * fh);
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", () => el.removeEventListener("pointermove", move), { once: true });
  };
  const keys = (e: React.KeyboardEvent, fw: number, fh: number) => {
    const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] ?? [0, 0];
    if (!(x * fw) && !(y * fh)) return;
    e.preventDefault();
    e.stopPropagation();
    resize(box.current!.getBoundingClientRect(), x * Math.sign(fw) * STEP, y * Math.sign(fh) * STEP);
  };
  const stopAll = () => stop.run(async () => { await api.stopOrchestrator(project); toast(t("oStopped")); });

  return (
    <div ref={box} className={`orchestrator ${open ? "open" : ""}`} style={{ "--orch-w": size.w && `${size.w}px`, "--orch-h": size.h && `${size.h}px` } as React.CSSProperties}>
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
      {/* folded, only its input shows; it stays there for its state */}
      {id && <div className={`orch-talk ${open ? "" : "folded"}`} hidden={journal}><ConversationView key={id} id={id} embedded folded={!open} onSent={() => setOpen(true)} agents={agents} go={go} onInfo={(i) => setState(i.state)} onReset={() => setFresh(true)} /></div>}
      {!id && !journal && (
        <Composer key="new" quiet draftKey={`orch:${project}`} agent={choice.agent} placeholder={t("oPlaceholder")}
          slash={slashOf(t, choice.agent, agents[choice.agent], commands, tools, { model: choice.model, effort: choice.effort }, change)}
          onSend={async (text, files) => {
            await api.startOrchestrator({ project, ...choice, mcp, text, files });
            reload();
            setFresh(false);
            setOpen(true);
          }}>
          <Select<AgentId> className="bare" label={t("cAgent")} value={choice.agent} onChange={(agent) => pick({ agent, model: "", effort: "" })}
            options={AGENT_IDS.map((a) => ({ value: a, label: <span className="row gap"><AgentMark agent={a} size={15} /> {AGENTS[a].name}</span> }))} />
          <Choices agent={choice.agent} info={agents[choice.agent]} value={{ model: choice.model, effort: choice.effort }} onChange={change} />
          {open && <McpPicker agent={choice.agent} project={project} hide={HUB_SERVER} value={mcp} onChange={setMcp} />}
        </Composer>
      )}
      {modal}
      {open && HANDLES.map(([name, fw, fh]) => (fw && fh
        ? <i key={name} className={`edge ${name}`} aria-hidden onPointerDown={(e) => drag(e, fw, fh)} />
        : <i key={name} className={`edge ${name}`} role="separator" tabIndex={0} aria-orientation={fw ? "vertical" : "horizontal"} aria-label={t(fw ? "oWidth" : "oHeight")} title={t(fw ? "oWidth" : "oHeight")} aria-valuenow={fw ? size.w ?? box.current?.offsetWidth : size.h ?? box.current?.offsetHeight} onPointerDown={(e) => drag(e, fw, fh)} onKeyDown={(e) => keys(e, fw, fh)} />
      ))}
    </div>
  );
}
