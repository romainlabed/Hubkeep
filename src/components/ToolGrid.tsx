import { AlertTriangle, Check, ChevronDown, ChevronRight, FolderTree, Globe, KeyRound, LogIn, Pencil, Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { AGENTS, AgentMark } from "../lib/agents";
import { api, type AgentId, type Project, type Server, type ServerList, type Settings, type Skill, type SkillAt, type SkillList, type Target } from "../lib/api";
import { useAction } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { toolError } from "../lib/toolError";
import { ask, Select, toast } from "./controls";
import { AddServer, sideName } from "./Servers";
import { NewSkill, SkillModal } from "./Skills";
import { Empty, ErrorLine, Modal, ProjectLogo, Spinner } from "./ui";

const FOLD_KEY = "hubkeep.tools.open";
const GLOBAL = ["wsl", "windows"];

/** via: comes from "everywhere"; part: not for every agent; dead: cannot be chosen here. */
type State = "on" | "off" | "part" | "via" | "differs" | "dead";
type Row = {
  key: string;
  name: string;
  note?: string; // tells namesakes apart
  desc: string;
  cell: (p: Project) => { state: State; title: string };
  /** Resolves to how to undo it, or null when nothing was done. */
  set: (ps: Project[], on: boolean) => Promise<Undo>;
  compare?: () => void;
};
type Undo = (() => Promise<unknown>) | null;
const has = (s: State) => s === "on" || s === "part" || s === "via" || s === "differs";

/** The user's group, or the one of its folder. */
function groupOf(p: Project, s: Settings, t: ReturnType<typeof useT>): string {
  if (p.grp) return p.grp;
  const parent = p.path.split("/").filter(Boolean).at(-2) ?? "";
  if (s.group_folders.includes(parent)) return parent;
  return t(/^\/tmp\/|\/\.hubkeep\//.test(p.path) ? "gOther" : "gPersonal");
}

// ---------------------------------------------------------------- MCP: agents and systems

const all = (list: ServerList): Target[] => list.sides.flatMap((s) => s.agents.map((agent) => ({ side: s.side, agent })));
const isOn = (s: Server, x: Target) => s.on[x.side]?.[x.agent] === true;

/** What a click on an agent or a system changes: it completes what is missing before it turns anything off. */
export function change(s: Server, list: ServerList, what: Partial<Target>): { on: boolean; full: boolean; next: boolean; targets: Target[] } {
  const every = all(list);
  const active = every.filter((x) => isOn(s, x));
  const mine = every.filter((x) => (what.side ? x.side === what.side : x.agent === what.agent));
  // an agent goes where the server already is, a system to the agents that already have it
  const wanted = mine.filter((x) => !active.length || active.some((y) => (what.side ? y.agent === x.agent : y.side === x.side)));
  const goal = wanted.length ? wanted : mine;
  const on = mine.some((x) => isOn(s, x));
  const full = on && goal.every((x) => isOn(s, x));
  return { on, full, next: !full, targets: full ? mine.filter((x) => isOn(s, x)) : goal.filter((x) => !isOn(s, x)) };
}

// ---------------------------------------------------------------- the grid

/** Every MCP server and skill, by project. */
export function ToolGrid({ settings }: { settings: Settings }) {
  const t = useT();
  const [data, setData] = useState<{ servers: ServerList; skills: SkillList; projects: Project[] } | null>(null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "mcp" | "skill">("all");
  const [unfolded, setUnfolded] = useState<string[] | null>(() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) ?? "null"); } catch { return null; } });
  const [modal, setModal] = useState<"mcp" | "skill" | "groups" | null>(null);
  const [server, setServer] = useState<string | null>(null);
  const [skill, setSkill] = useState<{ at: SkillAt; compare?: boolean } | null>(null);
  const [folded, setFolded] = useState<{ row: string; group: string } | null>(null);
  const { busy, error, run } = useAction();
  const working = useRef(false);
  const load = useCallback(() => run(async () => {
    const [servers, skills, projects] = await Promise.all([api.listServers(), api.listSkills(), api.listProjects()]);
    setData({ servers, skills, projects });
  }), [run]);
  useEffect(() => { load(); }, [load]);

  /** One change at a time, then read everything again: even a failure may have changed something. */
  const act = async (msg: string, f: () => Promise<Undo>) => {
    if (working.current) return;
    working.current = true;
    await run(async () => {
      try {
        const undo = await f();
        if (undo) toast(msg, false, { label: t("undo"), run: () => act(t("undone"), async () => { await undo(); return null; }) });
      } finally {
        const [servers, skills, projects] = await Promise.all([api.listServers(), api.listSkills(), api.listProjects()]);
        setData({ servers, skills, projects });
      }
    });
    working.current = false;
  };

  if (!data) return <>{busy && <Spinner />}<ErrorLine error={error} /></>;
  const { servers, skills } = data;
  const projects = data.projects.filter((p) => p.status !== "archived").sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map<string, Project[]>();
  for (const p of projects) groups.set(groupOf(p, settings, t), [...(groups.get(groupOf(p, settings, t)) ?? []), p]);
  const names = [...groups.keys()].sort((a, b) => Number(a === t("gOther")) - Number(b === t("gOther")) || groups.get(b)!.length - groups.get(a)!.length || a.localeCompare(b));
  const isOpen = (g: string) => (unfolded ? unfolded.includes(g) : g === names[0]);
  const fold = (g: string) => {
    const next = names.filter((x) => (x === g ? !isOpen(x) : isOpen(x)));
    localStorage.setItem(FOLD_KEY, JSON.stringify(next));
    setUnfolded(next);
  };

  const switchTo = (s: Server, targets: Target[], on: boolean) => act(t(on ? "mcpNowOn" : "mcpNowOff", { x: s.name }), async () => {
    const failed = await api.switchServer(s.id, targets, on);
    const done = targets.filter((x) => !failed.some((f) => f.side === x.side && f.agent === x.agent));
    if (failed.length) toast(failed.map((f) => `${AGENTS[f.agent].name} · ${sideName(f.side)} : ${toolError(f.error, t)}`).join(" "), true);
    return done.length && !failed.length ? () => api.switchServer(s.id, done, !on) : null;
  });

  const mcpRow = (s: Server): Row => {
    // the agents Hubkeep starts run in WSL
    const reach = Object.values(s.on.wsl ?? {}).some(Boolean);
    return {
      key: s.id, name: s.name, desc: s.target,
      cell: (p) => {
        const here = s.places.some((x) => x.path === p.path);
        if (!reach && !here) return { state: "dead", title: t(Object.values(s.on).some((o) => Object.values(o ?? {}).some(Boolean)) ? "mcpNeedsWsl" : "mcpNoAgentOn") };
        const off = (JSON.parse(p.mcp_off ?? "[]") as string[]).includes(s.name);
        return off ? { state: "off", title: t("mcpCellOff") } : { state: "on", title: t(reach ? "mcpCellOn" : "mcpCellHere") };
      },
      set: async (ps, on) => {
        const ids = ps.map((p) => p.id);
        await api.setProjectServer(ids, s.name, on);
        return () => api.setProjectServer(ids, s.name, !on);
      },
    };
  };

  const missing = (s: Skill, owners: string[]) => owners.flatMap((owner) => skills.dirs.map((dir) => ({ owner, dir, name: s.name }))).filter((a) => !s.places.some((p) => p.at.owner === a.owner && p.at.dir === a.dir));
  const setSkillAt = async (s: Skill, owners: string[], on: boolean): Promise<Undo> => {
    const there = s.places.filter((p) => owners.includes(p.at.owner));
    if (on) {
      // the copy next to it first: it is the one the user knows there
      const jobs = owners.map((o) => ({ from: (s.places.find((p) => p.at.owner === o) ?? s.places[0]).at, to: missing(s, [o]) })).filter((j) => j.to.length);
      for (const j of jobs) await api.copySkill(j.from, j.to, false);
      return () => api.deleteSkill(jobs.flatMap((j) => j.to));
    }
    const back = there.map((p) => ({ to: p.at, from: s.places.find((x) => !owners.includes(x.at.owner) && x.hash === p.hash)?.at }));
    if (back.some((b) => !b.from) && !(await ask(t("skLast", { x: s.name })))) return null;
    await api.deleteSkill(there.map((p) => p.at));
    return back.every((b) => b.from) ? async () => { for (const b of back) await api.copySkill(b.from!, [b.to], false); } : null;
  };
  const namesakes = new Set(skills.skills.map((s) => s.name).filter((n, i, l) => l.indexOf(n) !== i));
  const everywhere = (s: Skill) => s.places.filter((p) => GLOBAL.includes(p.at.owner));
  const stateOf = (s: Skill, owners: string[]): State => {
    const there = s.places.filter((p) => owners.includes(p.at.owner));
    if (!there.length) return "off";
    const count = (h: string) => s.places.filter((p) => p.hash === h).length;
    const hashes = [...new Set(s.places.map((p) => p.hash))].sort((a, b) => count(b) - count(a));
    const usual = hashes.length === 1 || count(hashes[0]) > count(hashes[1]) ? hashes[0] : null;
    if (there.some((p) => p.hash !== usual)) return "differs";
    return missing(s, owners).length ? "part" : "on";
  };
  const skillRow = (s: Skill): Row => {
    const first = s.places[0].at;
    return {
      key: `${first.owner}|${first.dir}|${s.name}`, name: s.name, desc: s.description,
      note: namesakes.has(s.name) ? (everywhere(s).length ? t("skEverywhere") : projects.find((p) => String(p.id) === first.owner)?.name) : undefined,
      cell: (p) => {
        const state = stateOf(s, [String(p.id)]);
        if (state === "off" && everywhere(s).length) return { state: "via", title: t("skVia") };
        return { state, title: t(({ on: "skCellOn", part: "skPart", differs: "skDiffers", off: "skCellOff" } as const)[state as "on"]) };
      },
      set: (ps, on) => setSkillAt(s, ps.map((p) => String(p.id)), on),
      compare: () => setSkill({ at: first, compare: true }),
    };
  };

  const match = (r: { name: string }, desc: string) => q.toLowerCase().split(/\s+/).every((w) => `${r.name} ${desc}`.toLowerCase().includes(w));
  const mcps = kind === "skill" ? [] : servers.servers.filter((s) => match(s, s.target));
  const skillList = kind === "mcp" ? [] : skills.skills.filter((s) => match(s, s.description));
  // everywhere first, then under each project that has it: a shared skill shows in all of them
  const inColumns = [...names.flatMap((g) => groups.get(g)!), ...data.projects.filter((p) => p.status === "archived")];
  const sections: { p?: Project; list: Skill[] }[] = [
    { list: skillList.filter((s) => everywhere(s).length) },
    ...inColumns.map((p) => ({ p, list: skillList.filter((s) => !everywhere(s).length && s.places.some((x) => x.at.owner === String(p.id))) })),
  ].filter((x) => x.list.length);
  const agents = [...new Set(servers.sides.flatMap((s) => s.agents))];
  const cols = names.flatMap((g): { p?: Project; g: string; first: boolean }[] => (isOpen(g) ? groups.get(g)!.map((p, i) => ({ p, g, first: !i })) : [{ g, first: true }]));

  const cell = (r: Row, p: Project) => {
    const { state, title } = r.cell(p);
    const label = `${r.name} · ${p.name} : ${title}`;
    return (
      <button className={`tool-cell ${state}`} aria-label={label} title={label} aria-pressed={has(state)} aria-disabled={state === "dead" || state === "via"}
        onClick={() => { if (state === "differs") r.compare?.(); else if (state !== "dead" && state !== "via") { const on = state !== "on"; act(t(on ? "toolAdded" : "toolRemoved", { x: r.name, p: p.name }), () => r.set([p], on)); } }}>
        <Mark state={state} />
      </button>
    );
  };
  const cells = (r: Row) => cols.map((c) => {
    if (c.p) return <td key={c.p.id} className={c.first ? "tool-first" : ""}>{cell(r, c.p)}</td>;
    const states = groups.get(c.g)!.map((p) => r.cell(p).state);
    const n = states.filter(has).length;
    return (
      <td key={c.g} className="tool-first">
        <button className={`tool-cell sum ${states.includes("differs") ? "warn" : ""} ${n ? "" : "none"}`} aria-label={t("gCount", { x: r.name, g: c.g, n, m: states.length })} title={t("gSee")} onClick={() => setFolded({ row: r.key, group: c.g })}>
          {n} / {states.length}<i style={{ width: `${(n / states.length) * 100}%` }} />
        </button>
      </td>
    );
  });
  const head = (title: string, n: number, first: boolean, what: React.ReactNode) => (
    <thead>
      <tr>
        <th scope="col">{title} <span className="muted">{n}</span></th>
        {what}
        {cols.map((c) => c.p ? <th key={c.p.id} scope="col" className={c.first ? "tool-first" : ""} title={c.p.name}><ProjectLogo name={c.p.name} size={22} project={c.p} /><span className="tool-project">{c.p.name}</span></th>
          : <th key={c.g} className="tool-first">{first ? "" : c.g}</th>)}
      </tr>
    </thead>
  );
  const folderRow = folded && [...servers.servers.map(mcpRow), ...skills.skills.map(skillRow)].find((r) => r.key === folded.row);
  const openServer = servers.servers.find((s) => s.id === server);
  const openSkill = skill && skills.skills.find((s) => s.name === skill.at.name && s.places.some((p) => p.at.owner === skill.at.owner && p.at.dir === skill.at.dir));

  return (
    <>
      <div className="toolbar">
        <input className="search" type="search" placeholder={t("toolSearch")} aria-label={t("toolSearch")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segmented" role="group" aria-label={t("skShow")}>
          {(["all", "mcp", "skill"] as const).map((k) => <button key={k} className={kind === k ? "on" : ""} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === "all" ? t("all") : k === "mcp" ? "MCP" : "Skills"}</button>)}
        </div>
        <span className="grow" />
        <button className="icon-btn" disabled={busy} onClick={load} aria-label={t("skRefresh")} title={t("skRefresh")}>{busy ? <Spinner /> : <RefreshCw size={16} />}</button>
        <button className="btn" onClick={() => setModal("groups")}><FolderTree size={15} /> {t("gGroups")}</button>
        <button className="btn" onClick={() => setModal("skill")}><Plus size={15} /> {t("skNew")}</button>
        <button className="btn primary" disabled={!agents.length} onClick={() => setModal("mcp")}><Plus size={15} /> {t("mcpAdd")}</button>
      </div>
      <ErrorLine error={error && toolError(error, t)} />
      {servers.errors.map((e) => <p key={e} className="notice danger"><AlertTriangle size={16} /> {e}</p>)}
      {!mcps.length && !skillList.length ? <Empty icon={<Plug size={28} />}>{t(q ? "toolNoMatch" : "toolNone")}</Empty> : (
        <div className="tool-box">
          <table className="tool-grid" style={{ minWidth: 200 + 254 + cols.reduce((w, c) => w + (c.p ? 88 : 108), 0) }}>
            <colgroup><col className="c-name" /><col className="c-agents" /><col className="c-sides" />{cols.map((c) => <col key={c.p?.id ?? c.g} className={c.p ? "c-project" : "c-group"} />)}</colgroup>
            <thead className="tool-groups">
              <tr>
                <th /><th colSpan={2} />
                {names.map((g) => (
                  <th key={g} colSpan={isOpen(g) ? groups.get(g)!.length : 1} className="tool-first">
                    <button aria-expanded={isOpen(g)} onClick={() => fold(g)}>{isOpen(g) ? <ChevronDown size={14} /> : <ChevronRight size={14} />} <span>{g}</span> <small>{groups.get(g)!.length}</small></button>
                  </th>
                ))}
              </tr>
            </thead>
            {mcps.length > 0 && head("MCP", mcps.length, true, <><th scope="col">{t("agents")}</th><th scope="col">{t("skWhere")}</th></>)}
            <tbody>
              {mcps.map((s) => (
                <tr key={s.id}>
                  <td><button className="tool-name" onClick={() => setServer(s.id)}><strong>{s.name}</strong><small title={s.target}>{s.target}</small></button></td>
                  <td><div className="tool-agents">{agents.map((a) => {
                    const c = change(s, servers, { agent: a });
                    return <button key={a} aria-pressed={c.on} className={c.on && !c.full ? "part" : ""} aria-label={`${s.name} · ${AGENTS[a].name}`} title={`${AGENTS[a].name} : ${t(!c.on ? "mcpOff" : c.full ? "mcpOn" : "mcpPart")}`} onClick={() => switchTo(s, c.targets, c.next)}><AgentMark agent={a} size={18} /></button>;
                  })}</div></td>
                  <td><div className="tool-sides">{servers.sides.map(({ side }) => {
                    const c = change(s, servers, { side });
                    return <button key={side} aria-pressed={c.on} className={c.on && !c.full ? "part" : ""} aria-label={`${s.name} · ${sideName(side)}`} title={`${sideName(side)} : ${t(!c.on ? "mcpSideOff" : c.full ? "mcpOn" : "mcpPart")}`} onClick={() => switchTo(s, c.targets, c.next)}>{sideName(side)}</button>;
                  })}</div></td>
                  {cells(mcpRow(s))}
                </tr>
              ))}
            </tbody>
            {skillList.length > 0 && head("Skills", skillList.length, !mcps.length, <th scope="colgroup" colSpan={2}>{t("skEverywhere")}</th>)}
            <tbody>
              {sections.map(({ p, list }) => <Fragment key={p?.id ?? "all"}>
              <tr className="tool-section"><th scope="rowgroup"><span>{p ? <ProjectLogo name={p.name} size={18} project={p} /> : <Globe size={16} />} <span className="tool-project">{p?.name ?? t("skEverywhere")}</span> <small>{list.length}</small></span></th><td colSpan={2 + cols.length} /></tr>
              {list.map((s) => {
                const r = skillRow(s);
                const state = stateOf(s, skills.sides);
                const label = `${s.name} · ${t("skEverywhere")} : ${t(({ on: "skCellOn", part: "skPart", differs: "skDiffers", off: "skCellOff" } as const)[state as "on"])}`;
                return (
                  <tr key={r.key}>
                    <td><button className="tool-name" onClick={() => setSkill({ at: s.places[0].at })}><strong>{s.name}{r.note && <span className="muted"> · {r.note}</span>}</strong><small title={s.description}>{s.description || t("noDescription")}</small></button></td>
                    <td colSpan={2}><button className={`tool-cell ${state}`} aria-label={label} title={label} aria-pressed={has(state)} onClick={() => (state === "differs" ? r.compare?.() : act(t(state === "on" ? "toolRemoved" : "toolAdded", { x: s.name, p: t("skEverywhere") }), () => setSkillAt(s, skills.sides, state !== "on")))}><Mark state={state} /></button></td>
                    {cells(r)}
                  </tr>
                );
              })}
              </Fragment>)}
            </tbody>
          </table>
        </div>
      )}
      <p className="tool-key">{([["on", "keyOn"], ["part", "keyPart"], ["off", "keyOff"], ["via", "keyVia"], ["differs", "keyDiff"]] as const).map(([s, k]) => <span key={s}><i className={`tool-cell ${s}`}><Mark state={s} /></i> {t(k)}</span>)}</p>

      {modal === "mcp" && <AddServer agents={agents} onClose={() => setModal(null)} onDone={() => { setModal(null); toast(t("mcpAdded")); load(); }} />}
      {modal === "skill" && <NewSkill list={skills} projects={data.projects} start="global" onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
      {modal === "groups" && <Groups projects={projects} names={names} of={(p) => groupOf(p, settings, t)} reload={load} onClose={() => setModal(null)} />}
      {openServer && <ServerModal s={openServer} onClose={() => setServer(null)} onRemove={() => { setServer(null); act(t("mcpRemoved"), async () => { await api.removeServer(openServer.id); return null; }); }} />}
      {skill && openSkill && <SkillModal key={openSkill.name + skill.at.owner} skill={openSkill} start={skill.at} compare={skill.compare} list={skills} projects={data.projects} reload={load} onClose={() => setSkill(null)} />}
      {folded && folderRow && groups.has(folded.group) && (() => {
        const ps = groups.get(folded.group)!;
        const free = ps.filter((p) => !["dead", "via", "differs"].includes(folderRow.cell(p).state));
        const full = free.length > 0 && free.every((p) => folderRow.cell(p).state === "on");
        const todo = free.filter((p) => full || folderRow.cell(p).state !== "on");
        return (
          <Modal title={<span>{folderRow.name} <span className="muted">· {folded.group}</span></span>} onClose={() => setFolded(null)} footer={
            <>
              {free.length > 0 && <button className="btn" disabled={busy} onClick={() => act(t(full ? "toolRemoved" : "toolAdded", { x: folderRow.name, p: folded.group }), () => folderRow.set(todo, !full))}>{t(full ? "gNone" : "gAll")}</button>}
              <span className="grow" /><button className="btn primary" onClick={() => setFolded(null)}>{t("close")}</button>
            </>
          }>
            <ErrorLine error={error && toolError(error, t)} />
            <div className="tool-list">{ps.map((p) => <div key={p.id}><ProjectLogo name={p.name} size={24} project={p} /><span className="grow">{p.name}<small>{folderRow.cell(p).title}</small></span>{cell(folderRow, p)}</div>)}</div>
          </Modal>
        );
      })()}
    </>
  );
}

