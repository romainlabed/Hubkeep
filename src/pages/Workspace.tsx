import { ArrowLeft, Copy, Frame, LayoutDashboard, LayoutTemplate, MoreHorizontal, Pencil, Plus, Star, Terminal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Canvas, type CanvasHandle, type CanvasMenuAt } from "../components/Canvas";
import { CanvasMenu } from "../components/CanvasMenu";
import { ask, Popover, toast } from "../components/controls";
import { MODULE_ICON, ModuleBody, moduleLabel, type Info } from "../components/Modules";
import { Orchestrator } from "../components/Orchestrator";
import { inOrder, SceneBar } from "../components/SceneBar";
import type { Page } from "../components/Shell";
import { ErrorLine, Modal, ProjectLogo } from "../components/ui";
import { AGENT_IDS, AgentMark, AGENTS, useAgents } from "../lib/agents";
import { api, type CanvasModule, type ModuleConfig, type ModuleKind, type Project, type Settings } from "../lib/api";
import { stretch, type Rect } from "../lib/canvas";
import { useAction, useLive } from "../lib/hooks";
import { useT, type Key } from "../lib/i18n";
import { nav } from "../lib/nav";

/** The current tab stays in sight when there are many. */
const shown = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest", inline: "nearest" });
const lastKey = (project: number) => `hubkeep.workspace.${project}`;
const ADD: ModuleKind[] = ["chat", "agents", "backlog", "chart", "info", "note"];
/** What cannot be put back by adding the module again. */
const precious = (m: CanvasModule) => (m.kind === "note" ? !!m.config.text : ["terminal", "blocks", "html"].includes(m.kind));

type NewModule = Parameters<typeof api.addModule>[1];
/** The ready-made scene: what there is to do, who works on it, what happened. Places are from the corner of its frame. */
const dashboard = (t: (k: Key) => string): NewModule[] => {
  const open = ["inbox", "todo", "doing", "review"];
  return [
    { kind: "scene", title: t("sDashboard"), x: 0, y: 0, w: 1448, h: 832 },
    { kind: "backlog", title: t("sTodo"), x: 24, y: 24, w: 908, h: 440, config: { columns: ["todo", "doing", "review"] } },
    { kind: "agents", x: 956, y: 24, w: 468, h: 440 },
    { kind: "blocks", title: t("sHigh"), x: 24, y: 488, w: 442, h: 320, config: { blocks: [{ type: "list", query: { source: "items", filter: { priority: "high", status: open } } }] } },
    { kind: "blocks", title: t("sIdeas"), x: 490, y: 488, w: 442, h: 320, config: { blocks: [{ type: "list", query: { source: "items", filter: { kind: "idea", status: open } } }] } },
    { kind: "blocks", title: t("sByStatus"), x: 956, y: 488, w: 468, h: 320, config: { blocks: [{ type: "donut", query: { source: "items", group_by: "status" } }] } },
  ];
};

