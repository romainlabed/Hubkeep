import { AlertTriangle, Bot, CheckCircle2, FilePlus2, Hourglass, Inbox as InboxIcon, Loader2, RotateCcw, Undo2, Wand2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { ItemModal, KIND_ICON, STATUS_ICON } from "../components/Backlog";
import { ask, Slider, toast } from "../components/controls";
import type { Page } from "../components/Shell";
import { Empty, ErrorLine, Modal, Spinner } from "../components/ui";
import { api, type Item, type Run, type Settings } from "../lib/api";
import { timeAgo } from "../lib/format";
import { AgentMark, AGENTS, defaultsOf, runError, useAgents } from "../lib/agents";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { Problem } from "./Chat";

const STEPS: Record<string, Key> = { project: "stepProject", code: "stepCode", review: "stepReview", write: "stepWrite" };
const RUN_STATE: Record<Run["state"], { icon: ReactElement; label: Key; tone: string }> = {
  queued: { icon: <Hourglass size={13} />, label: "runQueued", tone: "" },
  running: { icon: <Loader2 size={13} className="spin" />, label: "runRunning", tone: "state-working" },
  done: { icon: <CheckCircle2 size={13} />, label: "runDone", tone: "ok-badge" },
  failed: { icon: <AlertTriangle size={13} />, label: "runFailed", tone: "bad" },
  undone: { icon: <Undo2 size={13} />, label: "runUndone", tone: "" },
};
const RUN_KIND: Record<Run["kind"], Key> = { triage: "runTriage", revise: "runRevise", plan: "runPlan", created: "runCreated" };

export function AssistantPage({ settings, onChange, go }: { settings: Settings; onChange: (s: Settings) => void; go: (p: Page) => void }) {
  const t = useT();
  const { data, error } = useLive(api.assistantRuns);
  const inbox = useLive(() => api.listItems(null, "inbox"));
  const { busy, error: actionError, run } = useAction();
  const [defs, setDefs] = useState<Settings | null>(null);
  const [open, setOpen] = useState<Item | null>(null);
  const [revising, setRevising] = useState<Run | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    api.defaultSettings().then(setDefs);
  }, []);

  const set = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    onChange(next);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api.saveSettings(next).catch((e) => toast(String(e), true)), 400);
  };
  const openItem = (r: Run) => run(async () => setOpen((await api.listItems(r.project_id)).find((i) => i.id === r.item_id) ?? null));
  const undo = (r: Run) =>
    run(async () => {
      if (!(await api.undoRun(r.id, false)) && (await ask(t("undoChanged"), t("restore")))) await api.undoRun(r.id, true);
    });

  const agent = settings.assistant_agent;
  const info = useAgents()[agent];
  const model = settings.assistant_model || defaultsOf(info).model;
  const runs = data ?? [];
  const current = runs.find((r) => r.state === "running");
  const [step, ...reading] = (current?.step ?? "").split(" ");
  const queue = runs.filter((r) => r.state === "queued").reverse(); // first come, first served
  const handled = runs.filter((r) => r.state !== "running" && r.state !== "queued");
  const active = new Set([...queue, ...(current ? [current] : [])].map((r) => r.item_id));
  const waiting = inbox.data?.filter((i) => !active.has(i.id)).length ?? 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t("assistant")}</h1>
          <button className="link small assistant-ai" onClick={() => go({ name: "settings", tab: "assistant" })}><AgentMark agent={agent} size={16} /> {AGENTS[agent].name}{model && ` · ${info?.models.find((m) => m.value === model)?.name ?? model}`}</button>
        </div>
        <button className="btn primary" disabled={busy || !waiting} onClick={() => run(() => api.triageInbox(null))}>
          {busy ? <Spinner /> : <Wand2 size={15} />} {t("triageWaiting", { n: waiting })}
        </button>
      </header>
      {info?.error && <div className="notice danger"><Problem agent={agent} error={info.error} /></div>}
      <ErrorLine error={error ?? actionError} />

      <section className="panel" aria-live="polite">
        <h2><Bot size={16} /> {t("runNow")}</h2>
        {current ? (
          <div className="run-current">
            <span className="badge state-working"><Loader2 size={13} className="spin" /> {t(STEPS[step] ?? "stepThink")}</span>
            {reading.length > 0 && <code className="run-reading">{reading.join(" ")}</code>}
            <button className="link run-title" onClick={() => openItem(current)}>#{current.item_id} {current.title}</button>
            <span className="muted small">{t(RUN_KIND[current.kind])}{current.project_name && ` · ${current.project_name}`} · <Elapsed since={current.started_at} /></span>
          </div>
        ) : <p className="muted">{t("runIdle")}</p>}
        {queue.length > 0 && (
          <div>
            <span className="side-label">{t("runQueue")} ({queue.length})</span>
            {queue.map((r) => <div key={r.id} className="run-queued"><Hourglass size={13} /> #{r.item_id} {r.title} <span className="muted small">{t(RUN_KIND[r.kind])}</span></div>)}
          </div>
        )}
      </section>

      <section className="panel run-settings">
        <h2><InboxIcon size={16} /> {t("runWhen")}</h2>
        <div className="setting">
          <div>
            <div className="setting-label">{t("runImmediate")}</div>
            <div className="muted small">{t("runImmediateHelp")}</div>
          </div>
          <div className="setting-control"><input type="checkbox" className="switch" aria-label={t("runImmediate")} checked={settings.auto_triage} onChange={(e) => set({ auto_triage: e.target.checked })} /></div>
        </div>
        <div className="setting">
          <div>
            <div className="setting-label">{t("runInterval")}</div>
            <div className="muted small">{t("runIntervalHelp")}</div>
          </div>
          <div className="setting-control">
            <Slider value={settings.triage_interval_min} def={defs?.triage_interval_min ?? settings.triage_interval_min} min={0} max={120} step={5} unit="min" label={t("runInterval")} resetLabel={t("byDefault")} onChange={(v) => set({ triage_interval_min: v })} />
          </div>
        </div>
      </section>

      <section className="panel">
        <h2><FilePlus2 size={16} /> {t("runHandled")}</h2>
        {!handled.length ? <Empty icon={<Wand2 size={28} />}>{t("runNone")}</Empty> : (
          <div className="run-list">
            {handled.map((r) => <RunRow key={r.id} r={r} busy={busy} onOpen={() => openItem(r)} onRevise={() => setRevising(r)} onUndo={() => undo(r)} onRetry={() => run(() => (r.kind === "plan" ? api.planItem(r.item_id) : api.reviseItem(r.item_id, null)))} />)}
          </div>
        )}
      </section>

      {open && <ItemModal item={open} onClose={() => setOpen(null)} />}
      {revising && <ReviseModal r={revising} onClose={() => setRevising(null)} />}
    </div>
  );
}

