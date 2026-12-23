import { listen } from "@tauri-apps/api/event";
import { ArrowUp, Bot, ChevronDown, ChevronRight, Copy, FolderGit2, FolderOpen, GitBranch, Hourglass, Image, Paperclip, RefreshCw, Square, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFileDrop } from "../components/Capture";
import { Select, toast } from "../components/controls";
import { RichMarkdown } from "../components/Readme";
import type { Page } from "../components/Shell";
import { McpPicker, type McpChoice } from "../components/Servers";
import { Empty, ErrorLine, ProjectLogo, Spinner } from "../components/ui";
import { api, toUploads, type AgentId, type AgentInfo, type Ask, type ChatMode, type Conversation, type ConversationData, type Entry, type Settings, type Upload } from "../lib/api";
import { AGENT_IDS, AgentLogo, AgentMark, AGENTS, defaultsOf, LimitPill, problemKind, refreshAgents, useAgents, UsePill } from "../lib/agents";
import { compact } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";

const MODES: Record<ChatMode, Key> = { ask: "mAsk", edits: "mEdits", auto: "mAuto", plan: "mPlan" };
const modesOf = (agent: AgentId) => (Object.keys(MODES) as ChatMode[]).filter((m) => m !== "plan" || agent !== "codex");

export function ChatPage({ page, go, settings }: { page: Page; go: (p: Page) => void; settings: Settings }) {
  const agents = useAgents();
  const id = page.chatId;
  return id ? <ConversationView key={id} id={id} agents={agents} go={go} /> : <NewConversation key={`${page.projectId}:${page.tab}:${page.draft}:${page.agent}`} page={page} go={go} agents={agents} settings={settings} />;
}

// ---------------------------------------------------------------- which ones are on screen

const onScreen = new Map<symbol, number>();
const tellOnScreen = () => void api.viewConversations([...new Set(onScreen.values())]);
window.addEventListener("focus", tellOnScreen); // what ended while the user was elsewhere is read now

/** Counts as read, and sends no notification, while `root` is really visible. */
function useOnScreen(id: number, root: React.RefObject<HTMLElement | null>, ready: boolean) {
  useEffect(() => {
    if (!root.current) return;
    const me = Symbol();
    const o = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) onScreen.set(me, id);
      else onScreen.delete(me);
      tellOnScreen();
    }, { threshold: 0.2 });
    o.observe(root.current);
    return () => { o.disconnect(); onScreen.delete(me); tellOnScreen(); };
  }, [id, root, ready]);
}

// ---------------------------------------------------------------- what the backend sends

type Change = { id: number; conversation?: Conversation; asks?: Ask[]; entry?: Entry; delta?: { key: string; kind: Entry["kind"]; text: string; at: number } };

function apply(d: ConversationData, c: Change): ConversationData {
  if (c.entry) {
    const i = d.entries.findIndex((e) => e.key === c.entry!.key);
    d = { ...d, entries: i < 0 ? [...d.entries, c.entry] : d.entries.map((e, j) => (j === i ? c.entry! : e)) };
  }
  if (c.delta) {
    const { key, kind, text, at } = c.delta;
    const i = d.entries.findIndex((e) => e.key === key);
    if (i < 0) d = { ...d, entries: [...d.entries, { key, kind, data: { text }, at: new Date().toISOString() }] };
    // already there when the page loaded in the middle of a text
    else if ((d.entries[i].data.text ?? "").length === at) d = { ...d, entries: d.entries.map((e, j) => (j === i ? { ...e, data: { ...e.data, text: e.data.text + text } } : e)) };
  }
  return { ...d, conversation: c.conversation ?? d.conversation, asks: c.asks ?? d.asks };
}

