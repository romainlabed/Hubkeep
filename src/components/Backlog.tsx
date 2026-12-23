import { Bot, Bug, Hand, MessageSquare, Send, User, CalendarDays, CheckCircle2, CheckSquare, ChevronRight, CircleDot, Eye, CircleSlash, FileText, Lightbulb, Loader2, Paperclip, Play, Plus, StickyNote, Tag, Trash2, TrendingUp, Wand2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { api, type Comment, type Item, type Upload } from "../lib/api";
import { runError } from "../lib/agents";
import { useAction, useLive } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { nav } from "../lib/nav";
import { useLang, useT, type Key } from "../lib/i18n";
import { RichMarkdown } from "./Readme";
import { FileDropZone } from "./Capture";
import { ask, Select } from "./controls";
import { ErrorLine, Modal, projectHue, Spinner } from "./ui";

export const KIND_ICON: Record<Item["kind"], ReactElement> = {
  idea: <Lightbulb size={14} />,
  bug: <Bug size={14} />,
  improvement: <TrendingUp size={14} />,
  task: <CheckSquare size={14} />,
  note: <StickyNote size={14} />,
};
const KINDS: Item["kind"][] = ["idea", "bug", "improvement", "task", "note"];
const PRIORITIES: Item["priority"][] = ["low", "medium", "high"];
const STATUSES: Item["status"][] = ["inbox", "todo", "doing", "review", "done", "wontfix"];
const OPEN: Item["status"][] = ["inbox", "todo", "doing", "review"];

export const STATUS_ICON: Record<Item["status"], ReactElement> = {
  inbox: <FileText size={16} />,
  todo: <CircleDot size={16} />,
  doing: <Loader2 size={16} />,
  review: <Eye size={16} />,
  done: <CheckCircle2 size={16} />,
  wontfix: <CircleSlash size={16} />,
};

// starting points offered on an empty body, per kind
const TEMPLATES: Partial<Record<Item["kind"], [string, string]>> = {
  bug: ["## Steps to reproduce\n1. \n\n## Expected\n\n## Actual\n\n## Notes\n", "## Étapes pour reproduire\n1. \n\n## Attendu\n\n## Obtenu\n\n## Notes\n"],
  idea: ["## Why\n\n## What\n\n## Open questions\n- [ ] ", "## Pourquoi\n\n## Quoi\n\n## Questions ouvertes\n- [ ] "],
  improvement: ["## Today\n\n## Better\n\n## Done when\n- [ ] ", "## Aujourd'hui\n\n## Mieux\n\n## Terminé quand\n- [ ] "],
  task: ["## Checklist\n- [ ] \n- [ ] ", "## Checklist\n- [ ] \n- [ ] "],
};

export function LabelChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="label-chip" style={{ "--h": projectHue(name) } as React.CSSProperties}>
      {name}
      {onRemove && <button type="button" onClick={onRemove} aria-label={`remove ${name}`}><X size={11} /></button>}
    </span>
  );
}

function dueState(due: string | null, status: Item["status"]) {
  if (!due || !OPEN.includes(status)) return "";
  const days = (new Date(due + "T23:59:59").getTime() - Date.now()) / 86_400_000;
  return days < 0 ? "overdue" : days < 3 ? "soon" : "";
}

/** Labels: type and Enter (or comma) to add, suggestions from labels already used. */
function LabelPicker({ value, onChange, known }: { value: string[]; onChange: (v: string[]) => void; known: string[] }) {
  const t = useT();
  const [text, setText] = useState("");
  const add = (l: string) => {
    const v = l.trim().toLowerCase().slice(0, 40);
    if (v && !value.includes(v)) onChange([...value, v]);
    setText("");
  };
  const suggestions = known.filter((k) => !value.includes(k) && k.includes(text.trim().toLowerCase())).slice(0, 8);
  return (
    <div className="label-picker">
      <div className="label-list">
        {value.map((l) => <LabelChip key={l} name={l} onRemove={() => onChange(value.filter((x) => x !== l))} />)}
        {value.length === 0 && <span className="muted small">{t("noLabels")}</span>}
      </div>
      <input value={text} placeholder={t("addLabel")} onChange={(e) => setText(e.target.value.replace(",", ""))}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(text); } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1)); }} />
      {suggestions.length > 0 && (
        <div className="label-suggest">{suggestions.map((k) => <button type="button" key={k} onClick={() => add(k)}><LabelChip name={k} /></button>)}</div>
      )}
    </div>
  );
}

