import { openUrl } from "@tauri-apps/plugin-opener";
import { BarChart3, Bot, Code2, FileText, Frame, GitPullRequest, LayoutGrid, ListTodo, MessageCircleQuestion, MessagesSquare, StickyNote, Terminal } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { AGENTS } from "../lib/agents";
import { api, type AgentId, type AgentInfo, type CanvasModule, type Item, type ModuleConfig, type ModuleKind, type Project, type Settings } from "../lib/api";
import { eventMeta } from "../lib/events";
import { timeAgo } from "../lib/format";
import { useLive } from "../lib/hooks";
import { useLang, useT, type Key } from "../lib/i18n";
import { ConversationView, NewConversation } from "../pages/Chat";
import { HealthLine } from "../pages/Projects";
import { Board, STATUS_ICON } from "./Backlog";
import { BlocksModule, HtmlModule } from "./Blocks";
import { Donut, RankBars, TimeChart } from "./charts";
import { Select } from "./controls";
import { QuestionsModule } from "./Questions";
import { RichMarkdown } from "./Readme";
import { SessionCard } from "./Sessions";
import type { Page } from "./Shell";
import { Empty, ErrorLine, Spinner } from "./ui";
import { addDays, Calendar, dayKey, listDays, rank, shortDay, sum, toDate, useMetrics, type Metric } from "./usage";

const TerminalView = lazy(() => import("./TerminalView"));

export const MODULE_ICON: Record<ModuleKind, ReactElement> = {
  chat: <MessagesSquare size={15} />, terminal: <Terminal size={15} />, agents: <Bot size={15} />, backlog: <ListTodo size={15} />, chart: <BarChart3 size={15} />,
  info: <FileText size={15} />, note: <StickyNote size={15} />, blocks: <LayoutGrid size={15} />, html: <Code2 size={15} />, scene: <Frame size={15} />,
  questions: <MessageCircleQuestion size={15} />,
};

export function moduleLabel(m: CanvasModule, t: (k: Key) => string): string {
  if (m.title) return m.title;
  if (m.kind === "terminal") return m.config.program === "shell" ? t("wShell") : AGENTS[(m.config.program as AgentId) ?? "claude"].name;
  if (m.kind === "info") return t({ readme: "wReadme", git: "wGit", events: "events" }[m.config.show ?? "readme"] as Key);
  return t(`w_${m.kind}` as Key);
}

export type Info = { title: string; state: string };
type Props = {
  m: CanvasModule; project: Project; settings: Settings; agents: Partial<Record<AgentId, AgentInfo>>; zoomed: boolean;
  go: (p: Page) => void; set: (c: ModuleConfig) => void; onInfo: (id: number, i: Info | null) => void; onFocus: (id: number) => void;
};

export function ModuleBody(p: Props) {
  const { m, project, set } = p;
  const c = m.config;
  switch (m.kind) {
    case "chat": return <ChatModule {...p} />;
    case "terminal": return <Suspense fallback={<Spinner />}><TerminalView id={m.id} zoomed={p.zoomed} onFocus={() => p.onFocus(m.id)} /></Suspense>;
    case "agents": return <AgentsModule project={project.id} />;
    case "backlog": return <BacklogModule project={project.id} columns={c.columns ?? ["todo", "doing", "review"]} set={set} />;
    case "chart": return <ChartModule project={project.id} c={c} set={set} height={m.h} go={p.go} />;
    case "info": return <InfoModule project={project} show={c.show ?? "readme"} set={set} dormantDays={p.settings.dormant_days} />;
    case "note": return <NoteModule text={c.text ?? ""} project={project.id} set={set} />;
    case "blocks": return <BlocksModule project={project.id} blocks={c.blocks ?? []} height={m.h} />;
    case "html": return <HtmlModule project={project.id} title={m.title || "HTML"} html={c.html ?? ""} queries={c.queries ?? {}} />;
    case "questions": return <QuestionsModule key={JSON.stringify(c.questions)} m={m} project={project.id} />;
    case "scene": return null; // a frame, drawn by the canvas
  }
}