export function WorkspacePage({ project, page, go, settings, tabs }: { project: Project; page: Page; go: (p: Page) => void; settings: Settings; tabs: ReactNode }) {
  const t = useT();
  const agents = useAgents();
  const { data, error, reload } = useLive(() => api.listWorkspaces(project.id), [project.id]);
  const [current, setCurrent] = useState<number>(() => page.workspaceId ?? Number(localStorage.getItem(lastKey(project.id))));
  const [info, setInfo] = useState<Record<number, Info>>({});
  const [menu, setMenu] = useState<{ what: "add" | "space" | "scene"; at: HTMLElement } | null>(null);
  const [asking, setAsking] = useState<{ what: "create" | "rename" | "template" | "title" | "scene"; m?: CanvasModule; zone?: Rect } | null>(null);
  const [wanted, setWanted] = useState<number | null>(null); // module to bring into view once it is there
  const [context, setContext] = useState<CanvasMenuAt | null>(null); // the right click menu
  const canvas = useRef<CanvasHandle>(null);
  const space = data?.find((w) => w.id === current) ?? data?.[0];
  const spaceId = space?.id;

  const fail = (e: unknown) => void toast(String(e), true);
  const close = useCallback(() => setMenu(null), []);
  const closeContext = useCallback(() => setContext(null), []);
  const focus = useCallback((id: number) => canvas.current?.focus(id), []);
  const onInfo = useCallback((id: number, i: Info | null) => setInfo(({ [id]: _, ...all }) => (i ? { ...all, [id]: i } : all)), []);

  useEffect(() => {
    if (page.workspaceId) setCurrent(page.workspaceId);
    if (page.moduleId) setWanted(page.moduleId);
  }, [page]);
  useEffect(() => {
    if (!spaceId) return;
    localStorage.setItem(lastKey(project.id), String(spaceId));
    api.showWorkspace(project.id, spaceId);
  }, [project.id, spaceId]);
  useEffect(() => {
    if (wanted && space?.modules.some((m) => m.id === wanted)) {
      focus(wanted);
      setWanted(null);
    }
  }, [wanted, space, focus]);

  /** With `at` (a right click), the module goes there and the view stays put. */
  const add = async (kind: ModuleKind, config: ModuleConfig = {}, at?: { x: number; y: number }) => {
    if (!spaceId || !canvas.current) return;
    const { x, y } = at ?? canvas.current.middle();
    const id = await api.addModule(spaceId, { kind, config, near: [x, y] }).catch(fail);
    if (id && !at) setWanted(id);
    reload();
  };
  const update = (id: number, config: ModuleConfig) => void api.updateModule(id, { config }).then(reload, fail);
  const remove = async (list: CanvasModule[]) => {
    if (list.some(precious) && !(await ask(list.length > 1 ? t("wConfirmRemoveAll", { n: list.length }) : t("wConfirmRemove", { m: moduleLabel(list[0], t) }), t("wTakeOff")))) return;
    await Promise.all(list.map((m) => api.deleteModule(m.id))).catch(fail);
    reload();
  };
  const duplicate = ({ kind, title, w, h, config }: CanvasModule, at: { x: number; y: number }) =>
    spaceId && void api.addModule(spaceId, { kind, title, w, h, config, near: [at.x, at.y] }).then(reload, fail);
  /** Add a scene, and what it comes with sized to fit in it. */
  const addScene = async ([frame, ...rest]: NewModule[], zone: Rect) => {
    if (!spaceId) return;
    const from = frame as Rect;
    const [all, ...places] = rest.length ? stretch([from, ...(rest as Rect[])], from, { x: 0, y: 0, w: zone.w, h: zone.h }, { x: 1, y: 1 }) : [zone];
    const id = await api.addModule(spaceId, { ...frame, x: zone.x, y: zone.y, w: all.w, h: all.h });
    for (const [i, p] of rest.entries()) await api.addModule(spaceId, { ...p, ...places[i], x: places[i].x + zone.x, y: places[i].y + zone.y });
    setWanted(id);
    reload();
  };
  /** The user draws where a new scene goes; a click gives it its usual size. */
  const drawScene = async (parts?: NewModule[]) => {
    const zone = await canvas.current?.draw(parts ? (parts[0] as Rect) : { w: 1400, h: 860 });
    if (!zone) return;
    if (parts) addScene(parts, zone).catch(fail);
    else setAsking({ what: "scene", zone });
  };
  const frameSelection = (clear?: () => void) => {
    const zone = canvas.current?.selection();
    if (zone) setAsking({ what: "scene", zone });
    clear?.();
  };

  // tickets and sessions opened from here open here
  const chat = useRef<(p: Page) => void>(() => {});
  chat.current = (p) => {
    const there = p.chatId && data?.flatMap((w) => w.modules.map((m) => ({ w, m }))).find(({ m }) => m.config.conversation_id === p.chatId);
    if (there) {
      setCurrent(there.w.id);
      setWanted(there.m.id);
    } else add("chat", p.chatId ? { conversation_id: p.chatId } : { draft: p.draft, agent: p.agent });
  };
  useEffect(() => {
    const before = nav.chat;
    nav.chat = (p) => chat.current(p);
    return () => { nav.chat = before; };
  }, []);

  return (
    <div className="workspace">
      <header className="workspace-head">
        <button className="icon-btn" onClick={() => go({ name: "projects" })} aria-label={t("projects")} title={t("projects")}><ArrowLeft size={17} /></button>
        <ProjectLogo name={project.name} size={24} project={project} />
        <h1>{project.name}</h1>
        <nav className="space-tabs" aria-label={t("wSpaces")}>
          <div className="space-scroll">{data?.map((w) => (
            <span key={w.id} ref={w.id === spaceId ? shown : undefined} className={`space-tab ${w.id === spaceId ? "on" : ""}`}>
              <button aria-current={w.id === spaceId} onClick={() => setCurrent(w.id)} onDoubleClick={() => { setCurrent(w.id); setAsking({ what: "rename" }); }}>{w.name}</button>
              {w.id === spaceId && <button className="more" aria-label={t("wSpaceMenu")} title={t("wSpaceMenu")} onClick={(e) => setMenu({ what: "space", at: e.currentTarget })}><MoreHorizontal size={14} /></button>}
            </span>
          ))}</div>
          <button className="icon-btn" onClick={() => setAsking({ what: "create" })} aria-label={t("wNewSpace")} title={t("wNewSpace")}><Plus size={15} /></button>
        </nav>
        <span className="grow" />
        <button className="btn small primary" onClick={(e) => setMenu({ what: "add", at: e.currentTarget })}><Plus size={14} /> {t("wModule")}</button>
        <nav className="tabs">{tabs}</nav>
      </header>
      <ErrorLine error={error} />
      {space && (
        <Canvas key={space.id} ref={canvas} viewKey={`hubkeep.view.${space.id}`} modules={space.modules}
          onRect={(id, r) => api.updateModule(id, r).catch((e) => { fail(e); throw e; })}
          onFront={(id) => void api.updateModule(id, { front: true }).catch(fail)}
          onMenu={setContext}
          header={(m) => {
            const i = m.kind === "chat" && m.config.conversation_id ? info[m.id] : undefined;
            const label = m.title || i?.title || moduleLabel(m, t);
            return {
              label, className: i ? `is-${i.state}` : "",
              content: (
                <>
                  {MODULE_ICON[m.kind]}<b title={label}>{label}</b>
                  {i && i.state !== "idle" && <small className={`chat-state ${i.state}`}>{t(({ working: "working", waiting: "waitingForYou" } as Record<string, Key>)[i.state] ?? "cProblem")}</small>}
                  <span className="grow" />
                  <button className="icon-btn" aria-label={t("wRename")} title={t("wRename")} onClick={() => setAsking({ what: "title", m })}><Pencil size={13} /></button>
                  <button className="icon-btn" aria-label={t("wRemove")} title={t("wRemove")} onClick={() => remove([m])}><X size={15} /></button>
                </>
              ),
            };
          }}
          body={(m, zoomed) => <ModuleBody m={m} project={project} settings={settings} agents={agents} zoomed={zoomed} go={go} set={(c) => update(m.id, c)} onInfo={onInfo} onFocus={focus} />}
          empty={<><LayoutTemplate size={30} /><p>{t("wEmpty")}</p></>}
          picked={(ids, clear) => (
            <>
              {ids.length > 0 && <span>{t("selected", { n: ids.length })}</span>}
              <button className="btn small" onClick={() => frameSelection(clear)}><Frame size={13} /> {t(ids.length ? "sMake" : "sHere")}</button>
              {ids.length > 0 && <button className="icon-btn danger" aria-label={t("wRemove")} title={t("wRemove")} onClick={() => remove(space.modules.filter((m) => ids.includes(m.id)))}><Trash2 size={14} /></button>}
              <button className="icon-btn" aria-label={t("cancel")} title={t("cancel")} onClick={clear}><X size={15} /></button>
            </>
          )}
          scenes={(on) => (
            <SceneBar scenes={inOrder(space.modules)} on={on} name={(m) => moduleLabel(m, t)} onGo={focus} onNew={(at) => setMenu({ what: "scene", at })}
              onOrder={(ids) => void Promise.all(ids.map((id, order) => api.updateModule(id, { config: { order } }))).then(reload, fail)} />
          )}>
          <Orchestrator project={project.id} path={project.path} agents={agents} go={go} />
        </Canvas>
      )}

      {context && space && (
        <CanvasMenu key={`${context.x},${context.y}`} at={context} modules={space.modules} kinds={ADD} canvas={canvas} onClose={closeContext}
          add={(kind, config) => add(kind, config, context.world)} duplicate={(m) => duplicate(m, context.world)}
          rename={(m) => setAsking({ what: "title", m })} remove={remove} frame={() => frameSelection()}
          dashboard={() => drawScene(dashboard(t))} blank={() => drawScene()}
          renameSpace={() => setAsking({ what: "rename" })} saveTemplate={() => setAsking({ what: "template" })} newSpace={() => setAsking({ what: "create" })} />
      )}
      {menu?.what === "add" && (
        <Popover anchor={menu.at} onClose={close} width={250}>
          {ADD.map((k) => <button key={k} className="menu-item" onClick={() => { close(); add(k); }}>{MODULE_ICON[k]} {t(`w_${k}` as Key)}</button>)}
          <p className="menu-title">{t("w_terminal")}</p>
          {AGENT_IDS.map((a) => <button key={a} className="menu-item" onClick={() => { close(); add("terminal", { program: a }); }}><AgentMark agent={a} size={15} /> {AGENTS[a].name}</button>)}
          <button className="menu-item" onClick={() => { close(); add("terminal", { program: "shell" }); }}><Terminal size={15} /> {t("wShell")}</button>
          <p className="menu-title">{t("wAskOrchestrator")}</p>
        </Popover>
      )}
      {menu?.what === "scene" && (
        <Popover anchor={menu.at} onClose={close} width={240}>
          <button className="menu-item" onClick={() => { close(); drawScene(dashboard(t)); }}><LayoutDashboard size={15} /> {t("sDashboard")}</button>
          <button className="menu-item" onClick={() => { close(); drawScene(); }}><Frame size={15} /> {t("sBlank")}</button>
          <button className="menu-item" disabled={!canvas.current?.selection()} onClick={() => { close(); frameSelection(); }}><Copy size={15} /> {t("sFromSelection")}</button>
          <p className="menu-title">{t("sAsk")}</p>
        </Popover>
      )}
      {menu?.what === "space" && space && (
        <Popover anchor={menu.at} onClose={close} width={230}>
          <button className="menu-item" onClick={() => { close(); setAsking({ what: "rename" }); }}><Pencil size={14} /> {t("wRename")}</button>
          <button className="menu-item" onClick={() => { close(); setAsking({ what: "template" }); }}><Copy size={14} /> {t("wSaveTemplate")}</button>
          <button className="menu-item danger" disabled={data!.length === 1} onClick={async () => { close(); if (await ask(t("wConfirmSpace", { w: space.name }))) api.deleteWorkspace(space.id).then(reload, fail); }}><Trash2 size={14} /> {t("delete")}</button>
        </Popover>
      )}
      {asking?.what === "create" && <NewSpace onClose={() => setAsking(null)} onCreate={async (name, template) => { setCurrent(await api.createWorkspace(project.id, name, template)); reload(); }} />}
      {asking && asking.what !== "create" && space && (
        <Ask title={t(asking.what === "template" ? "wSaveTemplate" : asking.what === "scene" ? "sNew" : "wRename")} hint={asking.what === "template" ? t("wTemplateHint") : undefined}
          value={asking.what === "title" ? asking.m!.title : asking.what === "rename" ? space.name : ""} optional={asking.what === "title"} onClose={() => setAsking(null)}
          onSave={async (name) => {
            if (asking.what === "title") await api.updateModule(asking.m!.id, { title: name });
            else if (asking.what === "scene") await addScene([{ kind: "scene", title: name }], asking.zone!);
            else if (asking.what === "rename") await api.renameWorkspace(space.id, name);
            else { await api.saveTemplate(space.id, name); toast(t("wTemplateSaved")); }
            reload();
          }} />
      )}
    </div>
  );
}

