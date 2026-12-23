import { AlertTriangle, Bot, CircleDot, Download, FolderPlus, GitCommit, GitPullRequest, Inbox, ListTodo, Moon, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { ask, Popover } from "../components/controls";
import type { Page } from "../components/Shell";
import { Empty, ErrorLine, Modal, ProjectLogo, projectHue, Spinner } from "../components/ui";
import { api, type Project } from "../lib/api";
import { daysSince, timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";

export function HealthLine({ p, dormantDays }: { p: Project; dormantDays: number }) {
  const t = useT();
  const lang = useLang();
  const h = p.health;
  if (!h) return null;
  if (h.missing) return <span className="badge warn"><AlertTriangle size={12} /> {t("missing")}</span>;
  return (
    <div className="health">
      {h.last_commit_at && (
        <span title={h.last_commit_msg}><GitCommit size={13} /> {timeAgo(h.last_commit_at, lang)}</span>
      )}
      {!!h.dirty && <span>{h.dirty} {t("uncommitted")}</span>}
      {!!h.open_prs?.length && <span><GitPullRequest size={13} /> {h.open_prs.length} {t("openPrs")}</span>}
      {daysSince(h.last_commit_at) > dormantDays && p.status === "active" && <span className="badge muted-badge"><Moon size={12} /> {t("dormant")}</span>}
    </div>
  );
}

export function Projects({ go, dormantDays }: { go: (p: Page) => void; dormantDays: number }) {
  const t = useT();
  const lang = useLang();
  const { data, error } = useLive(api.listProjects);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("active");
  const [creating, setCreating] = useState(false);
  const action = useAction();
  const [info, setInfo] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ p: Project; anchor: HTMLElement } | null>(null);
  const remove = async (p: Project) => {
    setMenu(null);
    if (await ask(t("confirmRemoveProject", { p: p.name }))) await action.run(() => api.deleteProject(p.id));
  };

  const list = (data ?? []).filter((p) => (status === "all" || p.status === status) && (p.name + p.path).toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("projects")}</h1>
        <div className="row gap">
          <button className="btn ghost" disabled={action.busy} onClick={() => action.run(api.refreshHealth)}>
            {action.busy ? <Spinner /> : <RefreshCw size={15} />} {t("refreshHealth")}
          </button>
          <button className="btn" onClick={() => action.run(async () => setInfo(`+${await api.importProjects()}`))}>
            <Download size={15} /> {t("importProjects")}
          </button>
          <button className="btn primary" onClick={() => setCreating(true)}>
            <FolderPlus size={15} /> {t("newProject")}
          </button>
        </div>
      </header>
      <div className="toolbar">
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="segmented">
          {["active", "paused", "archived", "all"].map((s) => (
            <button key={s} className={status === s ? "on" : ""} onClick={() => setStatus(s)}>{t(s as Key)}</button>
          ))}
        </div>
        {info && <span className="muted">{info}</span>}
      </div>
      <ErrorLine error={error ?? action.error} />
      {list.length === 0 ? (
        <Empty icon={<FolderPlus size={28} />}>{t("noProjects")}</Empty>
      ) : (
        <div className="project-grid">
          {list.map((p) => (
            <div key={p.id} className="project-slot">
            <button className="project-card" style={{ "--h": projectHue(p.name, p.color) } as React.CSSProperties} onClick={() => go({ name: "project", projectId: p.id })}>
              <div className="pc-head">
                <ProjectLogo name={p.name} project={p} />
                <div className="pc-title">
                  <strong className="project-name">{p.name}</strong>
                  <span className="muted small mono clamp" title={p.path}>{p.path.split("/").slice(-2).join("/")}</span>
                </div>
                {p.active_sessions > 0 && <span className="badge state-working"><Bot size={12} /> {p.active_sessions}</span>}
              </div>
              <p className={`pc-desc ${p.description || p.health?.readme ? "" : "muted"}`}>{p.description || p.health?.readme || t("noDescription")}</p>
              <div className="pc-stats">
                <span title={t("openItems")}><ListTodo size={14} /> <b>{p.open_items}</b></span>
                <span title={t("inbox")} className={p.inbox > 0 ? "hot" : ""}><Inbox size={14} /> <b>{p.inbox}</b></span>
                <span title={t("sessions")}><CircleDot size={14} /> <b>{p.total_sessions}</b></span>
                <span className="grow" />
                <span className="muted">{timeAgo(p.last_activity, lang)}</span>
              </div>
              <HealthLine p={p} dormantDays={dormantDays} />
            </button>
            <button className="icon-btn card-more" aria-label={`${t("projectMenu")} · ${p.name}`} aria-haspopup="menu" aria-expanded={menu?.p.id === p.id}
              onClick={(e) => setMenu(menu?.p.id === p.id ? null : { p, anchor: e.currentTarget })}><MoreHorizontal size={16} /></button>
            </div>
          ))}
        </div>
      )}
      {menu && (
        <Popover anchor={menu.anchor} width={170} onClose={() => setMenu(null)}>
          <div role="menu" onKeyDown={(e) => { if (e.key === "Escape") { menu.anchor.focus(); setMenu(null); } }}>
            <button role="menuitem" autoFocus className="menu-item danger" onClick={() => remove(menu.p)}><Trash2 size={14} /> {t("delete")}</button>
          </div>
        </Popover>
      )}
      {creating && <NewProject onClose={() => setCreating(false)} onCreated={(id) => go({ name: "project", projectId: id })} />}
    </div>
  );
}

function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal
      title={t("newProject")}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{t("cancel")}</button>
          <button className="btn primary" disabled={busy || !name.trim() || !path.trim()} onClick={async () => { const id = await run(() => api.createProject(name, path)); if (id) onCreated(id); }}>
            {t("create")}
          </button>
        </>
      }
    >
      <label className="field"><span>{t("name")}</span><input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field"><span>{t("path")}</span><input className="mono" placeholder="/home/you/ProjectDev/App" value={path} onChange={(e) => setPath(e.target.value)} /></label>
      <ErrorLine error={error} />
    </Modal>
  );
}