function ChatModule({ m, project, settings, agents, go, set, onInfo }: Props) {
  const id = m.config.conversation_id;
  const info = useCallback((i: Info) => onInfo(m.id, i), [m.id, onInfo]);
  const reset = () => { onInfo(m.id, null); set({ conversation_id: null }); };
  if (id) return <ConversationView key={id} id={id} embedded agents={agents} go={go} onInfo={info} onReset={reset} />;
  return <NewConversation key={m.config.draft} embedded={m.id} agents={agents} settings={settings} page={{ name: "chat", projectId: project.id, agent: m.config.agent, draft: m.config.draft ?? undefined }}
    go={(p) => (p.chatId ? set({ conversation_id: p.chatId, draft: null }) : go(p))} />;
}

function AgentsModule({ project }: { project: number }) {
  const t = useT();
  const { data, error } = useLive(api.dashboard);
  if (!data) return <ErrorLine error={error} />;
  const live = data.sessions.filter((s) => s.project_id === project);
  const recent = data.recent.filter((s) => s.project_id === project).slice(0, 3);
  if (!live.length && !recent.length) return <Empty icon={<Bot size={24} />}>{t("wNoAgents")}</Empty>;
  return (
    <div className="module-pad cards one">
      {live.map((s) => <SessionCard key={s.id} s={s} />)}
      {recent.length > 0 && <h4 className="muted small">{t("gEnded")}</h4>}
      {recent.map((s) => <SessionCard key={s.id} s={s} />)}
    </div>
  );
}

const COLUMNS: Item["status"][] = ["inbox", "todo", "doing", "review", "done"];
function BacklogModule({ project, columns, set }: { project: number; columns: Item["status"][]; set: (c: ModuleConfig) => void }) {
  const t = useT();
  return (
    <div className="module-pad">
      <div className="row gap wrap" role="group" aria-label={t("status")}>
        {COLUMNS.map((s) => {
          const on = columns.includes(s);
          return (
            <button key={s} className={`chip pick ${on ? "on" : ""}`} aria-pressed={on} disabled={on && columns.length === 1}
              onClick={() => set({ columns: COLUMNS.filter((x) => (x === s ? !on : columns.includes(x))) })}>{STATUS_ICON[s]} {t(s)}</button>
          );
        })}
      </div>
      <Board projectId={project} columns={columns} />
    </div>
  );
}

function ChartModule({ project, c, set, height, go }: { project: number; c: ModuleConfig; set: (c: ModuleConfig) => void; height: number; go: (p: Page) => void }) {
  const t = useT();
  const lang = useLang();
  const metrics = useMetrics();
  const type = c.type ?? "time", metric: Metric = c.metric ?? "cost", days = type === "calendar" ? 180 : c.days ?? 14;
  const to = dayKey(new Date()), from = addDays(to, 1 - days);
  const { data, error } = useLive(() => api.stats(from, to, project), [from, to, project]);
  const f = metrics[metric];
  const rows = (data?.days ?? []).filter((r) => r.project === project && r.day >= from);
  const models = rank(rows, (r) => r.model, (r) => r[metric]);
  const colors = (i: number) => `var(--s${(i % 5) + 1})`;
  const named = (m: string) => m || t("wNoModel");
  const nothing = type === "tools" ? !data?.tools.length : !sum(rows, (r) => r[metric]);
  return (
    <div className="module-pad chart-module">
      <div className="row gap wrap">
        <Select className="bare" label={t("wChart")} value={type} onChange={(type) => set({ type })} options={(["time", "models", "tools", "calendar"] as const).map((v) => ({ value: v, label: t(`wc_${v}` as Key) }))} />
        {type !== "tools" && <Select className="bare" label={t("wMetric")} value={metric} onChange={(metric) => set({ metric })} options={(Object.keys(metrics) as Metric[]).map((v) => ({ value: v, label: metrics[v].label }))} />}
        {type !== "calendar" && <Select className="bare" label={t("period")} value={days} onChange={(days) => set({ days })} options={[7, 14, 30, 90].map((v) => ({ value: v, label: `${v} ${t("wDays")}` }))} />}
      </div>
      <ErrorLine error={error} />
      {!data ? <Spinner /> : nothing ? <p className="muted small">{t("wNoData")}</p>
        : type === "time" ? (
          <TimeChart label={f.label} height={Math.max(110, height - 150)} format={f.format} unit={f.unit} series={models.map(([m], i) => ({ id: m, name: named(m), color: colors(i) }))}
            points={listDays(from, to).map((d) => ({ key: d, x: shortDay(d, lang), title: toDate(d).toLocaleDateString(lang), values: models.map(([m]) => sum(rows.filter((r) => r.day === d && r.model === m), (r) => r[metric])) }))} />
        ) : type === "models" ? <Donut label={f.label} format={f.format} parts={models.map(([m, value], i) => ({ key: m, name: named(m), value, color: colors(i) }))} />
        : type === "tools" ? <RankBars rows={data.tools.slice(0, 12).map((x) => ({ key: x.tool, name: x.tool, value: x.uses }))} />
        : <Calendar rows={rows} metric={metric} last={to} days={days} onDay={(tab) => go({ name: "stats", tab })} />}
    </div>
  );
}