function Ask({ title, hint, value, optional, onSave, onClose }: { title: string; hint?: string; value: string; optional?: boolean; onSave: (v: string) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const [v, setV] = useState(value);
  const { busy, error, run } = useAction();
  const save = () => (optional || v.trim()) && run(async () => { await onSave(v.trim()); onClose(); });
  return (
    <Modal small title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t("cancel")}</button><button className="btn primary" disabled={busy || (!optional && !v.trim())} onClick={save}>{t("save")}</button></>}>
      <label className="field"><span>{t("name")}</span><input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} /></label>
      {hint && <p className="muted small">{hint}</p>}
      <ErrorLine error={error} />
    </Modal>
  );
}

function NewSpace({ onCreate, onClose }: { onCreate: (name: string, template: number | null) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const templates = useLive(api.listTemplates);
  const [name, setName] = useState("");
  const [from, setFrom] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const chosen = templates.data?.find((x) => x.id === from);
  const label = name.trim() || chosen?.name || "";
  const create = () => label && run(async () => { await onCreate(label, from); onClose(); });
  return (
    <Modal small title={t("wNewSpace")} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t("cancel")}</button><button className="btn primary" disabled={busy || !label} onClick={create}>{t("create")}</button></>}>
      <label className="field"><span>{t("name")}</span><input autoFocus value={name} placeholder={chosen?.name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} /></label>
      <div className="template-list" role="radiogroup" aria-label={t("wTemplates")}>
        <button role="radio" aria-checked={from === null} className={from === null ? "on" : ""} onClick={() => setFrom(null)}><b>{t("wBlank")}</b></button>
        {templates.data?.map((x) => (
          <div key={x.id} className="row">
            <button role="radio" aria-checked={from === x.id} className={from === x.id ? "on" : ""} onClick={() => setFrom(x.id)}><b>{x.name}</b><small className="muted">{t("wModules", { n: x.modules })}</small></button>
            <button className={`icon-btn ${x.is_default ? "on" : ""}`} aria-pressed={!!x.is_default} title={t("wDefaultTemplate")} aria-label={t("wDefaultTemplate")} onClick={() => run(async () => { await api.defaultTemplate(x.is_default ? null : x.id); templates.reload(); })}><Star size={15} fill={x.is_default ? "currentColor" : "none"} /></button>
            <button className="icon-btn danger" title={t("delete")} aria-label={t("delete")} onClick={async () => (await ask(t("confirmDelete"))) && run(async () => { await api.deleteTemplate(x.id); if (from === x.id) setFrom(null); templates.reload(); })}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      {!!templates.data?.length && <p className="muted small">{t("wDefaultHint")}</p>}
      <ErrorLine error={error ?? templates.error} />
    </Modal>
  );
}