function Elapsed({ since }: { since: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.round((now - new Date(since ?? now).getTime()) / 1000));
  return <>{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</>;
}

function RunRow({ r, busy, onOpen, onRevise, onUndo, onRetry }: { r: Run; busy: boolean; onOpen: () => void; onRevise: () => void; onUndo: () => void; onRetry: () => void }) {
  const t = useT();
  const lang = useLang();
  const st = RUN_STATE[r.state];
  return (
    <article className="run-row">
      <div className="run-main">
        <div className="row gap wrap">
          <span className={`status-ico st-${r.item_status}`} title={t(r.item_status)}>{STATUS_ICON[r.item_status]}</span>
          <button className="link run-title" onClick={onOpen}>#{r.item_id} {r.title}</button>
          <span className={`badge ${st.tone}`}>{st.icon} {t(st.label)}</span>
        </div>
        <span className="muted small">
          <span className={`kind kind-${r.item_kind}`}>{KIND_ICON[r.item_kind]} {t(r.item_kind)}</span> · {r.project_name ?? t("noProject")} · {t(RUN_KIND[r.kind])}{r.parent_item && ` #${r.parent_item}`} · {timeAgo(r.ended_at ?? r.created_at, lang)}
        </span>
        {r.prompt && <p className="run-prompt">« {r.prompt} »</p>}
        {r.result && <p className="run-result">{r.kind === "revise" && <strong>{t("runVerdict")} </strong>}{r.result}</p>}
        <ErrorLine error={r.state === "failed" ? runError(r.error, t) : null} />
      </div>
      <div className="row gap run-actions">
        {r.state === "failed" && (r.kind === "plan" || r.item_status === "inbox") && <button className="btn small" disabled={busy} onClick={onRetry}><RotateCcw size={14} /> {t("retry")}</button>}
        {!!r.can_undo && r.state !== "undone" && <button className="btn small ghost" disabled={busy} onClick={onUndo}><Undo2 size={14} /> {t("undo")}</button>}
        <button className="btn small" disabled={busy} onClick={onRevise}><Wand2 size={14} /> {t("revise")}</button>
      </div>
    </article>
  );
}

function ReviseModal({ r, onClose }: { r: Run; onClose: () => void }) {
  const t = useT();
  const [prompt, setPrompt] = useState("");
  const { busy, error, run } = useAction();
  const send = () => prompt.trim() && !busy && run(async () => { await api.reviseItem(r.item_id, prompt); onClose(); });
  return (
    <Modal title={`${t("revise")} · #${r.item_id}`} onClose={onClose} footer={
      <>
        <span className="muted small">Ctrl+Enter</span>
        <button className="btn" onClick={onClose}>{t("cancel")}</button>
        <button className="btn primary" disabled={busy || !prompt.trim()} onClick={send}>{busy ? <Spinner /> : <Wand2 size={15} />} {t("send")}</button>
      </>
    }>
      <strong>{r.title}</strong>
      <textarea autoFocus rows={5} value={prompt} aria-label={t("revise")} placeholder={t("revisePlaceholder")} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.ctrlKey && send()} />
      <p className="muted small">{t("reviseHelp")}</p>
      <ErrorLine error={error} />
    </Modal>
  );
}
