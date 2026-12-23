import { AlertTriangle, ArrowLeft, Copy, FileText, Globe, Pencil, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AgentMark } from "../lib/agents";
import { api, type AgentId, type Project, type Skill, type SkillAt, type SkillList, type SkillPlace } from "../lib/api";
import { useAction } from "../lib/hooks";
import { useT, type Key } from "../lib/i18n";
import { toolError } from "../lib/toolError";
import { Select, toast } from "./controls";
import { RichMarkdown } from "./Readme";
import { Empty, ErrorLine, Modal, ProjectLogo, Spinner } from "./ui";

const GLOBAL = ["wsl", "windows"];
const EVERYWHERE = "global"; // both systems at once
const same = (a: SkillAt, b: SkillAt) => a.owner === b.owner && a.dir === b.dir;
const idOf = (a: SkillAt) => `${a.owner}|${a.dir}`;
/** The header is shown as a title and a description, not as text. */
const bodyOf = (text: string) => text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

/** Where a skill lives: everywhere on one system, or in a project. */
function Owner({ id, projects, size = 18 }: { id: string; projects: Project[]; size?: number }) {
  const t = useT();
  if (id === EVERYWHERE) return <span className="owner"><Globe size={size - 3} /> {t("skEverywhere")}</span>;
  if (GLOBAL.includes(id)) return <span className="owner"><Globe size={size - 3} /> {t("skEverywhere")} · {id === "wsl" ? "WSL" : "Windows"}</span>;
  const p = projects.find((x) => String(x.id) === id);
  return <span className="owner"><ProjectLogo name={p?.name ?? "?"} size={size} project={p} /> {p?.name ?? id}</span>;
}

const ownersOf = (s: Skill) => [...new Set(s.places.map((p) => p.at.owner))];