// a target takes tickets only: a file or a link dropped on it would open in place of the app
const isItem = (e: React.DragEvent) => e.dataTransfer.types.includes("text/item");

export function ItemCard({ item, onOpen, showProject }: { item: Item; onOpen: () => void; showProject?: boolean }) {
  const t = useT();
  return (
    <button className={`item-card prio-${item.priority}`} onClick={onOpen} draggable onDragStart={(e) => e.dataTransfer.setData("text/item", String(item.id))}>
      <div className="item-top">
        <span className={`kind kind-${item.kind}`}>{KIND_ICON[item.kind]} {t(item.kind)}</span>
        {item.priority === "high" && <span className="prio-tag">{t("high")}</span>}
      </div>
      <div className="item-title">{item.title}</div>
      {item.labels.length > 0 && <div className="label-list">{item.labels.map((l) => <LabelChip key={l} name={l} />)}</div>}
      <div className="item-meta">
        {item.due_date && <span className={`due ${dueState(item.due_date, item.status)}`}><CalendarDays size={12} /> {item.due_date}</span>}
        {showProject && item.project_name && <span>{item.project_name}</span>}
        {item.plan && <span><Wand2 size={12} /> {t("plan")}</span>}
        {item.attachments.length > 0 && <span><Paperclip size={12} /> {item.attachments.length}</span>}
        <span className="muted">#{item.id}</span>
      </div>
    </button>
  );
}

/** One line of the grouped backlog; the status icon is a menu, the row opens the issue. */
function IssueRow({ item: i, onOpen, onStatus }: { item: Item; onOpen: () => void; onStatus: (s: Item["status"]) => void }) {
  const t = useT();
  // a div, not a button: it holds the status menu's button
  return (
    <div role="button" tabIndex={0} className="group-row" onClick={onOpen} draggable onDragStart={(e) => e.dataTransfer.setData("text/item", String(i.id))}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } }}>
      {/* React events bubble out of the menu's portal: stop them before they open the row */}
      <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Select className="status-pick" value={i.status} label={t("status")} onChange={onStatus} trigger={<span className={`status-ico st-${i.status}`}>{STATUS_ICON[i.status]}</span>}
          options={STATUSES.map((k) => ({ value: k, label: <span className={`row gap st-${k}`}>{STATUS_ICON[k]} {t(k as Key)}</span> }))} />
      </span>
      <span className={`prio-dot prio-${i.priority}`} title={`${t("priority")} : ${t(i.priority)}`} />
      <strong className="group-title">{i.title}</strong>
      <span className="group-extra">
        {i.labels.map((l) => <LabelChip key={l} name={l} />)}
        {i.due_date && <span className={`due ${dueState(i.due_date, i.status)}`}><CalendarDays size={12} /> {i.due_date}</span>}
        {i.plan && <span title={t("plan")}><Wand2 size={13} /></span>}
        {i.attachments.length > 0 && <span><Paperclip size={12} /> {i.attachments.length}</span>}
        {i.comment_count > 0 && <span><MessageSquare size={12} /> {i.comment_count}</span>}
        {i.claimed_by && <span className="claimed" title={t("claimedByAgent")}><Hand size={13} /></span>}
      </span>
      <span className={`kind kind-${i.kind}`}>{KIND_ICON[i.kind]} {t(i.kind)}</span>
      <span className="muted group-id">#{i.id}</span>
    </div>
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

type Draft = { title: string; body: string; kind: Item["kind"]; priority: Item["priority"]; status: Item["status"]; labels: string[]; due_date: string; plan: string };

/** Issue editor, GitHub style: title and markdown body on the left, metadata on the right. No `item` = new issue. */
/** The assistant reads the project for a few minutes: show that it is at work. */
function PlanButton({ id }: { id: number }) {
  const t = useT();
  const runs = useLive(api.assistantRuns);
  const { busy, error, run } = useAction();
  const last = runs.data?.find((r) => r.item_id === id);
  const working = last?.state === "queued" || last?.state === "running";
  return (
    <>
      <button className="btn small" disabled={busy || working} onClick={() => run(() => api.planItem(id))}>
        {busy || working ? <Spinner /> : <Bot size={14} />} {t(working ? (last.state === "queued" ? "runQueued" : "stepCode") : "generatePlan")}
      </button>
      <ErrorLine error={error ?? (last?.kind === "plan" && last.state === "failed" ? runError(last.error, t) : null)} />
    </>
  );
}