function InfoModule({ project: p, show, set, dormantDays }: { project: Project; show: "readme" | "git" | "events"; set: (c: ModuleConfig) => void; dormantDays: number }) {
  const t = useT();
  const lang = useLang();
  const { data, error } = useLive(async () => (show === "readme" ? { readme: await api.projectReadme(p.id) } : show === "events" ? { events: (await api.getProject(p.id)).events.slice(0, 60) } : {}) as { readme?: string | null; events?: Awaited<ReturnType<typeof api.getProject>>["events"] }, [p.id, show]);
  return (
    <div className="module-pad">
      <Select className="bare" label={t("wShow")} value={show} onChange={(show) => set({ show })} options={[{ value: "readme", label: t("wReadme") }, { value: "git", label: t("wGit") }, { value: "events", label: t("events") }]} />
      <ErrorLine error={error} />
      {show === "readme" && data && (data.readme ? <RichMarkdown text={data.readme} projectId={p.id} /> : data.readme === null && <Empty icon={<FileText size={24} />}>{t("noReadme")}</Empty>)}
      {show === "git" && (
        <div className="about">
          <HealthLine p={p} dormantDays={dormantDays} />
          {!p.health?.checked_at && !p.health?.last_commit_at && <p className="muted small">{t("wNoData")}</p>}
          {p.health?.last_commit_msg && <p>{p.health.last_commit_msg}</p>}
          {p.health?.open_prs?.map((pr) => <button key={pr.number} className="link block" onClick={() => openUrl(pr.url)}><GitPullRequest size={13} /> #{pr.number} {pr.title}</button>)}
        </div>
      )}
      {show === "events" && data?.events?.map((e) => {
        const meta = eventMeta(e.kind);
        return (
          <div key={e.id} className={`notif-row tone-${meta.tone}`}>
            <span className="feed-ico">{meta.icon}</span>
            <span className="notif-text"><b>{meta.label[lang === "en" ? 0 : 1]}</b>{e.detail && <span className="clamp">{e.detail}</span>}</span>
            <time>{timeAgo(e.at, lang)}</time>
          </div>
        );
      })}
    </div>
  );
}

function NoteModule({ text, project, set }: { text: string; project: number; set: (c: ModuleConfig) => void }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const last = useRef({ draft, set });
  last.current = { draft, set };
  // leaving the page while writing keeps the note
  useEffect(() => () => { if (last.current.draft !== null) last.current.set({ text: last.current.draft }); }, []);
  if (draft === null && text) {
    return (
      <div className="module-pad note" onDoubleClick={() => setDraft(text)}>
        <RichMarkdown text={text} projectId={project} />
        <button className="link small" onClick={() => setDraft(text)}>{t("edit")}</button>
      </div>
    );
  }
  return <textarea className="note-edit" autoFocus={draft !== null} value={draft ?? ""} placeholder={t("wNoteHint")} aria-label={t("w_note")} onChange={(e) => setDraft(e.target.value)}
    onBlur={() => { if (draft !== null) { set({ text: draft }); setDraft(null); } }} />;
}
