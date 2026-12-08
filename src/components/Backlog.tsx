import { Bot, Bug, CheckSquare, Lightbulb, Paperclip, Play, Plus, StickyNote, Trash2, TrendingUp, Wand2 } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { api, type Item, type Upload } from "../lib/api";
import { useAction, useLive } from "../lib/hooks";
import { useT, type Key } from "../lib/i18n";
import { FileDropZone } from "./Capture";
import { ErrorLine, Markdown, Modal, Spinner } from "./ui";

export const KIND_ICON: Record<Item["kind"], ReactElement> = {
  idea: <Lightbulb size={14} />,
  bug: <Bug size={14} />,
  improvement: <TrendingUp size={14} />,
  task: <CheckSquare size={14} />,
  note: <StickyNote size={14} />,
};
const KINDS: Item["kind"][] = ["idea", "bug", "improvement", "task", "note"];
const PRIORITIES: Item["priority"][] = ["low", "medium", "high"];
const STATUSES: Item["status"][] = ["inbox", "todo", "doing", "done", "wontfix"];

export function ItemCard({ item, onOpen, showProject }: { item: Item; onOpen: () => void; showProject?: boolean }) {
  const t = useT();
  return (
    <button className={`item-card prio-${item.priority}`} onClick={onOpen} draggable onDragStart={(e) => e.dataTransfer.setData("text/item", String(item.id))}>
      <div className="item-top">
        <span className={`kind kind-${item.kind}`}>{KIND_ICON[item.kind]} {t(item.kind)}</span>
        {item.priority === "high" && <span className="prio-tag">{t("high")}</span>}
      </div>
      <div className="item-title">{item.title}</div>
      <div className="item-meta">
        {showProject && item.project_name && <span>{item.project_name}</span>}
        {item.plan && <span><Wand2 size={12} /> {t("plan")}</span>}
        {item.attachments.length > 0 && <span><Paperclip size={12} /> {item.attachments.length}</span>}
        <span className="muted">#{item.id}</span>
      </div>
    </button>
  );
}

function Thumb({ id, name, onDelete }: { id: number; name: string; onDelete: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    api.readAttachment(id).then(setSrc, () => setSrc(null));
  }, [id]);
  return (
    <figure className="thumb">
      {src?.startsWith("data:image") ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={name} /></a> : <span>{name}</span>}
      <button className="icon-btn danger" onClick={onDelete} aria-label="delete"><Trash2 size={14} /></button>
    </figure>
  );
}