const Mark = ({ state }: { state: State }) => (state === "differs" ? <b>≠</b> : has(state) ? <Check size={14} strokeWidth={3} /> : null);

/** Address, keys, sign-in and removal of one server. */
function ServerModal({ s, onClose, onRemove }: { s: Server; onClose: () => void; onRemove: () => void }) {
  const t = useT();
  const on = Object.entries(s.on).flatMap(([side, o]) => Object.entries(o ?? {}).filter(([, v]) => v).map(([a]) => ({ side, agent: a as AgentId })));
  const signIn = (x: Target) => api.loginServer(x.side, x.agent, s.name).then(() => toast(t(x.agent === "antigravity" ? "mcpLoginAgy" : "mcpLoginOpen")), (e) => toast(toolError(String(e), t), true));
  return (
    <Modal title={s.name} onClose={onClose} footer={
      <><button className="btn ghost danger" disabled={!Object.keys(s.on).length} onClick={async () => { if (await ask(t("mcpRemoveText", { x: s.name }), t("mcpRemove"))) onRemove(); }}><Trash2 size={15} /> {t("mcpRemove")}</button><span className="grow" /><button className="btn primary" onClick={onClose}>{t("close")}</button></>
    }>
      <p className="mono server-target">{s.target}</p>
      {s.secrets.length > 0 && <p className="server-notes">{s.secrets.map((k) => <span key={k} className="chip" title={t("mcpSecret")}><KeyRound size={11} /> {k}</span>)}</p>}
      {s.places.map((p) => <p key={p.agent + p.path} className="muted small">{t("mcpOnlyIn", { a: AGENTS[p.agent].name, p: p.path })}</p>)}
      {s.remote && on.length > 0 && (
        <>
          <p className="muted">{t("mcpLoginText")}</p>
          <div className="tool-list">{on.map((x) => <div key={x.side + x.agent}><AgentMark agent={x.agent} size={20} /><span className="grow">{AGENTS[x.agent].name}<small>{sideName(x.side)}</small></span><button className="btn small" onClick={() => signIn(x)}><LogIn size={13} /> {t("mcpLogin")}</button></div>)}</div>
        </>
      )}
    </Modal>
  );
}

