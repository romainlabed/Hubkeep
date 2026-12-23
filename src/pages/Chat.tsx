import { listen } from "@tauri-apps/api/event";
import { ArrowUp, Bot, Check, ChevronDown, ChevronRight, CircleDollarSign, Coins, Copy, FolderGit2, FolderOpen, GitBranch, Hourglass, Image, Paperclip, RefreshCw, Square, Timer, X } from "lucide-react";
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useFileDrop } from "../components/Capture";
import { Select, toast } from "../components/controls";
import { RichMarkdown } from "../components/Readme";
import type { Page } from "../components/Shell";
import { McpPicker, type McpChoice } from "../components/Servers";
import { useSlashTools } from "../components/slashTools";
import { Empty, ErrorLine, ProjectLogo, Spinner } from "../components/ui";
import { api, HUB_SERVER, toUploads, type AgentCommand, type AgentId, type AgentInfo, type Ask, type ChatBar, type ChatBarItem, type ChatMode, type Conversation, type ConversationData, type Entry, type Question, type Settings, type Upload } from "../lib/api";
import { AGENT_IDS, AgentLogo, AgentMark, AGENTS, bubbles, defaultsOf, LimitPill, problemKind, refreshAgents, useAgents, UsePill, useWhole } from "../lib/agents";
import { compact, precise, usd } from "../lib/format";
import { useAction, useLive } from "../lib/hooks";
import { useLang, useT, type Key, type Lang } from "../lib/i18n";

const MODES: Record<ChatMode, Key> = { ask: "mAsk", edits: "mEdits", auto: "mAuto", bypass: "mBypass", plan: "mPlan" };
const MODE_HINTS: Record<ChatMode, Key> = { ask: "mAskHint", edits: "mEditsHint", auto: "mAutoHint", bypass: "mBypassHint", plan: "mPlanHint" };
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
    if (!root.current || !ready) return;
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

type Change = { id: number; conversation?: Conversation; asks?: Ask[]; entry?: Entry; worked_ms?: number; delta?: { key: string; kind: Entry["kind"]; text: string; at: number } };

type Shown = ConversationData & { start: number }; // when the turn would have begun, had it never waited for the user
const startOf = (worked: number) => Date.now() - worked;

function apply(d: Shown, c: Change): Shown {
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
  return { ...d, conversation: c.conversation ?? d.conversation, asks: c.asks ?? d.asks, start: c.worked_ms === undefined ? d.start : startOf(c.worked_ms) };
}

function useConversation(id: number) {
  const [data, setData] = useState<Shown | null>(null);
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
      setData((early ?? []).reduce(apply, { ...d, start: startOf(d.worked_ms) }));
      early = null;
    }, (e) => live && setError(String(e)));
    return () => { live = false; un.then((f) => f()); };
  }, [id]);
  return { data, error };
}

// ---------------------------------------------------------------- one conversation

const PAGE = 200; // entries drawn at first: a resumed session may hold thousands

