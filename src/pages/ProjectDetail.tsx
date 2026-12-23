import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, BookOpen, CircleDot, FolderGit2, FolderOpen, GitCommit, GitPullRequest, ImagePlus, Inbox, ListTodo, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Board, Issues } from "../components/Backlog";
import { EventsView } from "../components/Events";
import { RichMarkdown } from "../components/Readme";
import { ask, Select } from "../components/controls";
import { ProjectServers } from "../components/Servers";
import { SessionCard } from "../components/Sessions";
import type { Page } from "../components/Shell";
import { Skills } from "../components/Skills";
import { Empty, ErrorLine, Modal, ProjectLogo, projectHue, Spinner } from "../components/ui";
import { api, toUploads, type Project, type Settings } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { HealthLine } from "./Projects";
import { WorkspacePage } from "./Workspace";

const TABS = ["canvas", "overview", "backlog", "sessions", "tools", "events"] as const;
/** A project opens on its workspace. */
export const isCanvas = (tab?: string) => !(TABS as readonly string[]).includes(tab ?? "") || tab === "canvas";

export function ProjectDetail({ id, page, go, settings }: { id: number; page: Page; go: (p: Page) => void; settings: Settings }) {
  const t = useT();
  const lang = useLang();
  const { data, error } = useLive(() => api.getProject(id), [id]);
  const current = isCanvas(page.tab) ? "canvas" : page.tab!;
  const [editing, setEditing] = useState(false);
  const triage = useAction();
  const [readme, setReadme] = useState<{ text: string | null } | null>(null); // null = loading
  useEffect(() => {
    setReadme(null);
    api.projectReadme(id).then((text) => setReadme({ text }), () => setReadme({ text: null }));
  }, [id]);

  if (!data) return <div className="page"><ErrorLine error={error} /></div>;
  const p = data.project;
  const setTab = (tb: string) => go({ name: "project", projectId: id, tab: tb });
  const tabs = TABS.map((tb) => (
    <button key={tb} className={current === tb ? "on" : ""} onClick={() => setTab(tb)}>{t(tb as Key)}</button>
  ));
  if (current === "canvas") return <WorkspacePage key={id} project={p} page={page} go={go} settings={settings} tabs={tabs} />;

  return (
    <div className="page">
      <header className="page-head project-hero" style={{ "--h": projectHue(p.name, p.color) } as React.CSSProperties}>
        <div className="row gap">
          <button className="icon-btn" onClick={() => go({ name: "projects" })} aria-label="back"><ArrowLeft size={18} /></button>
          <ProjectLogo name={p.name} size={56} project={p} />
          <div className="ph-text">
            <h1>{p.name}</h1>
            {(p.description || p.health?.readme) && <p className="ph-desc">{p.description || p.health?.readme}</p>}
            <span className="muted small mono">{p.path}</span>
          </div>
        </div>
        <div className="row gap">
          <Select value={p.status} label={t("status")} options={(["active", "paused", "archived"] as const).map((s) => ({ value: s, label: t(s) }))} onChange={(status) => api.updateProject(id, { status })} />
          <button className="btn ghost" onClick={() => openPath(p.win_path)}><FolderOpen size={15} /> {t("openFolder")}</button>
          {p.repo_url && <button className="btn ghost" onClick={() => openUrl(p.repo_url!)}><FolderGit2 size={15} /> {t("repository")}</button>}
          {p.lidspace_url && <button className="btn ghost" onClick={() => openUrl(p.lidspace_url!)}><BookOpen size={15} /> {t("lidspace")}</button>}
          <button className="icon-btn" onClick={() => setEditing(true)} aria-label={t("edit")}><Pencil size={16} /></button>
        </div>
      </header>
      <nav className="tabs">{tabs}</nav>

      {current === "overview" && (
        <>
        <div className="tiles four">
          {[
            { label: t("openItems"), value: data.project.open_items, icon: <ListTodo size={18} />, tab: "backlog" },
            { label: t("inbox"), value: data.project.inbox, icon: <Inbox size={18} />, tab: "backlog" },
            { label: t("sessions"), value: data.sessions.length, icon: <CircleDot size={18} />, tab: "sessions" },
            { label: t("lastCommit"), value: timeAgo(p.health?.last_commit_at, lang), icon: <GitCommit size={18} />, small: true },
          ].map((tile) => (
            <button key={tile.label} className="tile" disabled={!tile.tab} onClick={() => tile.tab && setTab(tile.tab)}>
              <span className="tile-label">{tile.icon} {tile.label}</span>
              <span className={`tile-value ${tile.small ? "small-value" : ""}`}>{tile.value}</span>
            </button>
          ))}
        </div>
        <div className="overview">
          <section className="panel readme-panel">
            <h2 className="readme-head"><BookOpen size={16} /> README.md</h2>
            {readme === null ? <Spinner /> : readme.text ? <RichMarkdown text={readme.text} projectId={id} /> : (
              <Empty icon={<BookOpen size={26} />}>{t("noReadme")}</Empty>
            )}
          </section>
          <aside className="overview-side">
            <section className="panel about">
              <h2>{t("about")}</h2>
              <p className={p.description || p.health?.readme ? "" : "muted"}>{p.description || p.health?.readme || t("noDescription")}</p>
              <ul className="about-links">
                {p.repo_url && <li><button className="link" onClick={() => openUrl(p.repo_url!)}><FolderGit2 size={14} /> {p.repo_url.replace(/^https?:\/\//, "")}</button></li>}
                {p.lidspace_url && <li><button className="link" onClick={() => openUrl(p.lidspace_url!)}><BookOpen size={14} /> {t("lidspace")}</button></li>}
                <li><button className="link" onClick={() => openPath(p.win_path)}><FolderOpen size={14} /> <span className="mono small">{p.path}</span></button></li>
              </ul>
              <HealthLine p={p} dormantDays={settings.dormant_days} />
              {!!p.health?.open_prs?.length && (
                <div className="about-prs">
                  {p.health.open_prs.map((pr) => (
                    <button key={pr.number} className="link block" onClick={() => openUrl(pr.url)}><GitPullRequest size={13} /> #{pr.number} {pr.title}</button>
                  ))}
                </div>
              )}
            </section>
            <section className="panel">
              <div className="section-head">
                <h2><Inbox size={16} /> {t("inbox")}</h2>
                <button className="btn small" disabled={triage.busy} onClick={() => triage.run(async () => { if (await api.triageInbox(id)) go({ name: "assistant" }); })}>
                  {triage.busy && <Spinner />} {t("triage")}
                </button>
              </div>
              <ErrorLine error={triage.error} />
              <Board projectId={id} columns={["inbox"]} />
            </section>
            <section className="panel">
              <div className="section-head">
                <h2><CircleDot size={16} /> {t("sessions")}</h2>
                {data.sessions.length > 3 && <button className="btn small ghost" onClick={() => setTab("sessions")}>{t("seeAll")}</button>}
              </div>
              {data.sessions.length === 0 ? <p className="muted">{t("noSessions")}</p> : (
                <div className="cards one">{data.sessions.slice(0, 3).map((s) => <SessionCard key={s.id} s={s} />)}</div>
              )}
            </section>
          </aside>
        </div>
        </>
      )}
      {current === "backlog" && <Issues projectId={id} />}
      {current === "sessions" &&
        (data.sessions.length === 0 ? <Empty>{t("noSessions")}</Empty> : (
          <div className="cards">{data.sessions.map((s) => <SessionCard key={s.id} s={s} full />)}</div>
        ))}
      {current === "tools" && <><ProjectServers projectId={id} /><Skills projectId={id} /></>}
      {current === "events" && <EventsView projectId={id} />}
      {editing && <EditProject p={p} onClose={() => setEditing(false)} onDeleted={() => go({ name: "projects" })} />}
    </div>
  );
}

function EditProject({ p, onClose, onDeleted }: { p: Project; onClose: () => void; onDeleted: () => void }) {
  const t = useT();
  const [d, setD] = useState({ name: p.name, description: p.description ?? "", repo_url: p.repo_url ?? "", lidspace_url: p.lidspace_url ?? "", color: p.color ?? "" });
  const { busy, error, run } = useAction();
  const live = useLive(() => api.getProject(p.id), [p.id]); // the logo changes right away, before Save
  const shown = { ...(live.data?.project ?? p), color: d.color || null };
  return (
    <Modal
      title={t("edit")}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost danger" onClick={async () => (await ask(t("confirmRemoveProject", { p: p.name }))) && run(async () => { await api.deleteProject(p.id); onDeleted(); })}>
            <Trash2 size={15} /> {t("delete")}
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose}>{t("cancel")}</button>
          <button className="btn primary" disabled={busy || !d.name.trim()} onClick={() => run(async () => { await api.updateProject(p.id, d); onClose(); })}>{t("save")}</button>
        </>
      }
    >
      <div className="field">
        <span>{t("logo")}</span>
        <div className="row gap">
          <ProjectLogo name={d.name || p.name} size={48} project={shown} />
          <label className="btn small">
            <ImagePlus size={14} /> {t("chooseImage")}
            <input type="file" hidden accept=".png,.jpg,.jpeg,.webp,.svg,.ico" onChange={(e) => { const f = e.target.files?.[0]; if (f) run(async () => { const [u] = await toUploads([f]); await api.setProjectLogo(p.id, u); }); e.target.value = ""; }} />
          </label>
          {shown.logo_path && <button type="button" className="btn small ghost" onClick={() => run(() => api.setProjectLogo(p.id, null))}><X size={14} /> {t("removeLogo")}</button>}
          <span className="grow" />
          <input type="color" value={d.color || "#7c5cff"} onChange={(e) => setD({ ...d, color: e.target.value })} aria-label={t("projectColor")} title={t("projectColor")} />
          {d.color && <button type="button" className="icon-btn" onClick={() => setD({ ...d, color: "" })} aria-label={t("clear")}><X size={14} /></button>}
        </div>
        <p className="muted small">{t("logoHint")}</p>
      </div>
      <label className="field"><span>{t("name")}</span><input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <label className="field"><span>{t("description")}</span><textarea rows={3} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <label className="field"><span>{t("repository")}</span><input value={d.repo_url} placeholder="https://github.com/…" onChange={(e) => setD({ ...d, repo_url: e.target.value })} /></label>
      <label className="field"><span>{t("lidspace")}</span><input value={d.lidspace_url} placeholder="https://…" onChange={(e) => setD({ ...d, lidspace_url: e.target.value })} /></label>
      <ErrorLine error={error} />
    </Modal>
  );
}
