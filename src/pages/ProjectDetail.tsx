import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, BookOpen, FolderGit2, FolderOpen, Inbox, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { Board } from "../components/Backlog";
import { ChatPanel } from "../components/Chat";
import { SessionCard } from "../components/Sessions";
import type { Page } from "../components/Shell";
import { Empty, ErrorLine, Modal, Spinner } from "../components/ui";
import { api, type Project } from "../lib/api";
import { dateTime } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { HealthLine } from "./Projects";

const TABS = ["overview", "backlog", "sessions", "assistant", "events"] as const;

export function ProjectDetail({ id, tab, go, dormantDays }: { id: number; tab?: string; go: (p: Page) => void; dormantDays: number }) {
  const t = useT();
  const lang = useLang();
  const { data, error } = useLive(() => api.getProject(id), [id]);
  const current = (TABS as readonly string[]).includes(tab ?? "") ? tab! : "overview";
  const [editing, setEditing] = useState(false);
  const triage = useAction();

  if (!data) return <div className="page"><ErrorLine error={error} /></div>;
  const p = data.project;
  const setTab = (tb: string) => go({ name: "project", projectId: id, tab: tb });

  return (
    <div className="page">
      <header className="page-head">
        <div className="row gap">
          <button className="icon-btn" onClick={() => go({ name: "projects" })} aria-label="back"><ArrowLeft size={18} /></button>
          <div>
            <h1>{p.name}</h1>
            <span className="muted small mono">{p.path}</span>
          </div>
        </div>
        <div className="row gap">
          <select value={p.status} onChange={(e) => api.updateProject(id, { status: e.target.value as Project["status"] })}>
            {["active", "paused", "archived"].map((s) => <option key={s} value={s}>{t(s as Key)}</option>)}
          </select>
          <button className="btn ghost" onClick={() => openPath(p.win_path)}><FolderOpen size={15} /> {t("openFolder")}</button>
          {p.repo_url && <button className="btn ghost" onClick={() => openUrl(p.repo_url!)}><FolderGit2 size={15} /> {t("repository")}</button>}
          {p.lidspace_url && <button className="btn ghost" onClick={() => openUrl(p.lidspace_url!)}><BookOpen size={15} /> {t("lidspace")}</button>}
          <button className="icon-btn" onClick={() => setEditing(true)} aria-label={t("edit")}><Pencil size={16} /></button>
        </div>
      </header>
      <nav className="tabs">
        {TABS.map((tb) => (
          <button key={tb} className={current === tb ? "on" : ""} onClick={() => setTab(tb)}>{t(tb as Key)}</button>
        ))}
      </nav>

      {current === "overview" && (
        <div className="dash-grid">
          <section className="panel">
            <h2>{t("description")}</h2>
            <p className={p.description ? "" : "muted"}>{p.description || "—"}</p>
            <HealthLine p={p} dormantDays={dormantDays} />
            {p.health?.open_prs?.map((pr) => (
              <button key={pr.number} className="link block" onClick={() => openUrl(pr.url)}>#{pr.number} {pr.title}</button>
            ))}
          </section>
          <section className="panel">
            <div className="section-head">
              <h2><Inbox size={16} /> {t("inbox")}</h2>
              <button className="btn small" disabled={triage.busy} onClick={() => triage.run(() => api.triageInbox(id))}>
                {triage.busy && <Spinner />} {t("triage")}
              </button>
            </div>
            <ErrorLine error={triage.error} />
            <Board projectId={id} columns={["inbox"]} />
          </section>
          <section className="panel span-3">
            <h2>{t("sessions")}</h2>
            {data.sessions.length === 0 ? <p className="muted">{t("noSessions")}</p> : (
              <div className="cards">{data.sessions.slice(0, 6).map((s) => <SessionCard key={s.id} s={s} full />)}</div>
            )}
          </section>
        </div>
      )}
      {current === "backlog" && <Board projectId={id} columns={["inbox", "todo", "doing", "done"]} />}
      {current === "sessions" &&
        (data.sessions.length === 0 ? <Empty>{t("noSessions")}</Empty> : (
          <div className="cards">{data.sessions.map((s) => <SessionCard key={s.id} s={s} full />)}</div>
        ))}
      {current === "assistant" && <ChatPanel projectId={id} />}
      {current === "events" && (
        <table className="table">
          <tbody>
            {data.events.map((e) => (
              <tr key={e.id}>
                <td className="nowrap muted small">{dateTime(e.at, lang)}</td>
                <td><span className="chip">{e.kind}</span></td>
                <td>{e.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && <EditProject p={p} onClose={() => setEditing(false)} onDeleted={() => go({ name: "projects" })} />}
    </div>
  );
}

function EditProject({ p, onClose, onDeleted }: { p: Project; onClose: () => void; onDeleted: () => void }) {
  const t = useT();
  const [d, setD] = useState({ name: p.name, description: p.description ?? "", repo_url: p.repo_url ?? "", lidspace_url: p.lidspace_url ?? "" });
  const { busy, error, run } = useAction();
  return (
    <Modal
      title={t("edit")}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost danger" onClick={() => confirm(t("confirmDelete")) && run(async () => { await api.deleteProject(p.id); onDeleted(); })}>
            <Trash2 size={15} /> {t("delete")}
          </button>
          <div className="grow" />
          <button className="btn" onClick={onClose}>{t("cancel")}</button>
          <button className="btn primary" disabled={busy || !d.name.trim()} onClick={() => run(async () => { await api.updateProject(p.id, d); onClose(); })}>{t("save")}</button>
        </>
      }
    >
      <label className="field"><span>{t("name")}</span><input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <label className="field"><span>{t("description")}</span><textarea rows={3} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <label className="field"><span>{t("repository")}</span><input value={d.repo_url} placeholder="https://github.com/…" onChange={(e) => setD({ ...d, repo_url: e.target.value })} /></label>
      <label className="field"><span>{t("lidspace")}</span><input value={d.lidspace_url} placeholder="https://…" onChange={(e) => setD({ ...d, lidspace_url: e.target.value })} /></label>
      <ErrorLine error={error} />
    </Modal>
  );
}