export function ItemModal({ item, projectId, initialStatus, known = [], onClose }: { item?: Item; projectId?: number | null; initialStatus?: Item["status"]; known?: string[]; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const [draft, setDraft] = useState<Draft>({
    title: item?.title ?? "", body: item?.body ?? "", kind: item?.kind ?? "task", priority: item?.priority ?? "medium",
    status: item?.status ?? initialStatus ?? "todo", labels: item?.labels ?? [], due_date: item?.due_date ?? "", plan: item?.plan ?? "",
  });
  const [tab, setTab] = useState<"write" | "preview">(item?.body ? "preview" : "write");
  const [editPlan, setEditPlan] = useState(false);
  const [files, setFiles] = useState<Upload[]>([]);
  const { busy, error, run } = useAction();
  const live = useLive(() => (item ? api.listItems(item.project_id).then((all) => all.find((i) => i.id === item.id) ?? item) : Promise.resolve(null)), [item?.id]);
  const current = live.data ?? item;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const template = TEMPLATES[draft.kind]?.[lang === "en" ? 0 : 1];

  useEffect(() => {
    if (current?.plan != null && !editPlan) set("plan", current.plan);
  }, [current?.plan, editPlan]);

  const save = () =>
    run(async () => {
      const fields = { title: draft.title, body: draft.body, kind: draft.kind, priority: draft.priority, status: draft.status, labels: draft.labels, due_date: draft.due_date };
      let id = item?.id;
      if (id === undefined) {
        const out = await api.tool("add_item", { project: projectId, ...fields });
        id = Number(out.match(/#(\d+)/)?.[1]);
      } else {
        await api.tool("update_item", { id, ...fields });
      }
      if (draft.plan.trim() && draft.plan !== (current?.plan ?? "")) await api.tool("set_plan", { item_id: id, plan: draft.plan });
      for (const f of files) await api.addAttachment(id, f);
      onClose();
    });

  return (
    <Modal
      wide
      title={item ? <span className="row gap"><span className={`status-ico st-${item.status}`}>{STATUS_ICON[item.status]}</span> {t("issue")} #{item.id}</span> : t("newIssue")}
      onClose={onClose}
      footer={
        <>
          {item && (
            <button className="btn ghost danger" onClick={async () => (await ask(t("confirmDelete"))) && run(async () => { await api.deleteItem(item.id); onClose(); })}>
              <Trash2 size={15} /> {t("delete")}
            </button>
          )}
          <div className="grow" />
          {item?.project_id && (
            <button className="btn" disabled={busy} onClick={() => run(async () => {
              if (!nav.inApp) return api.launchItem(item.id);
              const p = await api.itemPrompt(item.id);
              onClose();
              nav.chat({ name: "chat", projectId: p.project_id ?? undefined, draft: p.prompt });
            })}>
              <Play size={15} /> {t("launchAgent")}
            </button>
          )}
          <button className="btn primary" disabled={busy || !draft.title.trim()} onClick={save}>
            {busy && <Spinner />} {item ? t("save") : t("create")}
          </button>
        </>
      }
    >
      <div className="issue-editor">
        <div className="issue-main">
          <input className="title-input" autoFocus={!item} value={draft.title} onChange={(e) => set("title", e.target.value)} placeholder={t("title")} />
          {item && <span className="muted small">{t("openedAgo", { t: timeAgo(item.created_at, lang) })} · {t("updatedAgo", { t: timeAgo(item.updated_at, lang) })}</span>}
          <div className="md-editor">
            <div className="md-tabs">
              <button type="button" className={tab === "write" ? "on" : ""} onClick={() => setTab("write")}>{t("write")}</button>
              <button type="button" className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>{t("preview")}</button>
              <span className="grow" />
              {template && !draft.body.trim() && <button type="button" className="btn small ghost" onClick={() => { set("body", template); setTab("write"); }}><FileText size={13} /> {t("useTemplate")}</button>}
            </div>
            {tab === "write" ? (
              <textarea rows={12} value={draft.body} placeholder={t("bodyPlaceholder")} onChange={(e) => set("body", e.target.value)} />
            ) : (
              <div className="md-preview">{draft.body.trim() ? <RichMarkdown text={draft.body} projectId={projectId ?? item?.project_id ?? undefined} /> : <p className="muted">{t("nothingToPreview")}</p>}</div>
            )}
          </div>
          {item && (
            <>
              <div className="section-head">
                <h3><Wand2 size={15} /> {t("plan")}</h3>
                <div className="row gap">
                  <button className="btn small ghost" onClick={() => setEditPlan(!editPlan)}>{t("edit")}</button>
                  <PlanButton id={item.id} />
                </div>
              </div>
              {editPlan ? (
                <textarea rows={8} value={draft.plan} onChange={(e) => set("plan", e.target.value)} />
              ) : current?.plan ? (
                <div className="plan-box"><RichMarkdown text={current.plan} /></div>
              ) : (
                <p className="muted">{t("noPlan")}</p>
              )}
            </>
          )}
          <h3><Paperclip size={15} /> {t("attachments")}</h3>
          {current && current.attachments.length > 0 && (
            <div className="thumbs">
              {current.attachments.map((a) => (
                <Thumb key={a.id} id={a.id} name={a.file_name} onDelete={() => run(() => api.deleteAttachment(a.id))} />
              ))}
            </div>
          )}
          <FileDropZone files={files} setFiles={setFiles} />
          {item && <Comments itemId={item.id} projectId={item.project_id} />}
          <ErrorLine error={error} />
        </div>

        <aside className="issue-side">
          {current?.claimed_by && <div className="claimed-note"><Hand size={14} /> {t("claimedByAgent")}</div>}
          <div className="side-block">
            <span className="side-label">{t("status")}</span>
            <Select value={draft.status} label={t("status")} options={STATUSES.map((k) => ({ value: k, label: <span className={`row gap st-${k}`}>{STATUS_ICON[k]} {t(k as Key)}</span> }))} onChange={(v) => set("status", v)} />
          </div>
          <div className="side-block">
            <span className="side-label">{t("kind")}</span>
            <div className="pick-grid">
              {KINDS.map((k) => (
                <button type="button" key={k} className={`pick kind-${k} ${draft.kind === k ? "on" : ""}`} onClick={() => set("kind", k)}>{KIND_ICON[k]} {t(k)}</button>
              ))}
            </div>
          </div>
          <div className="side-block">
            <span className="side-label">{t("priority")}</span>
            <div className="seg-pick">
              {PRIORITIES.map((k) => (
                <button type="button" key={k} className={`pick prio-${k} ${draft.priority === k ? "on" : ""}`} onClick={() => set("priority", k)}><i /> {t(k)}</button>
              ))}
            </div>
          </div>
          <div className="side-block">
            <span className="side-label"><Tag size={13} /> {t("labels")}</span>
            <LabelPicker value={draft.labels} onChange={(v) => set("labels", v)} known={known} />
          </div>
          <div className="side-block">
            <span className="side-label"><CalendarDays size={13} /> {t("dueDate")}</span>
            <div className="row gap">
              <input type="date" value={draft.due_date} onChange={(e) => set("due_date", e.target.value)} />
              {draft.due_date && <button type="button" className="icon-btn" onClick={() => set("due_date", "")} aria-label={t("clear")}><X size={14} /></button>}
            </div>
          </div>
        </aside>
      </div>
    </Modal>
  );
}

const FOLD_KEY = "hubkeep.backlogFolded";
const loadFolded = (): Item["status"][] => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) ?? ""); } catch { return ["done", "wontfix"]; } };