function useConversation(id: number) {
  const [data, setData] = useState<ConversationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let early: Change[] | null = []; // received while the conversation loads
    const un = listen<Change>("hub://convo", ({ payload }) => {
      if (payload.id !== id || !live) return;
      if (early) early.push(payload);
      else setData((d) => d && apply(d, payload));
    });
    un.then(() => api.getConversation(id)).then((d) => {
      if (!live) return;
      setData((early ?? []).reduce(apply, d));
      early = null;
    }, (e) => live && setError(String(e)));
    return () => { live = false; un.then((f) => f()); };
  }, [id]);
  return { data, error };
}

// ---------------------------------------------------------------- one conversation

const PAGE = 200; // entries drawn at first: a resumed session may hold thousands

/** `embedded`: one of several on a canvas, it does not take the keyboard by itself. */
export function ConversationView({ id, agents, go, embedded, onInfo, onReset }: {
  id: number; agents: Partial<Record<AgentId, AgentInfo>>; go: (p: Page) => void;
  embedded?: boolean; onInfo?: (i: { title: string; state: string }) => void; onReset?: () => void;
}) {
  const t = useT();
  const { data, error } = useConversation(id);
  const root = useRef<HTMLDivElement>(null);
  useOnScreen(id, root, !!data);
  const { title, state } = data?.conversation ?? {};
  useEffect(() => { if (title && state) onInfo?.({ title, state }); }, [title, state, onInfo]);
  const [shown, setShown] = useState(PAGE);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const busy = data?.conversation.state === "working" || data?.conversation.state === "waiting";
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useLayoutEffect(() => {
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [data]);
  useEffect(() => {
    // before the others: a menu or a window that is open takes Escape for itself
    const k = (e: KeyboardEvent) => {
      if (embedded && !root.current?.contains(document.activeElement)) return;
      if (e.key === "Escape" && busyRef.current && !document.querySelector(".modal-backdrop, .popover, .chat-rename")) api.interruptConversation(id);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [id, embedded]);

  if (error) return <Empty icon={<Bot size={28} />}>{error} {onReset && <button className="btn small" onClick={onReset}>{t("cNew")}</button>}</Empty>;
  if (!data) return null;
  const { conversation: c, entries, asks } = data;
  const name = AGENTS[c.agent].name;
  const hidden = Math.max(0, entries.length - shown);
  const patch = (p: Parameters<typeof api.updateConversation>[1]) => api.updateConversation(id, p).catch((e) => toast(String(e), true));
  return (
    <div className={`convo ai-${c.agent}`} ref={root}>
      <header className="convo-head">
        <AgentMark agent={c.agent} size={24} />
        <h1 title={c.title}>{c.title}</h1>
        {c.project_id && <button className="link small row gap" onClick={() => go({ name: "project", projectId: c.project_id! })}><ProjectLogo name={c.project_name ?? "?"} size={18} project={{ id: c.project_id, color: c.project_color, logo_path: c.project_logo }} /> {c.project_name}</button>}
      </header>
      <div className="convo-scroll" ref={scroll} onScroll={(e) => { const s = e.currentTarget; stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60; }}>
        <div className="convo-log">
          {hidden > 0 && <button className="btn small ghost" onClick={() => { stick.current = false; setShown(shown + PAGE); }}>{t("cEarlier", { n: hidden })}</button>}
          {entries.slice(hidden).map((e) => <EntryView key={e.key} e={e} agent={c.agent} cwd={c.cwd} projectId={c.project_id ?? undefined} />)}
          {asks.map((a) => <AskCard key={a.id} ask={a} c={c} />)}
          {c.state === "working" && <p className="convo-busy" role="status"><span className={`glyph ai-${c.agent}`}><AgentLogo agent={c.agent} /></span> {t("cBusy", { a: name })}</p>}
        </div>
      </div>
      <Composer draftKey={String(id)} quiet={embedded} agent={c.agent} busy={busy} onStop={() => api.interruptConversation(id)}
        onSend={async (text, files) => { stick.current = true; await api.sendMessage(id, text, files); }}
        placeholder={busy ? t("cQueue", { a: name }) : t("cPlaceholder", { a: name })}>
        <Choices agent={c.agent} info={agents[c.agent]} value={c.role === "orchestrator" ? { model: c.model, effort: c.effort } : c} onChange={patch} />
        {c.role !== "orchestrator" && <McpPicker agent={c.agent} project={c.project_id} value={JSON.parse(c.mcp)} onChange={(mcp) => patch({ mcp })} />}
      </Composer>
      <InfoBar c={c} info={agents[c.agent]} />
    </div>
  );
}

const Glyph = ({ children }: { children: React.ReactNode }) => <span className="glyph" aria-hidden>{children}</span>;

const EntryView = memo(function EntryView({ e, agent, cwd, projectId }: { e: Entry; agent: AgentId; cwd: string; projectId?: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const d = e.data;
  switch (e.kind) {
    case "user":
      return (
        <div className="line user">
          <Glyph>❯</Glyph>
          <div>
            {d.text}
            {!!d.files?.length && <span className="line-files">{d.files.map((f, i) => <span key={i} className="chip">{f.mime.startsWith("image/") ? <Image size={12} /> : <Paperclip size={12} />} {f.name}</span>)}</span>}
          </div>
        </div>
      );
    case "text":
      return <div className="line text"><Glyph>●</Glyph><RichMarkdown text={d.text ?? ""} projectId={projectId} /></div>;
    case "thinking":
      return (
        <div className="line thinking">
          <Glyph>✻</Glyph>
          <div>
            <button className="line-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {t("cThinking")}</button>
            {open && <p>{d.text}</p>}
          </div>
        </div>
      );
    case "tool":
      return <Tool d={d} cwd={cwd} />;
    case "notice": {
      const code: Partial<Record<string, Key>> = { interrupted: "cInterrupted", cut: "cCut", compacted: "cCompacted", retry: "cRetry" };
      return <div className="line notice-line"><Glyph>⎿</Glyph><div>{code[d.code ?? ""] ? t(code[d.code!]!) : d.code}{d.text && ` (${d.text})`}</div></div>;
    }
    case "error":
      return <div className="line failure"><Glyph>✕</Glyph><div><Problem agent={agent} error={d.text ?? ""} /></div></div>;
  }
});

/** One action of the agent: what it did, then its result folded to a few lines. */
function Tool({ d, cwd }: { d: Entry["data"]; cwd: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const short = (x = "") => x.split(`${cwd}/`).join(""); // files of the folder: no need for the whole path
  const diffs = d.diffs ?? [];
  const lines = (d.output ?? "").replace(/\s+$/, "").split("\n");
  // a change is worth seeing at once, the result of a reading is not
  const max = d.act === "command" || d.act === "todo" || d.status === "failed" ? (d.act === "todo" ? 40 : 6) : 0;
  const output = diffs.length && d.status !== "failed" ? [] : lines[0] || lines.length > 1 ? lines : [];
  const rows = diffs.flatMap((x) => x.diff.split("\n"));
  const hidden = open ? 0 : Math.max(0, output.length - max) + Math.max(0, rows.length - 16);
  let left = open ? Infinity : 16;
  return (
    <div className={`line tool ${d.status}`}>
      <Glyph>●</Glyph>
      <div>
        <div className="tool-head"><b>{d.tool?.replace("mcp__canvas__", "")}</b>{d.title && <span className={open ? "" : "folded"} title={d.title}>{short(d.title)}</span>}{d.status === "running" && <Spinner />}{d.status === "failed" && <span className="tool-failed">{t("cError")}{d.exit ? ` ${d.exit}` : ""}</span>}</div>
        {diffs.map((x, i) => {
          const part = x.diff.split("\n").slice(0, Math.max(0, left));
          left -= part.length;
          return part.length > 0 && (
            <div key={i} className="diff">
              {diffs.length > 1 && <div className="diff-path">{short(x.path)}</div>}
              {part.map((l, j) => <div key={j} className={l[0] === "+" ? "add" : l[0] === "-" ? "del" : ""}>{l || " "}</div>)}
            </div>
          );
        })}
        {output.length > 0 && (open || max > 0) && <pre className="tool-out">{(open ? output : output.slice(0, max)).join("\n")}</pre>}
        {(hidden > 0 || open) && <button className="line-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("cLess") : t("cMore", { n: hidden })}</button>}
      </div>
    </div>
  );
}

/** An error of an agent, with the command to run when it is missing or signed out. */
export function Problem({ agent, error }: { agent: AgentId; error: string }) {
  const t = useT();
  const kind = problemKind(error);
  if (error === "session_live") return <p>{t("cSessionLive")}</p>;
  if (!kind) return <p className="problem-text">{error}</p>;
  const command = AGENTS[agent][kind === "cMissing" ? "install" : "login"];
  return (
    <div className="problem">
      <p><b>{AGENTS[agent].name} : {t(kind)}</b></p>
      <p>{t("cRunThis")}</p>
      <button className="problem-cmd" title={t("cCopy")} onClick={() => navigator.clipboard.writeText(command).then(() => toast(t("cCopied")))}><code>{command}</code> <Copy size={13} /></button>
    </div>
  );
}

function AskCard({ ask, c }: { ask: Ask; c: Conversation }) {
  const t = useT();
  const a = AGENTS[c.agent].name;
  const { busy, error, run } = useAction();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const reply = (allow: boolean, more: { always?: boolean; answers?: Record<string, string[]> } = {}) => run(() => api.answerAsk(c.id, ask.id, { allow, ...more }));
  const questions = ask.questions ?? [];
  const title = ask.kind === "question" ? t("aQuestion", { a }) : ask.kind === "plan" ? t("aPlan", { a }) : ask.act === "command" ? t("aCommand", { a }) : ask.act === "edit" ? t("aEdit", { a }) : t("aOther", { a, x: ask.tool });
  const single = questions.length === 1 && !questions[0].multiSelect;
  const complete = questions.every((q) => picked[q.question]?.some((x) => x.trim()));
  return (
    <section className="ask" role="alertdialog" aria-label={title}>
      <h2><Hourglass size={15} /> {title}</h2>
      {ask.kind === "plan" && <div className="ask-plan"><RichMarkdown text={ask.detail} /></div>}
      {ask.kind === "permission" && ask.detail && <pre className="ask-detail">{ask.detail}</pre>}
      {questions.map((q) => {
        const now = picked[q.question] ?? [];
        const labels = q.options?.map((o) => o.label) ?? [];
        const own = now.find((x) => !labels.includes(x)) ?? "";
        const pick = (label: string) => {
          if (single) return void reply(true, { answers: { [q.question]: [label] } });
          setPicked({ ...picked, [q.question]: q.multiSelect ? (now.includes(label) ? now.filter((x) => x !== label) : [...now, label]) : [label] });
        };
        return (
          <fieldset key={q.question} className="ask-question">
            <legend>{q.question}</legend>
            {q.options?.map((o) => (
              <button key={o.label} className={`ask-option ${now.includes(o.label) ? "on" : ""}`} aria-pressed={now.includes(o.label)} disabled={busy} onClick={() => pick(o.label)}>
                <b>{o.label}</b>{o.description && <span>{o.description}</span>}
              </button>
            ))}
            <input value={own} placeholder={t("aOwn")} aria-label={t("aOwn")} onChange={(e) => setPicked({ ...picked, [q.question]: [...(q.multiSelect ? now.filter((x) => labels.includes(x)) : []), ...(e.target.value ? [e.target.value] : [])] })}
              onKeyDown={(e) => e.key === "Enter" && complete && reply(true, { answers: picked })} />
          </fieldset>
        );
      })}
      <ErrorLine error={error} />
      <footer>
        {ask.kind === "question" ? (
          <>
            <button className="btn primary" disabled={busy || !complete} onClick={() => reply(true, { answers: picked })}>{t("aAnswer")}</button>
            <button className="btn ghost" disabled={busy} onClick={() => reply(false)}>{t("aSkip")}</button>
          </>
        ) : ask.kind === "plan" ? (
          <>
            <button className="btn primary" disabled={busy} onClick={() => reply(true)}>{t("aAccept")}</button>
            <button className="btn" disabled={busy} onClick={() => reply(false)}>{t("aKeepPlanning")}</button>
          </>
        ) : (
          <>
            <button className="btn primary" disabled={busy} onClick={() => reply(true)}>{t("aAllow")}</button>
            <button className="btn" disabled={busy} onClick={() => reply(true, { always: true })}>{t("aAlways")}</button>
            <button className="btn danger" disabled={busy} onClick={() => reply(false)}>{t("aDeny")}</button>
          </>
        )}
      </footer>
    </section>
  );
}

// ---------------------------------------------------------------- writing

const drafts = new Map<string, { text: string; files: Upload[] }>(); // unsent messages, kept while the app is open

export function Composer({ draftKey, initial, agent, busy, disabled, quiet, placeholder, onSend, onStop, children }: {
  draftKey: string; quiet?: boolean; initial?: string; agent: AgentId; busy?: boolean; disabled?: boolean; placeholder: string;
  onSend: (text: string, files: Upload[]) => Promise<void>; onStop?: () => void; children?: React.ReactNode;
}) {
  const t = useT();
  const [text, setText] = useState(initial ?? drafts.get(draftKey)?.text ?? "");
  const [files, setFiles] = useState<Upload[]>(drafts.get(draftKey)?.files ?? []);
  const { busy: sending, error, run } = useAction();
  const picker = useRef<HTMLInputElement>(null);
  const add = useCallback((f: Upload[]) => setFiles((x) => [...x, ...f]), []);
  const drop = useFileDrop(add);
  useEffect(() => { drafts.set(draftKey, { text, files }); }, [draftKey, text, files]);
  const ready = !sending && !disabled && (!!text.trim() || files.length > 0);
  const send = () => ready && run(async () => {
    await onSend(text, files);
    drafts.delete(draftKey);
    setText("");
    setFiles([]);
  });
  return (
    <div className={`composer ai-${agent}`} {...drop}>
      <ErrorLine error={error} />
      {files.length > 0 && (
        <div className="thumbs">
          {files.map((f, i) => (
            <figure key={i} className="thumb">
              {f.mime.startsWith("image/") ? <img src={`data:${f.mime};base64,${f.data}`} alt={f.name} /> : <span>{f.name}</span>}
              <button className="icon-btn danger" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t("delete")}><X size={14} /></button>
            </figure>
          ))}
        </div>
      )}
      <div className="composer-text">
        <span className="glyph" aria-hidden>❯</span>
        <textarea autoFocus={!quiet} rows={1} value={text} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }} />
      </div>
      <div className="composer-bar">
        <input ref={picker} type="file" multiple hidden onChange={async (e) => { const list = Array.from(e.target.files ?? []); e.target.value = ""; add(await toUploads(list)); }} />
        <button className="icon-btn" onClick={() => picker.current?.click()} aria-label={t("addFiles")} title={t("pasteHint")}><Paperclip size={16} /></button>
        {children}
        <span className="grow" />
        {busy && <button className="btn small danger" onClick={onStop} title={t("cStop")}><Square size={12} fill="currentColor" /> {t("cStop")}</button>}
        <button className="send" disabled={!ready} onClick={send} aria-label={t("send")} title={t("send")}>{sending ? <Spinner /> : <ArrowUp size={17} />}</button>
      </div>
    </div>
  );
}

type Choice = { model: string; effort: string; mode?: ChatMode };

/** Model, effort and, in a conversation, permissions, as the agent offers them. */
export function Choices({ agent, info, value, className = "bare", onChange }: { agent: AgentId; info?: AgentInfo; value: Choice; className?: string; onChange: (p: Partial<Choice>) => void }) {
  const t = useT();
  const models = info?.models ?? [];
  const byDefault = defaultsOf(info, value.model);
  const efforts = byDefault.efforts ?? [];
  const named = (label: string, x?: string | null) => (x ? `${label} · ${x}` : label);
  const options = (list: string[], none: string, current: string, name = (x: string) => x) => [{ value: "", label: none }, ...[...new Set([...list, current].filter(Boolean))].map((x) => ({ value: x, label: name(x) }))];
  return (
    <>
      <Select className={className} label={t("cModel")} value={value.model} options={options(models.map((m) => m.value), named(t("cDefaultModel"), byDefault.model), value.model, (v) => models.find((m) => m.value === v)?.name ?? v)}
        onChange={(m) => onChange({ model: m, ...(value.effort && !models.find((x) => x.value === m)?.efforts?.includes(value.effort) ? { effort: "" } : {}) })} />
      {(efforts.length > 0 || value.effort) && <Select className={className} label={t("cEffort")} value={value.effort} options={options(efforts, named(t("cDefaultEffort"), byDefault.effort), value.effort)} onChange={(effort) => onChange({ effort })} />}
      {value.mode && <Select<ChatMode> className={className} label={t("cMode")} value={value.mode} options={modesOf(agent).map((m) => ({ value: m, label: t(MODES[m]) }))} onChange={(mode) => onChange({ mode })} />}
    </>
  );
}

type Told = Pick<Conversation, "agent" | "model"> & Partial<Conversation>;
function InfoBar({ c, info }: { c: Told; info?: AgentInfo }) {
  const t = useT();
  const lang = useLang();
  const used = c.context && c.context_window ? Math.min(100, Math.round((c.context / c.context_window) * 100)) : null;
  const model = info?.models.find((m) => m.value === c.model)?.name ?? (c.model || defaultsOf(info).model);
  return (
    <div className="infobar">
      <span className="infobar-ai"><AgentMark agent={c.agent} size={22} /> {AGENTS[c.agent].name}{model && <small>{model}</small>}</span>
      {c.branch && <span title={c.cwd && t("iFolder", { d: c.cwd })}><GitBranch size={12} /> {c.branch}</span>}
      {used !== null && <UsePill value={used} title={t("iContextHint", { u: compact(c.context!, lang), w: compact(c.context_window!, lang) })}>{t("iContext")}</UsePill>}
      <span className="grow" />
      {info?.limits.map((l, i) => <LimitPill key={i} l={l} />)}
    </div>
  );
}

// ---------------------------------------------------------------- a new one

const LAST_KEY = "hubkeep.chatLast"; // agent, project and models chosen last time
type Last = { agent?: AgentId; project?: number | null; models?: Partial<Record<AgentId, { model: string; effort: string }>> };

/** `embedded`: in a module of the page's project, whose id keeps its draft apart. */
export function NewConversation({ page, go, agents, settings, embedded }: { page: Page; go: (p: Page) => void; agents: Partial<Record<AgentId, AgentInfo>>; settings: Settings; embedded?: number }) {
  const draftKey = embedded ? `new:${embedded}` : "new";
  const t = useT();
  const [last] = useState<Last>(() => JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}"));
  const projects = useLive(api.listProjects);
  const [agent, setAgent] = useState<AgentId>(page.agent ?? last.agent ?? "claude");
  const [project, setProject] = useState<number | null>(page.projectId ?? (page.tab === "none" ? null : last.project ?? null));
  const [models, setModels] = useState(last.models ?? {});
  const [mode, setMode] = useState<ChatMode>(settings.chat_mode);
  const [copy, setCopy] = useState(false);
  const [branch, setBranch] = useState("");
  const [mcp, setMcp] = useState<McpChoice>({});
  const [checking, setChecking] = useState(false);
  const info = agents[agent];
  const choice: Choice & { mode: ChatMode } = { model: "", effort: "", ...models[agent], mode: mode === "plan" && agent === "codex" ? "edits" : mode };
  const list = projects.data?.filter((p) => p.status !== "archived" || p.id === project) ?? [];
  const known = project === null || !projects.data || list.some((p) => p.id === project);

  const check = useCallback(() => {
    setChecking(true);
    refreshAgents().catch((e) => toast(String(e), true)).finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    api.agentsInfo().then((l) => {
      const recent = (a?: string | null) => a && Date.now() - new Date(a).getTime() < 10 * 60_000;
      if (AGENT_IDS.some((id) => { const a = l.find((x) => x.agent === id); return !recent(a?.checked_at) || a?.error || !a?.defaults; })) check();
    });
  }, [check]);

  const send = async (text: string, files: Upload[]) => {
    const p = known ? project : null;
    const id = await api.createConversation({ project_id: p, agent, ...choice, branch: copy && p !== null ? branch.trim() : null, mcp, text, files });
    localStorage.setItem(LAST_KEY, JSON.stringify({ agent, project: p, models } satisfies Last));
    drafts.delete(draftKey);
    go({ name: "chat", chatId: id });
  };
  return (
    <div className={`convo new ai-${agent}`}>
      <div className="new-inner">
        <h1><AgentMark agent={agent} size={34} /> {t("cHello")}</h1>
        <div className="agent-picks" role="radiogroup" aria-label={t("cAgent")}>
          {AGENT_IDS.map((id) => {
            const a = agents[id];
            const state = checking && !a?.models.length ? "cChecking" : a?.error ? problemKind(a.error) ?? "cProblem" : a?.models.length ? "cReady" : "cChecking";
            return (
              <button key={id} role="radio" aria-checked={id === agent} className={`agent-pick ai-${id} ${id === agent ? "on" : ""}`} onClick={() => setAgent(id)}>
                <AgentMark agent={id} size={30} />
                <span><b>{AGENTS[id].name}</b><small className={a?.error ? "bad" : ""}>{t(state)}</small></span>
              </button>
            );
          })}
        </div>
        {info?.error && <div className="notice danger new-problem"><Problem agent={agent} error={info.error} /><button className="btn small" disabled={checking} onClick={check}>{checking ? <Spinner /> : <RefreshCw size={13} />} {t("cRecheck")}</button></div>}
        <div className="new-where">
          {!embedded && <Select<number | null> label={t("project")} value={known ? project : null} onChange={(p) => { setProject(p); setMcp({}); }}
            options={[{ value: null, label: <span className="row gap"><Bot size={16} /> {t("cNoProject")}</span> }, ...list.map((p) => ({ value: p.id, label: <span className="row gap"><ProjectLogo name={p.name} size={18} project={p} /> {p.name}</span> }))]} />}
          {known && project !== null && (
            <div className="segmented" role="group" aria-label={t("cFolder")}>
              <button className={copy ? "" : "on"} aria-pressed={!copy} onClick={() => setCopy(false)}><FolderOpen size={14} /> {t("cMain")}</button>
              <button className={copy ? "on" : ""} aria-pressed={copy} onClick={() => setCopy(true)}><FolderGit2 size={14} /> {t("cWorktree")}</button>
            </div>
          )}
          {copy && known && project !== null && <input className="mono" autoFocus value={branch} placeholder="feat/…" aria-label={t("cBranch")} title={t("cBranch")} onChange={(e) => setBranch(e.target.value)} />}
        </div>
        <Composer draftKey={draftKey} quiet={!!embedded} initial={page.draft} agent={agent} placeholder={t("cPlaceholder", { a: AGENTS[agent].name })} disabled={copy && project !== null && !branch.trim()} onSend={send}>
          <Choices agent={agent} info={info} value={choice} onChange={({ mode: m, ...rest }) => { if (m) setMode(m); if (Object.keys(rest).length) setModels({ ...models, [agent]: { model: choice.model, effort: choice.effort, ...rest } }); }} />
          <McpPicker agent={agent} project={known ? project : null} value={mcp} onChange={setMcp} />
        </Composer>
        <InfoBar c={{ agent, model: choice.model, branch: copy && known && project !== null ? branch.trim() : null }} info={info} />
      </div>
    </div>
  );
}