/** The skills of one project. */
export function Skills({ projectId }: { projectId: number }) {
  const t = useT();
  const [list, setList] = useState<SkillList | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "drift">("all");
  const [open, setOpen] = useState<SkillAt | null>(null);
  const [creating, setCreating] = useState(false);
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => {
    const [l, p] = await Promise.all([api.listSkills(), api.listProjects()]);
    setProjects(p);
    setList(l);
  }), [run]);
  useEffect(() => { load(); }, [load]);

  const mine = (list?.skills ?? []).filter((s) => ownersOf(s).includes(String(projectId)));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = mine.filter((s) => (show === "all" || s.drift) && words.every((w) => `${s.name} ${s.description}`.toLowerCase().includes(w)));
  const drifts = mine.filter((s) => s.drift).length;
  const current = open && list?.skills.find((s) => s.name === open.name && s.places.some((p) => same(p.at, open)));

  return (
    <>
      <div className="toolbar">
        <input className="search" placeholder={t("search")} aria-label={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segmented" role="group" aria-label={t("skShow")}>
          {(["all", "drift"] as const).map((s) => (
            <button key={s} className={show === s ? "on" : ""} aria-pressed={show === s} onClick={() => setShow(s)}>
              {t(s === "all" ? "all" : "skDrifts")}{s === "drift" && drifts > 0 && <b className="drift-count">{drifts}</b>}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button className="icon-btn" disabled={busy} onClick={load} aria-label={t("skRefresh")} title={t("skRefresh")}>{busy ? <Spinner /> : <RefreshCw size={16} />}</button>
        <button className="btn primary" disabled={!list} onClick={() => setCreating(true)}><Plus size={15} /> {t("skNew")}</button>
      </div>
      <ErrorLine error={error} />
      {!list ? busy && <Spinner /> : shown.length === 0 ? <Empty icon={<Sparkles size={28} />}>{t(mine.length ? "skNoMatch" : "skNone")}</Empty> : (
        <div className="skill-grid">
          {shown.map((s) => (
            <button key={idOf(s.places[0].at) + s.name} className="skill-card" onClick={() => setOpen((s.places.find((p) => p.at.owner === String(projectId)) ?? s.places[0]).at)}>
              <span className="skill-top"><strong className="mono">{s.name}</strong>{s.drift && <span className="badge warn"><AlertTriangle size={12} /> {t("skDrift")}</span>}</span>
              <span className="skill-desc">{s.description || t("noDescription")}</span>
              <span className="skill-owners">
                {ownersOf(s).slice(0, 3).map((o) => <Owner key={o} id={o} projects={projects} />)}
                {ownersOf(s).length > 3 && <span className="muted">+{ownersOf(s).length - 3}</span>}
                <span className="grow" />
                {[...new Set(s.places.flatMap((p) => p.agents))].map((a) => <AgentMark key={a} agent={a} size={15} />)}
              </span>
            </button>
          ))}
        </div>
      )}
      {list && current && open && <SkillModal key={current.name} skill={current} start={open} list={list} projects={projects} reload={load} onClose={() => setOpen(null)} />}
      {list && creating && <NewSkill list={list} projects={projects} start={String(projectId)} onClose={() => setCreating(false)} onDone={() => { setCreating(false); load(); }} />}
    </>
  );
}

export function SkillModal({ skill, start, compare, list, projects, reload, onClose }: { skill: Skill; start: SkillAt; compare?: boolean; list: SkillList; projects: Project[]; reload: () => Promise<unknown>; onClose: () => void }) {
  const t = useT();
  const [at, setAt] = useState(start);
  const [view, setView] = useState<"read" | "edit" | "copy" | "compare" | "delete">(compare ? "compare" : "read");
  const [doc, setDoc] = useState<{ text: string; files: string[]; path: string } | null>(null);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]); // owners to copy to, or places to delete
  const [q, setQ] = useState("");
  const { busy, error, run, setError } = useAction();
  const place = skill.places.find((p) => same(p.at, at)) ?? skill.places[0];
  useEffect(() => {
    let live = true;
    setDoc(null);
    api.readSkill(place.at).then((d) => live && setDoc(d), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [idOf(place.at), place.hash, setError]);
  const go = (v: typeof view, p: string[] = []) => { setError(null); setPicked(p); setView(v); };
  const done = async (msg: Key) => { await reload(); toast(t(msg)); go("read"); };
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const sidesOf = (owner: string) => (owner === EVERYWHERE ? list.sides : [owner]);
  const targets = (owner: string) => sidesOf(owner).flatMap((o) => list.dirs.map((dir) => ({ owner: o, dir, name: skill.name })));
  /** What a copy would do there. A namesake may be another skill: look at every one. */
  const stateOf = (owner: string): "none" | "part" | "same" | "differs" => {
    const there = list.skills.filter((s) => s.name === skill.name).flatMap((s) => s.places).filter((p) => sidesOf(owner).includes(p.at.owner) && list.dirs.includes(p.at.dir));
    return !there.length ? "none" : there.some((p) => p.hash !== place.hash) ? "differs" : there.length < targets(owner).length ? "part" : "same";
  };
  const owners = [EVERYWHERE, ...projects.filter((p) => p.status !== "archived" && !p.health?.missing).map((p) => String(p.id))];
  const nameOf = (o: string) => (o === EVERYWHERE ? t("skEverywhere") : projects.find((p) => String(p.id) === o)?.name ?? "");
  const replaces = view === "copy" && picked.some((o) => stateOf(o) === "differs");
  const dirty = view === "edit" && doc !== null && text !== doc.text;
  const close = () => { if (!dirty || confirm(t("skDiscard"))) onClose(); };

  const foot = {
    read: (
      <>
        <button className="btn ghost danger" onClick={() => go("delete", skill.places.length === 1 ? [idOf(place.at)] : [])}><Trash2 size={15} /> {t("delete")}</button>
        <span className="grow" />
        <button className="btn" disabled={!doc} onClick={() => { setText(doc!.text); go("edit"); }}><Pencil size={15} /> {t("edit")}</button>
        <button className="btn primary" onClick={() => go("copy")}><Copy size={15} /> {t("skCopyTo")}</button>
      </>
    ),
    edit: <button className="btn primary" disabled={busy || !dirty} onClick={() => run(async () => { await api.saveSkill(place.at, doc!.text, text); await done("skSaved"); })}>{busy && <Spinner />} {t("save")}</button>,
    copy: <button className={`btn ${replaces ? "danger" : "primary"}`} disabled={busy || !picked.length} onClick={() => run(async () => { await api.copySkill(place.at, picked.flatMap(targets), replaces); await done("skCopied"); })}>{busy && <Spinner />} {t(replaces ? "skCopyReplace" : "skCopyHere", { n: picked.length })}</button>,
    compare: <button className="btn primary" disabled={busy} onClick={() => run(async () => { await api.copySkill(place.at, skill.places.map((p) => p.at), true); await done("skAligned"); })}>{busy && <Spinner />} {t("skKeep")}</button>,
    delete: <button className="btn danger" disabled={busy || !picked.length} onClick={() => run(async () => { await api.deleteSkill(skill.places.filter((p) => picked.includes(idOf(p.at))).map((p) => p.at)); toast(t("skDeleted")); onClose(); await reload(); })}>{busy && <Spinner />} {t("skDeleteHere", { n: picked.length })}</button>,
  }[view];

  return (
    <Modal wide className="skill-modal" onClose={close}
      title={<span className="row gap">{view !== "read" && <button className="icon-btn" onClick={() => (!dirty || confirm(t("skDiscard"))) && go("read")} aria-label={t("skBack")}><ArrowLeft size={17} /></button>}<span className="mono">{skill.name}</span></span>}
      footer={view === "read" ? foot : <><span className="muted small">{view !== "copy" ? t("skBackup") : replaces ? t("skReplaceHint") : t("skCopyHint")}</span><span className="grow" /><button className="btn" onClick={() => (!dirty || confirm(t("skDiscard"))) && go("read")}>{t("cancel")}</button>{foot}</>}>
      {skill.drift && view === "read" && (
        <div className="notice"><AlertTriangle size={16} /> <span className="grow">{t("skDriftText")}</span><button className="btn small" onClick={() => go("compare")}>{t("skCompare")}</button></div>
      )}
      <ErrorLine error={error && toolError(error, t)} />
      {(view === "read" || view === "edit") && (
        <div className="skill-view">
          <div className="skill-doc">
            {!doc ? !error && <Spinner /> : view === "edit" ? <textarea className="mono" autoFocus spellCheck={false} aria-label="SKILL.md" value={text} onChange={(e) => setText(e.target.value)} /> : (
              <>
                <p className="skill-about">{skill.description || t("noDescription")}</p>
                <RichMarkdown text={bodyOf(doc.text)} />
              </>
            )}
          </div>
          <aside className="skill-side">
            <h3>{t("skWhere")}</h3>
            {skill.places.map((p) => <PlaceButton key={idOf(p.at)} p={p} on={p === place} disabled={view === "edit"} projects={projects} onClick={() => setAt(p.at)} />)}
            {doc && <p className="muted small mono skill-path">{doc.path}</p>}
            {view === "edit" && <p className="muted small">{t("skEditHint")}</p>}
            {doc && doc.files.length > 1 && <><h3>{t("skFiles")}</h3><ul className="skill-files">{doc.files.map((f) => <li key={f}><FileText size={13} /> {f}</li>)}</ul></>}
          </aside>
        </div>
      )}
      {view === "copy" && (
        <>
          <p className="muted">{t("skCopyText")}</p>
          <input className="search" autoFocus placeholder={t("search")} aria-label={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="pick-list">
            {owners.filter((o) => nameOf(o).toLowerCase().includes(q.toLowerCase())).map((o) => {
              const state = stateOf(o);
              return (
                <label key={o} className={`place-pick ${state === "same" ? "off" : ""}`}>
                  <input type="checkbox" disabled={state === "same"} checked={picked.includes(o)} onChange={() => toggle(o)} />
                  <Owner id={o} projects={projects} size={22} />
                  <span className="grow" />
                  {state !== "none" && <span className={`badge ${state === "differs" ? "warn" : ""}`}>{t(({ part: "skPart", same: "skSame", differs: "skDiffers" } as const)[state])}</span>}
                </label>
              );
            })}
          </div>
        </>
      )}
      {view === "compare" && <Compare skill={skill} place={place} projects={projects} onPick={setAt} />}
      {view === "delete" && (
        <>
          <p className="muted">{t("skDeleteText")}</p>
          <div className="pick-list">
            {skill.places.map((p) => (
              <label key={idOf(p.at)} className="place-pick">
                <input type="checkbox" checked={picked.includes(idOf(p.at))} onChange={() => toggle(idOf(p.at))} />
                <Owner id={p.at.owner} projects={projects} size={22} /><span className="grow" /><Agents list={p.agents} /><span className="muted small mono">{p.at.dir}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

const Agents = ({ list }: { list: AgentId[] }) => <span className="row gap">{list.map((a) => <AgentMark key={a} agent={a} size={15} />)}</span>;

function PlaceButton({ p, on, disabled, projects, onClick }: { p: SkillPlace; on: boolean; disabled?: boolean; projects: Project[]; onClick: () => void }) {
  return (
    <button className={`skill-place ${on ? "on" : ""}`} aria-pressed={on} disabled={disabled} onClick={onClick}>
      <Owner id={p.at.owner} projects={projects} /><span className="grow" /><Agents list={p.agents} />
    </button>
  );
}

/** One copy of each version, the one to keep chosen, and what the others would gain or lose. */
function Compare({ skill, place, projects, onPick }: { skill: Skill; place: SkillPlace; projects: Project[]; onPick: (a: SkillAt) => void }) {
  const t = useT();
  const versions = [...new Set(skill.places.map((p) => p.hash))].map((h) => skill.places.filter((p) => p.hash === h));
  const others = versions.filter((v) => v[0].hash !== place.hash);
  const [diffs, setDiffs] = useState<{ path: string; diff: string }[][] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setDiffs(null);
    Promise.all(others.map((v) => api.compareSkills(v[0].at, place.at))).then((d) => live && setDiffs(d), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [place.hash, others.map((v) => v[0].hash).join()]);
  return (
    <>
      <p className="muted">{t("skCompareText")}</p>
      <div className="versions" role="radiogroup" aria-label={t("skCompareText")}>
        {versions.map((v, i) => (
          <button key={v[0].hash} role="radio" aria-checked={v[0].hash === place.hash} className={`version ${v[0].hash === place.hash ? "on" : ""}`} onClick={() => onPick(v[0].at)}>
            <b>{t("skVersion", { n: i + 1 })}</b>
            {v.map((p) => <span key={idOf(p.at)} className="row gap"><Owner id={p.at.owner} projects={projects} /> <Agents list={p.agents} /></span>)}
          </button>
        ))}
      </div>
      <ErrorLine error={error} />
      {!diffs ? !error && <Spinner /> : diffs.map((files, i) => others[i] && (
        <section key={others[i][0].hash} className="skill-diff">
          <h3>{t("skWouldChange", { n: versions.indexOf(others[i]) + 1 })}</h3>
          {files.map((f) => (
            <div key={f.path} className="diff">
              <div className="diff-path">{f.path}</div>
              {f.diff ? f.diff.split("\n").map((l, j) => <div key={j} className={l[0] === "+" ? "add" : l[0] === "-" ? "del" : ""}>{l || " "}</div>) : <div className="muted">{t("skBinary")}</div>}
            </div>
          ))}
        </section>
      ))}
    </>
  );
}

export function NewSkill({ list, projects, start, onClose, onDone }: { list: SkillList; projects: Project[]; start: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [owner, setOwner] = useState(start);
  const [d, setD] = useState({ name: "", description: "", body: "" });
  const { busy, error, run } = useAction();
  const owners = [EVERYWHERE, ...projects.filter((p) => p.status !== "archived").map((p) => String(p.id))];
  const dirty = !!(d.name || d.description || d.body);
  return (
    <Modal wide title={t("skNew")} onClose={() => { if (!dirty || confirm(t("skDiscard"))) onClose(); }} footer={
      <>
        <button className="btn" onClick={onClose}>{t("cancel")}</button>
        <button className="btn primary" disabled={busy || !d.name || !d.description.trim()} onClick={() => run(async () => { const [first, ...others] = owner === EVERYWHERE ? list.sides : [owner];
          await api.createSkill(first, d.name, d.description, d.body);
          const at = (o: string) => list.dirs.map((dir) => ({ owner: o, dir, name: d.name }));
          if (others.length) await api.copySkill(at(first)[0], others.flatMap(at), false);
          toast(t("skCreated")); onDone(); })}>{busy && <Spinner />} {t("create")}</button>
      </>
    }>
      <div className="field"><span>{t("skWhere")}</span><Select label={t("skWhere")} value={owner} onChange={setOwner} options={owners.map((o) => ({ value: o, label: <Owner id={o} projects={projects} /> }))} /></div>
      <label className="field"><span>{t("name")}</span><input className="mono" autoFocus maxLength={64} placeholder="run-tests" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value.toLowerCase().replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "") })} /></label>
      <label className="field"><span>{t("description")}</span><textarea rows={3} placeholder={t("skDescHint")} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <label className="field"><span>{t("skBody")}</span><textarea className="mono" rows={12} spellCheck={false} placeholder={"# …\n\n1. …"} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} /></label>
      <ErrorLine error={error && toolError(error, t)} />
    </Modal>
  );
}