/** Backlog: one collapsible section per status, one line per issue, with filters. Drop a row on a section to move it. */
export function Issues({ projectId }: { projectId: number }) {
  const t = useT();
  const { data } = useLive(() => api.listItems(projectId), [projectId]);
  const [folded, setFolded] = useState(loadFolded);
  const [over, setOver] = useState<Item["status"] | null>(null);
  const { error, run } = useAction();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<string>("");
  const [prio, setPrio] = useState<string>("");
  const [label, setLabel] = useState<string>("");
  const [open, setOpen] = useState<Item | "new" | null>(null);
  const items = data ?? [];
  const known = useMemo(() => [...new Set(items.flatMap((i) => i.labels))].sort(), [items]);
  const move = (id: number, status: Item["status"]) => run(() => api.tool("update_item", { id, status }));
  const toggle = (s: Item["status"]) => {
    const v = folded.includes(s) ? folded.filter((x) => x !== s) : [...folded, s];
    localStorage.setItem(FOLD_KEY, JSON.stringify(v));
    setFolded(v);
  };

  const list = items.filter((i) =>
    (!kind || i.kind === kind) && (!prio || i.priority === prio) && (!label || i.labels.includes(label)) &&
    (i.title + " " + i.body).toLowerCase().includes(q.toLowerCase()),
  );

  return (
    <div className="issues">
      <div className="toolbar">
        <input className="search" placeholder={t("searchIssues")} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={kind} label={t("kind")} options={[{ value: "", label: t("allKinds") }, ...KINDS.map((k) => ({ value: k, label: <span className={`row gap kind-${k}`}>{KIND_ICON[k]} {t(k)}</span> }))]} onChange={setKind} />
        <Select value={prio} label={t("priority")} options={[{ value: "", label: t("allPriorities") }, ...PRIORITIES.map((k) => ({ value: k, label: t(k) }))]} onChange={setPrio} />
        {known.length > 0 && <Select value={label} label={t("labels")} options={[{ value: "", label: t("allLabels") }, ...known.map((k) => ({ value: k, label: <LabelChip name={k} /> }))]} onChange={setLabel} />}
        <span className="grow" />
        <button className="btn primary" onClick={() => setOpen("new")}><Plus size={15} /> {t("newIssue")}</button>
      </div>

      <ErrorLine error={error} />
      {STATUSES.filter((s) => s !== "wontfix" || items.some((i) => i.status === s)).map((s) => {
        const rows = list.filter((i) => i.status === s);
        const shut = folded.includes(s);
        return (
          <section key={s} className={`issue-group ${over === s ? "drop" : ""}`}
            onDragOver={(e) => { if (!isItem(e)) return; e.preventDefault(); setOver(s); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
            onDrop={(e) => { setOver(null); const id = Number(e.dataTransfer.getData("text/item")); if (id) move(id, s); }}>
            <button className="group-head" aria-expanded={!shut} onClick={() => toggle(s)}>
              <span className={`status-ico st-${s}`}>{STATUS_ICON[s]}</span>
              {t(s as Key)} <span className="count">{rows.length}</span>
              <ChevronRight size={15} className={`group-chev ${shut ? "" : "open"}`} />
            </button>
            {!shut && rows.map((i) => <IssueRow key={i.id} item={i} onOpen={() => setOpen(i)} onStatus={(st) => move(i.id, st)} />)}
          </section>
        );
      })}
      {open && <ItemModal item={open === "new" ? undefined : open} projectId={projectId} known={known} onClose={() => setOpen(null)} />}
    </div>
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
              onDragOver={(e) => { if (isItem(e)) e.preventDefault(); }}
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
                        <Select value={adding.kind} label={t("kind")} options={KINDS.map((k) => ({ value: k, label: t(k) }))} onChange={(kind) => setAdding({ ...adding, kind })} />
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
      {open && <ItemModal item={open} known={[...new Set((data ?? []).flatMap((i) => i.labels))]} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Discussion thread of an item: agents write through add_comment, the user from here. */
function Comments({ itemId, projectId }: { itemId: number; projectId: number | null }) {
  const t = useT();
  const lang = useLang();
  const [list, setList] = useState<Comment[]>([]);
  const [text, setText] = useState("");
  const { busy, run } = useAction();
  const load = () => api.itemComments(itemId).then(setList);
  useEffect(() => {
    load();
  }, [itemId]);
  const send = () => text.trim() && run(async () => {
    await api.tool("add_comment", { item_id: itemId, body: text, author: "user" });
    setText("");
    await load();
  });
  return (
    <>
      <h3><MessageSquare size={15} /> {t("comments")} {list.length > 0 && <span className="muted">{list.length}</span>}</h3>
      <div className="comments">
        {list.map((c) => (
          <div key={c.id} className={`comment ${c.author === "user" ? "mine" : ""}`}>
            <span className="comment-ava">{c.author === "user" ? <User size={14} /> : <Bot size={14} />}</span>
            <div className="comment-box">
              <div className="comment-head"><b>{c.author === "user" ? t("you") : c.author}</b><time>{timeAgo(c.at, lang)}</time></div>
              <RichMarkdown text={c.body} projectId={projectId ?? undefined} />
            </div>
          </div>
        ))}
        <div className="comment-compose">
          <textarea rows={2} value={text} placeholder={t("addComment")} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && send()} />
          <button className="btn small primary" disabled={busy || !text.trim()} onClick={send}><Send size={13} /> {t("comment")}</button>
        </div>
      </div>
    </>
  );
}