/** `embedded`: one of several on a canvas, it does not take the keyboard by itself. */
export function ConversationView({ id, agents, go, embedded, folded, onInfo, onReset, onSent }: {
  id: number; agents: Partial<Record<AgentId, AgentInfo>>; go: (p: Page) => void;
  embedded?: boolean; onInfo?: (i: { title: string; state: string }) => void; onReset?: () => void;
  folded?: boolean; onSent?: () => void; // the orchestrator folded: nothing but the input
}) {
  const t = useT();
  const bar = useContext(ChatBarContext);
  const { data, error } = useConversation(id);
  const root = useRef<HTMLDivElement>(null);
  useOnScreen(id, root, !!data && !folded);
  const { title, state } = data?.conversation ?? {};
  useEffect(() => { if (title && state) onInfo?.({ title, state }); }, [title, state, onInfo]);
  const [shown, setShown] = useState(PAGE);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const busy = data?.conversation.state === "working" || data?.conversation.state === "waiting";
  const busyRef = useRef(busy);
  const commands = useCommands(data?.conversation.agent, data?.conversation.cwd, agents);
  busyRef.current = busy;
  const patch = (p: Parameters<typeof api.updateConversation>[1]) => api.updateConversation(id, p).catch((e) => toast(String(e), true));
  const hide = data?.conversation.role === "orchestrator" ? HUB_SERVER : undefined;
  const { tools, modal } = useSlashTools({
    agent: data?.conversation.agent ?? "claude", project: data?.conversation.project_id ?? null, convo: id, hide,
    mcp: JSON.parse(data?.conversation.mcp ?? "{}"), onMcp: (mcp) => patch({ mcp }),
    onSkill: () => data?.conversation.agent === "antigravity" && patch({ restart: true }), // it reads its skills when it starts
  });

  useLayoutEffect(() => {
    if (folded) stick.current = true; // the log is gone: it comes back on the last message
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [data, folded]);
  useEffect(() => {
    // before the others: a menu or a window that is open takes Escape for itself
    const k = (e: KeyboardEvent) => {
      if (embedded && !root.current?.contains(document.activeElement)) return;
      if (e.key === "Escape" && busyRef.current && !document.querySelector(".modal-backdrop, .popover, .chat-rename, .slash-menu")) api.interruptConversation(id);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [id, embedded]);

  if (error) return <Empty icon={<Bot size={28} />}>{error} {onReset && <button className="btn small" onClick={onReset}>{t("cNew")}</button>}</Empty>;
  if (!data) return null;
  const { conversation: c, entries, asks } = data;
  const name = AGENTS[c.agent].name;
  const hidden = Math.max(0, entries.length - shown);
  const choice: Choice = c.role === "orchestrator" ? { model: c.model, effort: c.effort } : c;
  const clear = onReset ?? (() => go({ name: "chat", projectId: c.project_id ?? undefined, tab: c.project_id ? undefined : "none", agent: c.agent }));
  return (
    <div className={`convo ai-${c.agent}`} ref={root}>
      {!folded && <header className="convo-head">
        <AgentMark agent={c.agent} size={24} />
        <h1 title={c.title}>{c.title}</h1>
        {c.project_id && <button className="link small row gap" onClick={() => go({ name: "project", projectId: c.project_id! })}><ProjectLogo name={c.project_name ?? "?"} size={18} project={{ id: c.project_id, color: c.project_color, logo_path: c.project_logo }} /> {c.project_name}</button>}
      </header>}
      {!folded && <div className="convo-scroll" ref={scroll} onScroll={(e) => { const s = e.currentTarget; stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60; }}>
        <div className="convo-log">
          {hidden > 0 && <button className="btn small ghost" onClick={() => { stick.current = false; setShown(shown + PAGE); }}>{t("cEarlier", { n: hidden })}</button>}
          {entries.slice(hidden).map((e) => <EntryView key={e.key} e={e} agent={c.agent} cwd={c.cwd} projectId={c.project_id ?? undefined} />)}
          {asks.map((a) => <AskCard key={a.id} ask={a} c={c} />)}
          {c.state === "working" && <p className="convo-busy" role="status"><span className={`glyph ai-${c.agent}`}><AgentLogo agent={c.agent} /></span> {t("cBusy", { a: name })} <Elapsed start={data.start} /></p>}
        </div>
      </div>}
      <Composer draftKey={String(id)} slash={slashOf(t, c.agent, agents[c.agent], commands, tools, choice, patch, clear)} quiet={embedded} agent={c.agent} busy={busy} onStop={() => api.interruptConversation(id)}
        onSend={async (text, files) => { stick.current = true; await api.sendMessage(id, text, files); onSent?.(); }}
        placeholder={folded ? t("oPlaceholder") : busy ? t("cQueue", { a: name }) : t("cPlaceholder", { a: name })}>
        {!folded && <>
          <Choices agent={c.agent} info={agents[c.agent]} value={choice} onChange={patch} />
          <McpPicker agent={c.agent} project={c.project_id} hide={hide} value={JSON.parse(c.mcp)} onChange={(mcp) => patch({ mcp })} />
        </>}
      </Composer>
      {!folded && <InfoBar c={c} info={agents[c.agent]} total={totalOf(entries)} bar={bar} />}
      {modal}
    </div>
  );
}

/** Seconds going by while the agent works. */
function Elapsed({ start }: { start: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(i); }, []);
  return <span className="elapsed">{precise(Math.max(0, Date.now() - start))}</span>;
}

const dollars = (n: number, lang: Lang) => (n < 0.01 ? `< ${usd(0.01, lang)}` : usd(n, lang));

/** "2 min 14 s · 45 k tokens · 0,32 $", without what the agent does not tell. */
function Used({ ms, tokens, cost }: { ms: number; tokens: number; cost: number }) {
  const t = useT();
  const lang = useLang();
  const parts = [ms > 0 && precise(ms), tokens > 0 && t("uTokens", { n: compact(tokens, lang) }), cost > 0 && <b>{dollars(cost, lang)}</b>].filter(Boolean);
  return <>{parts.map((p, i) => <Fragment key={i}>{i > 0 && " · "}{p}</Fragment>)}</>;
}

const Glyph = ({ children }: { children: React.ReactNode }) => <span className="glyph" aria-hidden>{children}</span>;

const EntryView = memo(function EntryView({ e, agent, cwd, projectId }: { e: Entry; agent: AgentId; cwd: string; projectId?: number }) {
  const t = useT();
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const d = e.data;
  switch (e.kind) {
    case "user":
      // written by Hubkeep: the agents an orchestrator waited for
      if (d.auto) return <div className="line notice-line"><Glyph>⎿</Glyph><div>{t("oReport")}{d.text?.split("\n").filter((l) => l.startsWith("#")).map((l) => <div key={l}>{l}</div>)}</div></div>;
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
    case "turn":
      return <div className="turn-end" title={d.tokens ? [t("uDetail", { i: compact(d.input ?? 0, lang), c: compact(d.cached ?? 0, lang), o: compact(d.output ?? 0, lang) }), d.cost && t("uCost")].filter(Boolean).join("\n") : undefined}><Used ms={d.ms ?? 0} tokens={d.tokens ?? 0} cost={d.cost ?? 0} /></div>;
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

export function AskOptions({ options, picked, disabled, onPick }: { options: Question["options"]; picked: string[]; disabled: boolean; onPick: (label: string) => void }) {
  return options?.map((o) => (
    <button key={o.label} className={`ask-option ${picked.includes(o.label) ? "on" : ""}`} aria-pressed={picked.includes(o.label)} disabled={disabled} onClick={() => onPick(o.label)}>
      <b>{o.label}</b>{o.description && <span>{o.description}</span>}
    </button>
  ));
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
            <AskOptions options={q.options} picked={now} disabled={busy} onPick={pick} />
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

/** Something to choose after a "/": sent to the agent as it is, unless Hubkeep does it itself (`run`, or one of `options`). */
export type Slash = { name: string; description: string; hint?: string; run?: () => void; options?: SlashOption[]; open?: () => void; loading?: boolean };
/** `write`: put in the message instead; `stay`: the menu stays open; `key`: when names can repeat. */
export type SlashOption = { name: string; description: string; on: boolean; run?: () => void; write?: string; stay?: boolean; group?: string; key?: string };

// done by Hubkeep, or only of use in a terminal
const NOT_HERE = new Set(["model", "effort", "clear", "mcp", "skills", "rename", "color", "focus", "agents", "heapdump", "workflow-launch-exec", "extra-usage"]);

export function slashOf(t: ReturnType<typeof useT>, agent: AgentId, info: AgentInfo | undefined, commands: AgentCommand[], tools: Slash[], value: Choice, onChange: (p: Partial<Choice>) => void, onClear?: () => void): Slash[] {
  const d = defaultsOf(info, value.model);
  const pick = <K extends keyof Choice>(k: K, v: Choice[K], name: string, description = "") => ({ name, description, on: value[k] === v, run: () => onChange(k === "model" ? withModel(info, value, v as string) : { [k]: v }) });
  return [
    ...(onClear ? [{ name: "clear", description: t("sClear"), run: onClear }] : []),
    { name: "model", description: t("sModel"), options: [pick("model", "", t("cDefaultModel"), d.model), ...(info?.models ?? []).map((m) => pick("model", m.value, m.name))] },
    ...(d.efforts?.length ? [{ name: "effort", description: t("sEffort"), options: [pick("effort", "", t("cDefaultEffort"), d.effort ?? ""), ...d.efforts.map((e) => pick("effort", e, e))] }] : []),
    ...(value.mode ? [{ name: "permissions", description: t("sPermissions"), options: modesOf(agent).map((m) => pick("mode", m, t(MODES[m]), t(MODE_HINTS[m]))) }] : []),
    ...(value.mode && agent !== "codex" ? [{ name: "plan", description: t("sPlan"), run: () => onChange({ mode: "plan" }) }] : []),
    ...tools,
    ...commands.filter((c) => !NOT_HERE.has(c.name)),
  ];
}

/** Claude's commands in a folder ("" = no project). The other agents do not tell theirs. */
export function useCommands(agent: AgentId | undefined, cwd: string | undefined, agents: Partial<Record<AgentId, AgentInfo>>) {
  const [list, setList] = useState<AgentCommand[]>([]);
  useEffect(() => {
    let live = true;
    if (agent === "claude" && cwd !== undefined) api.agentCommands(cwd).then((l) => live && setList(l), () => {});
    else setList([]);
    return () => { live = false; };
  }, [agent, cwd, agents]); // `agents` is read again when a conversation learns its commands
  return list;
}

/** What fits the text being typed: names while it is "/na", then the options of a command of ours. */
function slashRows(slash: Slash[], text: string): { of?: Slash; rows: (Slash | SlashOption)[] } {
  const [, name, rest] = /^\/(\S*)(?: (.*))?$/.exec(text) ?? [];
  if (name === undefined) return { rows: [] };
  const fits = <T extends { name: string; group?: string }>(list: T[], q: string) => {
    const rank = (n: string) => (n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3);
    const ranked = list.map((x) => ({ x, r: rank(x.name.toLowerCase()) })).filter((x) => x.r < 3);
    return (list[0]?.group ? ranked : ranked.sort((a, b) => a.r - b.r)).map((x) => x.x);
  };
  if (rest === undefined) return { rows: fits(slash, name.toLowerCase()) };
  const of = slash.find((c) => c.options && c.name === name);
  return { of, rows: of ? fits(of.options!, rest.trim().toLowerCase()) : [] };
}

export function Composer({ draftKey, slash = [], initial, agent, busy, disabled, quiet, placeholder, onSend, onStop, children }: {
  draftKey: string; slash?: Slash[]; quiet?: boolean; initial?: string; agent: AgentId; busy?: boolean; disabled?: boolean; placeholder: string;
  onSend: (text: string, files: Upload[]) => Promise<void>; onStop?: () => void; children?: React.ReactNode;
}) {
  const t = useT();
  const [text, setText] = useState(initial ?? drafts.get(draftKey)?.text ?? "");
  const [files, setFiles] = useState<Upload[]>(drafts.get(draftKey)?.files ?? []);
  const { busy: sending, error, run } = useAction();
  const picker = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const add = useCallback((f: Upload[]) => setFiles((x) => [...x, ...f]), []);
  const drop = useFileDrop(add);
  useEffect(() => { drafts.set(draftKey, { text, files }); }, [draftKey, text, files]);
  const [shut, setShut] = useState<string | null>(null); // the text for which the menu was closed
  const [cursor, setCursor] = useState<string | null>(null); // by key: the list may change under it
  const menu = useRef<HTMLDivElement>(null);
  const { of, rows: fitting } = slashRows(slash, text);
  const rows = shut === text ? [] : fitting;
  const keyOf = (r: Slash | SlashOption) => ("key" in r && r.key) || r.name;
  const active = Math.max(0, rows.findIndex((r) => keyOf(r) === cursor));
  const write = (x: string) => { setText(x); setCursor(null); setShut(null); };
  const openRef = useRef(of?.open);
  openRef.current = of?.open;
  useEffect(() => { openRef.current?.(); }, [of?.name]);
  useEffect(() => { menu.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" }); }, [active, text]);
  // a command of ours is not a message for the agent
  const ready = !sending && !disabled && !of && (!!text.trim() || files.length > 0);
  const send = (what = text) => !sending && !disabled && run(async () => {
    await onSend(what, files);
    drafts.delete(draftKey);
    setText("");
    setFiles([]);
  });
  const choose = (r: Slash | SlashOption, complete = false) => {
    if ("write" in r && r.write) { write(r.write); area.current?.focus(); }
    else if (r.run) {
      if ("stay" in r && r.stay) setCursor(keyOf(r));
      else write("");
      r.run();
    }
    else if (("options" in r && r.options) || complete || ("hint" in r && r.hint && text !== `/${r.name}`)) { write(`/${r.name} `); area.current?.focus(); }
    else send(`/${r.name}`);
  };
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
      {(rows.length > 0 || (of?.loading && shut !== text)) && (
        <div ref={menu} id={menuId} className="slash-menu" role="listbox" aria-label={t("sMenu")} onMouseDown={(e) => e.preventDefault()}>
          {!rows.length && <p><Spinner /></p>}
          {rows.map((r, i) => (
            <Fragment key={keyOf(r)}>
            {"group" in r && r.group && r.group !== (rows[i - 1] as SlashOption | undefined)?.group && <p role="presentation">{r.group}</p>}
            <div id={`${menuId}-${i}`} role="option" aria-selected={i === active} className={i === active ? "active" : ""} onMouseMove={() => setCursor(keyOf(r))} onClick={() => choose(r)}>
              <b>{of ? r.name : `/${r.name}`}{"hint" in r && r.hint && <i> {r.hint}</i>}</b>
              <span>{r.description}</span>
              {"on" in r && r.on && <Check size={14} />}
            </div>
            </Fragment>
          ))}
        </div>
      )}
      <div className="composer-text">
        <span className="glyph" aria-hidden>❯</span>
        <textarea ref={area} autoFocus={!quiet} rows={1} value={text} placeholder={placeholder} aria-label={placeholder} onChange={(e) => write(e.target.value)}
          aria-controls={rows.length ? menuId : undefined} aria-activedescendant={rows.length ? `${menuId}-${active}` : undefined}
          onKeyDown={(e) => {
            if (rows.length && !e.nativeEvent.isComposing) {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              const done = step ? () => setCursor(keyOf(rows[(active + step + rows.length) % rows.length]))
                : e.key === "Escape" ? () => { e.stopPropagation(); setShut(text); }
                : e.key === "Tab" && !e.shiftKey ? () => choose(rows[active], true)
                : e.key === "Enter" && !e.shiftKey ? () => choose(rows[active]) : null;
              if (done) { e.preventDefault(); return done(); }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (ready) send();
            }
          }} />
      </div>
      <div className="composer-bar">
        <input ref={picker} type="file" multiple hidden onChange={async (e) => { const list = Array.from(e.target.files ?? []); e.target.value = ""; add(await toUploads(list)); }} />
        <button className="icon-btn" onClick={() => picker.current?.click()} aria-label={t("addFiles")} title={t("pasteHint")}><Paperclip size={16} /></button>
        {children}
        <span className="grow" />
        {busy && <button className="icon-btn" onClick={onStop} title={t("cStop")} aria-label={t("cStop")}><Square size={13} fill="currentColor" /></button>}
        <button className="send" disabled={!ready} onClick={() => send()} aria-label={t("send")} title={t("send")}>{sending ? <Spinner /> : <ArrowUp size={17} />}</button>
      </div>
    </div>
  );
}

type Choice = { model: string; effort: string; mode?: ChatMode };

/** Another model, and the default effort when it does not know the one chosen. */
const withModel = (info: AgentInfo | undefined, value: Choice, model: string): Partial<Choice> =>
  ({ model, ...(value.effort && !info?.models.find((x) => x.value === model)?.efforts?.includes(value.effort) ? { effort: "" } : {}) });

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
        onChange={(m) => onChange(withModel(info, value, m))} />
      {(efforts.length > 0 || value.effort) && <Select className={className} label={t("cEffort")} value={value.effort} options={options(efforts, named(t("cDefaultEffort"), byDefault.effort), value.effort)} onChange={(effort) => onChange({ effort })} />}
      {value.mode && <Select<ChatMode> className={className} label={t("cMode")} value={value.mode} options={modesOf(agent).map((m) => ({ value: m, label: t(MODES[m]), hint: t(MODE_HINTS[m]) }))} onChange={(mode) => onChange({ mode })} />}
    </>
  );
}

type Told = Pick<Conversation, "agent" | "model"> & Partial<Conversation>;
/** Since the conversation began. The agent's own total also has what was done in a terminal. */
function totalOf(entries: Entry[]) {
  const all = { ms: 0, tokens: 0, cost: 0 };
  let told: Entry["data"]["total"];
  for (const { kind, data: d } of entries) {
    if (kind !== "turn") continue;
    all.ms += d.ms ?? 0;
    all.tokens += d.tokens ?? 0;
    all.cost += d.cost ?? 0;
    told = d.total ?? told;
  }
  return { ms: all.ms, tokens: Math.max(all.tokens, told?.tokens ?? 0), cost: Math.max(all.cost, told?.cost ?? 0) };
}

/** Set in App from the settings, so that a change shows at once behind them. */
export const ChatBarContext = createContext<ChatBar | null>(null);

const Bubble = (p: React.ComponentProps<"span">) => <span ref={useWhole()} {...p} />;

const BAR_ICONS = { branch: GitBranch, time: Timer, tokens: Coins, cost: CircleDollarSign };
const BAR_WORDS = { branch: "bBranch", time: "bTime", tokens: "bTokens", cost: "bCost" } as const;

/** What is known of a conversation, arranged as the user wants. */
export function InfoBar({ c, info, total, bar }: { c: Told; info?: AgentInfo; total?: ReturnType<typeof totalOf>; bar: ChatBar | null }) {
  const t = useT();
  const lang = useLang();
  if (!bar) return null;
  const used = c.context && c.context_window ? Math.min(100, Math.round((c.context / c.context_window) * 100)) : null;
  const model = info?.models.find((m) => m.value === c.model)?.name ?? (c.model || defaultsOf(info).model);
  const show = (x: ChatBarItem) => {
    const look = `bubble-${x.bubble} ${x.color ? "own" : ""} ${x.join ? "join" : ""}`;
    const style = (x.color ? { "--m": x.color } : undefined) as React.CSSProperties | undefined;
    const value = (id: keyof typeof BAR_ICONS, v: string, title?: string) => {
      const Icon = BAR_ICONS[id];
      return <Bubble className={look} style={style} title={title}>{x.icon && <Icon size={13} aria-hidden />}<b>{v}</b>{x.words && <small>{t(BAR_WORDS[id])}</small>}</Bubble>;
    };
    switch (x.id) {
      case "agent": return <Bubble className={`infobar-ai ${look}`} style={style} title={[AGENTS[c.agent].name, model].filter(Boolean).join(" · ")}>{x.icon && <AgentMark agent={c.agent} size={22} />}<b>{AGENTS[c.agent].name}</b>{x.words && model && <small>{model}</small>}</Bubble>;
      case "branch": return c.branch && value("branch", c.branch, [c.branch, c.cwd && t("iFolder", { d: c.cwd })].filter(Boolean).join("\n"));
      case "context": return used !== null && <UsePill className={look} color={x.color} value={used} look={x.gauge} title={t("iContextHint", { u: compact(c.context!, lang), w: compact(c.context_window!, lang) })}>{x.words && t("iContext")}</UsePill>;
      case "time": return !!total?.ms && value("time", precise(total.ms), `${t("bTime")} · ${t("uTotal")}`);
      case "tokens": return !!total?.tokens && value("tokens", compact(total.tokens, lang), `${t("bTokens")} · ${t("uTotal")}`);
      case "cost": return !!total?.cost && value("cost", dollars(total.cost, lang), `${t("bCost")} · ${t("uTotal")}\n${t("uCost")}`);
      case "quotas": return info?.limits.map((l, i) => <LimitPill key={i} className={look} color={x.color} l={l} look={x.gauge} words={x.words} reset={x.reset} />);
    }
  };
  const side = (s: "left" | "right") => bar.items.filter((x) => x.side === s).map((x) => <Fragment key={x.id}>{show(x)}</Fragment>);
  return <div className={`infobar ai-${c.agent}`} {...bubbles(bar.size, bar.even)}>{side("left")}<span className="grow" />{side("right")}</div>;
}

// ---------------------------------------------------------------- a new one

const LAST_KEY = "hubkeep.chatLast"; // agent, project and models chosen last time
type Last = { agent?: AgentId; project?: number | null; models?: Partial<Record<AgentId, { model: string; effort: string }>> };

/** `embedded`: in a module of the page's project, whose id keeps its draft apart. */
export function NewConversation({ page, go, agents, settings, embedded, draftKey = embedded ? `new:${embedded}` : "new" }: { page: Page; go: (p: Page) => void; agents: Partial<Record<AgentId, AgentInfo>>; settings: Settings; embedded?: number; draftKey?: string }) {
  const t = useT();
  const bar = useContext(ChatBarContext);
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
  const commands = useCommands(agent, projects.data?.find((p) => p.id === project)?.path ?? "", agents);
  const change = ({ mode: m, ...rest }: Partial<Choice>) => { if (m) setMode(m); if (Object.keys(rest).length) setModels({ ...models, [agent]: { model: choice.model, effort: choice.effort, ...rest } }); };
  const list = projects.data?.filter((p) => p.status !== "archived" || p.id === project) ?? [];
  const known = project === null || !projects.data || list.some((p) => p.id === project);

  const { tools, modal } = useSlashTools({ agent, project: known ? project : null, later: copy && project !== null, mcp, onMcp: setMcp });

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
    go({ name: "chat", chatId: id, projectId: p ?? undefined });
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
        <Composer draftKey={draftKey} slash={slashOf(t, agent, info, commands, tools, choice, change)} quiet={!!embedded} initial={page.draft} agent={agent} placeholder={t("cPlaceholder", { a: AGENTS[agent].name })} disabled={copy && project !== null && !branch.trim()} onSend={send}>
          <Choices agent={agent} info={info} value={choice} onChange={change} />
          <McpPicker agent={agent} project={known ? project : null} value={mcp} onChange={setMcp} />
        </Composer>
        <InfoBar c={{ agent, model: choice.model, branch: copy && known && project !== null ? branch.trim() : null }} info={info} bar={bar} />
        {modal}
      </div>
    </div>
  );
}