export function ItemModal({ item, onClose }: { item: Item; onClose: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState({ title: item.title, body: item.body, kind: item.kind, priority: item.priority, status: item.status, plan: item.plan ?? "" });
  const [editPlan, setEditPlan] = useState(false);
  const [files, setFiles] = useState<Upload[]>([]);
  const { busy, error, run } = useAction();
  const live = useLive(() => api.listItems(item.project_id).then((all) => all.find((i) => i.id === item.id) ?? item), [item.id]);
  const current = live.data ?? item;

  useEffect(() => {
    if (current.plan !== null && !editPlan) setDraft((d) => ({ ...d, plan: current.plan ?? "" }));
  }, [current.plan, editPlan]);

  const save = () =>
    run(async () => {
      await api.tool("update_item", { id: item.id, title: draft.title, body: draft.body, kind: draft.kind, priority: draft.priority, status: draft.status });
      if (draft.plan.trim() && draft.plan !== (current.plan ?? "")) await api.tool("set_plan", { item_id: item.id, plan: draft.plan });
      for (const f of files) await api.addAttachment(item.id, f);
      onClose();
    });

  return (
    <Modal
      wide
      title={<span className="row gap">{KIND_ICON[draft.kind]} #{item.id}</span>}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost danger" onClick={() => confirm(t("confirmDelete")) && run(async () => { await api.deleteItem(item.id); onClose(); })}>
            <Trash2 size={15} /> {t("delete")}
          </button>
          <div className="grow" />
          {item.project_id && (
            <button className="btn" disabled={busy} onClick={() => run(() => api.launchItem(item.id))}>
              <Play size={15} /> {t("launchAgent")}
            </button>
          )}
          <button className="btn primary" disabled={busy || !draft.title.trim()} onClick={save}>
            {busy && <Spinner />} {t("save")}
          </button>
        </>
      }
    >
      <input className="title-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder={t("title")} />
      <div className="row gap wrap">
        <label className="field inline">
          <span>{t("kind")}</span>
          <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Item["kind"] })}>
            {KINDS.map((k) => <option key={k} value={k}>{t(k)}</option>)}
          </select>
        </label>
        <label className="field inline">
          <span>{t("priority")}</span>
          <select value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as Item["priority"] })}>
            {PRIORITIES.map((k) => <option key={k} value={k}>{t(k)}</option>)}
          </select>
        </label>
        <label className="field inline">
          <span>{t("status")}</span>
          <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Item["status"] })}>
            {STATUSES.map((k) => <option key={k} value={k}>{t(k as Key)}</option>)}
          </select>
        </label>
      </div>
      <label className="field">
        <span>{t("details")}</span>
        <textarea rows={6} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
      </label>
      <div className="section-head">
        <h3>{t("plan")}</h3>
        <div className="row gap">
          <button className="btn small ghost" onClick={() => setEditPlan(!editPlan)}>{t("edit")}</button>
          <button className="btn small" disabled={busy} onClick={() => run(() => api.planItem(item.id))}>
            {busy ? <Spinner /> : <Bot size={14} />} {t("generatePlan")}
          </button>
        </div>
      </div>
      {editPlan ? (
        <textarea rows={8} value={draft.plan} onChange={(e) => setDraft({ ...draft, plan: e.target.value })} />
      ) : current.plan ? (
        <div className="plan-box"><Markdown text={current.plan} /></div>
      ) : (
        <p className="muted">{t("noPlan")}</p>
      )}
      <h3>{t("attachments")}</h3>
      {current.attachments.length > 0 && (
        <div className="thumbs">
          {current.attachments.map((a) => (
            <Thumb key={a.id} id={a.id} name={a.file_name} onDelete={() => run(() => api.deleteAttachment(a.id))} />
          ))}
        </div>
      )}
      <FileDropZone files={files} setFiles={setFiles} />
      <ErrorLine error={error} />
    </Modal>
  );
}

/** Kanban board. `projectId` null = items of every project. */
export function Board({ projectId, columns }: { projectId: number | null; columns: Item["status"][] }) {
  const t = useT();
  const { data } = useLive(() => api.listItems(projectId), [projectId]);
  const [open, setOpen] = useState<Item | null>(null);
  const [adding, setAdding] = useState<{ status: Item["status"]; title: string; kind: Item["kind"] } | null>(null);
  const { error, run } = useAction();

  const move = (id: number, status: Item["status"]) => run(() => api.tool("update_item", { id, status }));
  const add = () =>
    adding?.title.trim() &&
    projectId &&
    run(async () => {
      await api.tool("add_item", { project: projectId, kind: adding.kind, title: adding.title, status: adding.status });
      setAdding({ ...adding, title: "" });
    });

  return (
    <>
      <ErrorLine error={error} />
      <div className="board" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(220px, 1fr))` }}>
        {columns.map((status) => {
          const items = (data ?? []).filter((i) => i.status === status);
          return (
            <section
              key={status}
              className="column"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                const id = Number(e.dataTransfer.getData("text/item"));
                if (id) move(id, status);
              }}
            >
              <header>
                <span>{t(status as Key)}</span>
                <span className="count">{items.length}</span>
              </header>
              <div className="column-body">
                {items.map((i) => (
                  <ItemCard key={i.id} item={i} onOpen={() => setOpen(i)} showProject={projectId === null} />
                ))}
                {projectId !== null &&
                  status !== "done" &&
                  status !== "wontfix" &&
                  (adding?.status === status ? (
                    <div className="add-form">
                      <input autoFocus value={adding.title} placeholder={t("title")} onChange={(e) => setAdding({ ...adding, title: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") add(); if (e.key === "Escape") setAdding(null); }} />
                      <div className="row gap">
                        <select value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value as Item["kind"] })}>
                          {KINDS.map((k) => <option key={k} value={k}>{t(k)}</option>)}
                        </select>
                        <button className="btn small primary" onClick={add}>{t("create")}</button>
                      </div>
                    </div>
                  ) : (
                    <button className="add-btn" onClick={() => setAdding({ status, title: "", kind: "task" })}>
                      <Plus size={14} /> {t("addItem")}
                    </button>
                  ))}
              </div>
            </section>
          );
        })}
      </div>
      {open && <ItemModal item={open} onClose={() => setOpen(null)} />}
    </>
  );
}