/** Which group each project is in. A group exists as long as it has a project. */
function Groups({ projects, names, of, reload, onClose }: { projects: Project[]; names: string[]; of: (p: Project) => string; reload: () => Promise<unknown>; onClose: () => void }) {
  const t = useT();
  const [edit, setEdit] = useState<{ project?: number; group?: string; text: string } | null>(null);
  const { busy, error, run } = useAction();
  const move = (ps: Project[], grp: string) => run(async () => { for (const p of ps) await api.updateProject(p.id, { grp }); await reload(); setEdit(null); });
  const field = (save: (text: string) => void) => (
    <form className="row gap grow" onSubmit={(e) => { e.preventDefault(); if (edit?.text.trim()) save(edit.text.trim()); }}>
      <input className="grow" autoFocus maxLength={40} aria-label={t("gName")} placeholder={t("gName")} value={edit?.text ?? ""} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
      <button className="btn small primary" disabled={busy || !edit?.text.trim()}>{t("save")}</button><button type="button" className="btn small" onClick={() => setEdit(null)}>{t("cancel")}</button>
    </form>
  );
  return (
    <Modal title={t("gGroups")} onClose={onClose} footer={<button className="btn primary" onClick={onClose}>{t("close")}</button>}>
      <p className="muted">{t("gText")}</p>
      <ErrorLine error={error} />
      {names.map((g) => (
        <section key={g} className="tool-group">
          <h3>{edit?.group === g ? field((x) => move(projects.filter((p) => of(p) === g), x)) : <>{g}<button className="icon-btn" aria-label={`${t("gRename")} · ${g}`} title={t("gRename")} onClick={() => setEdit({ group: g, text: g })}><Pencil size={13} /></button></>}</h3>
          <div className="tool-list">
            {projects.filter((p) => of(p) === g).map((p) => (
              <div key={p.id}><ProjectLogo name={p.name} size={24} project={p} /><span className="grow">{p.name}</span>
                {edit?.project === p.id ? field((x) => move([p], x)) : (
                  <Select<string> label={`${t("gGroup")} · ${p.name}`} value={`=${g}`} onChange={(v) => (v === "new" ? setEdit({ project: p.id, text: "" }) : v === "auto" ? move([p], "") : v !== `=${g}` && move([p], v.slice(1)))}
                    options={[...names.map((n) => ({ value: `=${n}`, label: n })), { value: "new", label: t("gNew") }, ...(p.grp ? [{ value: "auto", label: t("gAuto") }] : [])]} />
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}
