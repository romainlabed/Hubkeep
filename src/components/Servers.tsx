import { Network, Plug, Terminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AGENTS, AgentMark } from "../lib/agents";
import { api, type AgentId, type ProjectServer } from "../lib/api";
import { useAction } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { toolError } from "../lib/toolError";
import { Popover } from "./controls";
import { ErrorLine, Modal, Spinner } from "./ui";

export const sideName = (s: string) => (s === "wsl" ? "WSL" : "Windows");

/** Add a server, for agents of both systems. */
export function AddServer({ agents: there, onClose, onDone }: { agents: AgentId[]; onClose: () => void; onDone: (name: string) => void }) {
  const t = useT();
  const [remote, setRemote] = useState(true);
  const [d, setD] = useState({ name: "", target: "", values: "" });
  const [agents, setAgents] = useState(there);
  const { busy, error, run } = useAction();
  const wrong = !!d.target.trim() && /^https?:\/\//.test(d.target.trim()) !== remote;
  return (
    <Modal title={t("mcpAdd")} onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>{t("cancel")}</button>
        <button className="btn primary" disabled={busy || !d.name || !d.target.trim() || wrong || !agents.length} onClick={() => run(async () => { await api.addServer({ name: d.name, target: d.target, values: d.values.split("\n"), agents }); onDone(d.name); })}>{busy && <Spinner />} {t("mcpAdd")}</button>
      </>
    }>
      <div className="segmented" role="group" aria-label={t("mcpKind")}>
        <button className={remote ? "on" : ""} aria-pressed={remote} onClick={() => setRemote(true)}><Network size={14} /> {t("mcpUrl")}</button>
        <button className={remote ? "" : "on"} aria-pressed={!remote} onClick={() => setRemote(false)}><Terminal size={14} /> {t("mcpCommand")}</button>
      </div>
      <label className="field"><span>{t("name")}</span><input className="mono" autoFocus maxLength={64} placeholder="linear" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value.replace(/\s+/g, "-").replace(/[^\w-]/g, "") })} /></label>
      <label className="field"><span>{t(remote ? "mcpUrl" : "mcpCommand")}</span><input className="mono" spellCheck={false} placeholder={remote ? "https://mcp.example.com/mcp" : "npx -y @example/mcp"} value={d.target} onChange={(e) => setD({ ...d, target: e.target.value })} /></label>
      {wrong && <ErrorLine error={t(remote ? "mcpWantUrl" : "mcpWantCommand")} />}
      <label className="field"><span>{t(remote ? "mcpHeaders" : "mcpEnv")}</span><textarea className="mono" rows={3} spellCheck={false} placeholder={remote ? "Authorization: Bearer …" : "API_KEY=…"} value={d.values} onChange={(e) => setD({ ...d, values: e.target.value })} /></label>
      <p className="muted small">{t("mcpValuesHint")}</p>
      <div className="field">
        <span>{t("agents")}</span>
        <div className="server-agents">
          {there.map((a) => (
            <label key={a} className="server-agent"><AgentMark agent={a} size={18} /> {AGENTS[a].name}
              <input type="checkbox" role="switch" className="switch" checked={agents.includes(a)} onChange={(e) => setAgents(e.target.checked ? [...agents, a] : agents.filter((x) => x !== a))} />
            </label>
          ))}
        </div>
      </div>
      <ErrorLine error={error && toolError(error, t)} />
    </Modal>
  );
}

/** The servers agents get by default in a project. */
export function ProjectServers({ projectId }: { projectId: number }) {
  const t = useT();
  const [list, setList] = useState<ProjectServer[] | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => setList(await api.projectServers(projectId))), [run, projectId]);
  useEffect(() => { load(); }, [load]);
  return (
    <section className="panel">
      <h2><Plug size={16} /> MCP</h2>
      <p className="muted small">{t("mcpProjectText")}</p>
      <ErrorLine error={error} />
      {!list ? busy && <Spinner /> : list.length === 0 ? <p className="muted">{t("mcpNone")}</p> : (
        <div className="mcp-rows">
          {list.map((s) => (
            <label key={s.name} className="mcp-row">
              <span className="mono">{s.name}</span><span className="grow" />
              {s.agents.map((a) => <span key={a} className={s.active.includes(a) ? "" : "faded"}><AgentMark agent={a} size={15} /></span>)}
              <input type="checkbox" role="switch" className="switch" aria-label={s.name} disabled={busy} checked={s.on} onChange={(e) => { const on = e.target.checked; run(async () => { await api.setProjectServer([projectId], s.name, on); setList(await api.projectServers(projectId)); }); }} />
            </label>
          ))}
        </div>
      )}
    </section>
  );
}

export type McpChoice = Record<string, boolean>;

/** The servers of one conversation: `value` only holds what differs from the project. */
/** `hide`: a server this conversation never has. */
export function McpPicker({ agent, project, hide, value, onChange }: { agent: AgentId; project: number | null; hide?: string; value: McpChoice; onChange: (v: McpChoice) => void }) {
  const t = useT();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ProjectServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = JSON.stringify(value);
  useEffect(() => {
    let live = true;
    setError(null);
    api.projectServers(project).then((l) => live && setList(l), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [project, open, chosen]); // again on opening: they may have changed in Tools, and /mcp may have added one
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); btn.current?.focus(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const close = useCallback(() => setOpen(false), []);
  const mine = list?.filter((s) => s.name !== hide && s.agents.includes(agent)) ?? [];
  const fixed = agent === "antigravity"; // no way to choose per conversation
  const isOn = (s: ProjectServer) => s.active.includes(agent) && (fixed || (value[s.name] ?? s.on));
  const set = (s: ProjectServer, on: boolean) => {
    const { [s.name]: _, ...rest } = value;
    onChange(on === s.on ? rest : { ...rest, [s.name]: on });
  };
  return (
    <>
      <button ref={btn} type="button" className={`select-btn bare mcp-btn ${open ? "open" : ""}`} aria-haspopup="dialog" aria-expanded={open} title={t("mcpPick")} onClick={() => setOpen(!open)}>
        <Plug size={14} /> <span className="select-value">MCP{list && ` · ${mine.filter(isOn).length}`}</span>
      </button>
      {open && btn.current && (
        <Popover anchor={btn.current} onClose={close} width={340}>
          <div className="mcp-pick" role="dialog" aria-label={t("mcpPick")}>
            <p className="muted small">{t(fixed ? "mcpFixed" : "mcpPickHint", { a: AGENTS[agent].name })}</p>
            <ErrorLine error={error} />
            {!list ? !error && <Spinner /> : mine.length === 0 ? <p className="muted">{t("mcpNone")}</p> : mine.map((s) => (
              <label key={s.name} className="mcp-row" title={s.active.includes(agent) ? undefined : t("mcpOffAgent")}>
                <span className="mono">{s.name}</span><span className="grow" />
                <input type="checkbox" role="switch" className="switch" aria-label={s.name} disabled={fixed || !s.active.includes(agent)} checked={isOn(s)} onChange={(e) => set(s, e.target.checked)} />
              </label>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
