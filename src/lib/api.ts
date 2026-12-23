import { invoke } from "@tauri-apps/api/core";
import type { Page } from "../components/Shell";

export type AgentColors = Record<"waiting" | "working" | "background" | "idle", string>;
export type TopBar = {
  agents: boolean;
  display: "each" | "count" | "both" | "meter";
  shape: "dot" | "square" | "bar" | "diamond" | "logo" | "color";
  overlap: boolean;
  motion: "none" | "pulse" | "halo" | "wave";
  states: string[];
  quotas: boolean;
  quota_agents: string[];
  quota_style: "ring" | "bar" | "fill" | "blocks" | "text";
  quota_logo: boolean;
  quota_name: boolean;
  quota_short: boolean;
  quota_long: boolean;
  quota_reset: boolean;
  quota_rotate: boolean;
  quota_seconds: number;
  quota_size: number;
  quota_even: boolean;
};
export type ChatBarId = "agent" | "branch" | "context" | "time" | "tokens" | "cost" | "quotas";
/** One element of the bar under a conversation. `color`: "" = that of the AI, or of the level for a gauge. `join`: stuck to the next one. */
export type ChatBarItem = {
  id: ChatBarId; side: "left" | "right" | "off";
  bubble: "soft" | "full" | "outline" | "none"; color: string; gauge: TopBar["quota_style"];
  icon: boolean; words: boolean; join: boolean; reset: boolean;
};
/** `items` in order; `size`: height of the bubbles; `even`: all as wide. */
export type ChatBar = { items: ChatBarItem[]; size: number; even: boolean };
export type Settings = {
  theme: "system" | "light" | "dark";
  accent: string;
  language: "fr" | "en";
  density: "comfortable" | "compact";
  font_size: number;
  agent_colors: AgentColors; // by state, wherever an agent is shown
  top_bar: TopBar;
  dashboard_bar: TopBar; // only its quota_* fields and `quotas`
  dashboard_linked: boolean; // the dashboard follows top_bar instead
  widget: boolean; // the window over the Windows taskbar
  widget_bar: TopBar;
  widget_linked: boolean; // it follows top_bar instead
  chat_bar: ChatBar;
  quota_refresh_min: number;
  close_to_tray: boolean;
  autostart: boolean;
  start_minimized: boolean;
  capture_shortcut: string;
  capture_screenshot_shortcut: string;
  capture_keys: string[];
  capture_floating: boolean;
  capture_in_bar: boolean;
  auto_triage: boolean;
  triage_interval_min: number;
  port: number;
  wsl_distro: string;
  roots: string[];
  group_folders: string[];
  ignored_folders: string[];
  session_context: boolean;
  hooks_enabled: boolean;
  mcp_enabled: boolean;
  mcp_disabled_tools: string[];
  shell: string;
  resume_command: string;
  launch_command: string;
  stale_minutes: number;
  chat_mode: ChatMode;
  chat_in_app: boolean;
  orchestrator_max_agents: number;
  assistant_agent: AgentId;
  assistant_model: string;
  assistant_effort: string;
  assistant_summary_model: string;
  assistant_max_use: number;
  auto_summarize: boolean;
  assistant_instructions: string;
  notify_waiting: boolean;
  notify_done: boolean;
  notify_conflict: boolean;
  recap: "off" | "daily" | "weekly";
  recap_hour: number;
  health_interval_min: number;
  dormant_days: number;
  auto_update: boolean;
};


export type Health = {
  last_commit_at?: string;
  last_commit_msg?: string;
  dirty?: number;
  open_prs?: { number: number; title: string; url: string }[];
  missing?: boolean;
  error?: string;
  readme?: string;
  checked_at?: string;
};

export type Project = {
  id: number;
  name: string;
  path: string;
  win_path: string;
  repo_url: string | null;
  lidspace_url: string | null;
  description: string | null;
  status: "active" | "paused" | "archived";
  created_at: string;
  last_activity: string | null;
  health: Health | null;
  color: string | null;
  logo_path: string | null;
  grp: string | null; // group in the tools grid; null: from its folder
  mcp_off: string | null; // JSON: names of the MCP servers off in it
  open_items: number;
  inbox: number;
  active_sessions: number;
  total_sessions: number;
};

export type SessionState = "idle" | "working" | "waiting" | "background" | "ended"; // background: turn over, a shell or subagent still runs

export type Session = {
  id: string;
  project_id: number;
  project_name?: string;
  project_color?: string | null;
  project_logo?: string | null;
  agent: AgentId;
  conversation_id?: number | null; // it runs in the app, in this conversation
  cwd: string;
  branch: string | null;
  state: SessionState;
  task: string | null;
  last_prompt: string | null;
  message: string | null; // what the agent asks, or its last message
  claimed?: string; // JSON list of its tickets, {id, title}
  background: string | null; // JSON list of what still runs
  est_min: number | null; // the agent's estimate for its task, in minutes
  est_max: number | null;
  worked_s: number; // time worked on the task before the current state
  state_since: number | null; // unix seconds
  summary: string | null;
  started_at: string;
  last_event_at: string;
  ended_at: string | null;
};

export type Tokens = { input: number; cache_write: number; cache_read: number; output: number; thinking: number }; // thinking is part of output

/** Read from the session's Claude Code transcripts, subagents included. Costs are API prices in dollars. */
export type SessionUsage = {
  model: string | null;
  effort: string | null;
  fast: boolean;
  version: string | null;
  context: number;
  context_window: number | null;
  tokens: Tokens;
  cost: number;
  cost_complete: boolean; // false: the price of a model is not known
  models: { model: string; tokens: Tokens; cost: number | null; calls: number }[];
  subagents: number;
  subagent_cost: number;
  turns: number;
  active_ms: number;
  tool_calls: number;
  compactions: number;
};

export type HubEvent = { id: number; session_id: string | null; project_id: number | null; project_name?: string; kind: string; detail: string | null; at: string };

export type Item = {
  id: number;
  project_id: number | null;
  project_name: string | null;
  kind: "idea" | "bug" | "improvement" | "task" | "note";
  title: string;
  body: string;
  status: "inbox" | "todo" | "doing" | "review" | "done" | "wontfix";
  priority: "low" | "medium" | "high";
  plan: string | null;
  labels: string[];
  due_date: string | null;
  claimed_by: string | null; // session id of the agent working on it
  comment_count: number;
  created_at: string;
  updated_at: string;
  attachments: { id: number; file_name: string; mime: string }[];
};

/** Latest thing the assistant did (or is doing) on a ticket. */
export type Run = {
  id: number;
  item_id: number;
  parent_item: number | null; // the ticket being triaged when this one was created
  kind: "triage" | "revise" | "plan" | "created";
  prompt: string | null;
  state: "queued" | "running" | "done" | "failed" | "undone";
  step: string | null; // project, code, review or write, then what it is reading
  result: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  can_undo: number;
  title: string;
  item_kind: Item["kind"];
  item_status: Item["status"];
  project_id: number | null;
  project_name: string | null;
};

export type Comment = { id: number; author: string; body: string; at: string };
export type Recap = { id: number; period: string; content: string; at: string };
export type Upload = { name: string; mime: string; data: string };

export type AgentId = "claude" | "codex" | "antigravity";
export type ChatMode = "ask" | "edits" | "auto" | "bypass" | "plan";

/** A conversation with a coding agent, run by the app. */
export type Conversation = {
  id: number;
  project_id: number | null;
  project_name: string | null;
  project_color: string | null;
  project_logo: string | null;
  agent: AgentId;
  title: string;
  cwd: string;
  branch: string | null;
  model: string; // "" = the agent's default
  effort: string;
  mode: ChatMode;
  mcp: string; // JSON, by name: MCP servers turned on or off here only
  state: "idle" | "working" | "waiting" | "error";
  unread: number;
  role: "" | "orchestrator";
  archived: number;
  context: number | null;
  context_window: number | null;
  created_at: string;
  updated_at: string;
};
export type ToolData = { tool: string; act: string; title: string; status: "running" | "done" | "failed"; output?: string; exit?: number; diffs?: { path: string; diff: string }[] };
export type EntryData = Partial<ToolData> & { auto?: boolean; text?: string; code?: string; files?: { name: string; mime: string; path: string }[] } & Partial<TurnData>;
/** What a turn used, and the whole conversation since its beginning, as far as the agent tells. */
export type TurnData = { ms: number; tokens: number; input: number; cached: number; output: number; cost: number | null; total: { tokens: number; cost: number | null } };
/** Something to type after a "/". */
export type AgentCommand = { name: string; description: string; hint: string };
export type Entry = { key: string; kind: "user" | "text" | "thinking" | "tool" | "notice" | "error" | "turn"; data: EntryData; at: string };
export type Question = { id?: string; question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] | null };
export type Ask = { id: string; kind: "permission" | "question" | "plan"; act: "edit" | "command" | "other"; tool: string; detail: string; paths: string[]; questions: Question[] | null };
export type ConversationData = { conversation: Conversation; entries: Entry[]; asks: Ask[]; worked_ms: number };
export type Limit = { minutes: number | null; used: number; resets_at: number | null; name?: string | null };
export type AgentInfo = { agent: AgentId; models: { value: string; name: string; efforts: string[] | null; id?: string; default?: boolean; effort?: string | null }[]; defaults: { model?: string | null; effort?: string | null } | null; limits: Limit[]; limits_at: string | null; error: string | null; checked_at: string | null };

/** What was used over some time by one project with one model ("" for what has no model: time, turns, sessions). */
export type UsageRow = {
  project: number; model: string; cost: number; sub_cost: number; saved: number; unpriced: number; calls: number;
  input: number; cache_write: number; cache_read: number; output: number; thinking: number; tokens: number;
  work_ms: number; turns: number; sessions: number;
};

export type Stats = {
  days: (UsageRow & { day: string })[]; // whole history, every project
  // the rest: only the range and the project asked for
  hours: (UsageRow & { weekday: number; hour: number })[]; // weekday 0 = Sunday
  projects: { id: number; name: string; color: string | null; logo_path: string | null }[];
  tools: { tool: string; uses: number }[];
  sessions: (Session & { cost: number; tokens: number; work_ms: number })[];
  events: { prompts: number; waits: number };
};

export type Dashboard = {
  sessions: Session[];
  recent: Session[];
  events: HubEvent[];
  stats: { inbox: number };
  recap: Recap | null;
  server_error: string | null;
  backlog: { inbox: number; todo: number; doing: number; review: number; done: number };
};

export type Integration = {
  wsl: { distro: string; home: string; error: string | null };
  hooks_installed: boolean;
  port: number;
  server_error: string | null;
  mcp_url: string;
  hook_command: string;
  data_dir: string;
  version: string;
};

export type ModuleKind = "chat" | "terminal" | "agents" | "backlog" | "chart" | "info" | "note" | "blocks" | "html" | "scene" | "questions";
/** Live data of a project, see `query` in workspace.rs. */
export type Query = { source: string; group_by?: string; metric?: string; filter?: Record<string, unknown>; days?: number; limit?: number };
export type Row = Record<string, unknown>;
export type Block = { type: string; title?: string; query?: Query; rows?: Row[]; value?: number | string; max?: number; unit?: string; hint?: string; text?: string; items?: string[]; columns?: string[] };
export type ModuleConfig = {
  conversation_id?: number | null; agent?: AgentId; draft?: string | null; // chat
  program?: AgentId | "shell"; session?: string | null; // terminal
  columns?: Item["status"][]; // backlog
  type?: "time" | "models" | "tools" | "calendar"; metric?: "cost" | "tokens" | "work_ms" | "sessions" | "turns"; days?: number; // chart
  show?: "readme" | "git" | "events"; // info
  text?: string; // note
  order?: number; // scene: its place in the list
  blocks?: Block[]; // blocks
  html?: string; queries?: Record<string, Query>; // html
  questions?: Question[]; answers?: Replies; sent?: string; // questions
};
/** Question -> what was picked and written. */
export type Replies = Record<string, { picked: string[]; text: string }>;
export type CanvasModule = { id: number; kind: ModuleKind; title: string; x: number; y: number; w: number; h: number; z: number; config: ModuleConfig };
export type Workspace = { id: number; name: string; modules: CanvasModule[] };
export type Template = { id: number; name: string; is_default: number; modules: number };
export type ModulePatch = Partial<Pick<CanvasModule, "title" | "x" | "y" | "w" | "h">> & { front?: boolean; config?: ModuleConfig };

/** A copy of a skill: "wsl", "windows" or a project's id, then the folder it is in there. */
export type SkillAt = { owner: string; dir: string; name: string };
export type SkillPlace = { at: SkillAt; hash: string; files: number; agents: AgentId[] };
export type Skill = { name: string; description: string; drift: boolean; places: SkillPlace[] };
/** `here`: owner standing for the copy of the project a conversation works in. */
export type SkillList = { here: string | null; sides: string[]; dirs: string[]; skills: Skill[] };

export type Server = {
  id: string;
  name: string;
  remote: boolean;
  target: string;
  secrets: string[]; // names only
  on: Partial<Record<string, Partial<Record<AgentId, boolean>>>>; // by side; no value = the agent does not have it
  places: { side: string; agent: AgentId; path: string }[]; // only for one folder
};
export type Target = { side: string; agent: AgentId };
export type ServerList = { sides: { side: string; agents: AgentId[] }[]; servers: Server[]; errors: string[] };
export type ProjectServer = { name: string; on: boolean; agents: AgentId[]; active: AgentId[] };

/** Hubkeep's own MCP server, which the orchestrator does without: its tools are part of the workspace ones. */
export const HUB_SERVER = "hubkeep";

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  itemComments: (id: number) => invoke<Comment[]>("item_comments", { id }),
  mcpTools: () => invoke<{ name: string; description: string }[]>("mcp_tools"),
  defaultSettings: () => invoke<Settings>("default_settings"),
  saveSettings: (settings: Settings) => invoke<string[]>("save_settings", { settings }),
  stats: (from: string, to: string, project: number | null) => invoke<Stats>("stats", { from, to, project }),
  dashboard: () => invoke<Dashboard>("dashboard"),
  listProjects: () => invoke<Project[]>("list_projects"),
  projectReadme: (id: number) => invoke<string | null>("project_readme", { id }),
  projectImage: (id: number, path: string) => invoke<string>("project_image", { id, path }),
  getProject: (id: number) => invoke<{ project: Project; sessions: Session[]; events: HubEvent[] }>("get_project", { id }),
  createProject: (name: string, path: string) => invoke<number>("create_project", { name, path }),
  updateProject: (id: number, patch: Partial<Project>) => invoke<void>("update_project", { id, patch }),
  deleteProject: (id: number) => invoke<void>("delete_project", { id }),
  listItems: (projectId: number | null, status: string | null = null) => invoke<Item[]>("list_items", { projectId, status }),
  tool: (name: string, args: Record<string, unknown>) => invoke<string>("run_tool", { name, args }),
  deleteItem: (id: number) => invoke<void>("delete_item", { id }),
  addAttachment: (itemId: number, f: Upload) => invoke<void>("add_attachment", { itemId, fileName: f.name, mime: f.mime, data: f.data }),
  deleteAttachment: (id: number) => invoke<void>("delete_attachment", { id }),
  readAttachment: (id: number) => invoke<string>("read_attachment", { id }),
  capture: (projectId: number | null, note: string, files: Upload[]) => invoke<number>("capture", { projectId, note, files }),
  resumeSession: (id: string) => invoke<"focused" | "opened" | "not_found">("resume_session", { id }),
  launchItem: (id: number) => invoke<void>("launch_item", { id }),
  itemPrompt: (id: number) => invoke<{ prompt: string; project_id: number | null }>("item_prompt", { id }),
  listConversations: () => invoke<Conversation[]>("list_conversations"),
  getConversation: (id: number) => invoke<ConversationData>("get_conversation", { id }),
  createConversation: (n: { project_id: number | null; agent: AgentId; model: string; effort: string; mode: ChatMode; branch: string | null; mcp: Record<string, boolean>; text: string; files: Upload[] }) => invoke<number>("create_conversation", { new: n }),
  sendMessage: (id: number, text: string, files: Upload[]) => invoke<void>("send_message", { id, text, files }),
  answerAsk: (id: number, ask: string, answer: { allow: boolean; always?: boolean; answers?: Record<string, string[]> }) => invoke<boolean>("answer_ask", { id, ask, answer }),
  interruptConversation: (id: number) => invoke<boolean>("interrupt_conversation", { id }),
  updateConversation: (id: number, patch: { title?: string; archived?: boolean; model?: string; effort?: string; mode?: ChatMode; mcp?: Record<string, boolean>; restart?: boolean }) => invoke<void>("update_conversation", { id, patch }),
  deleteConversation: (id: number) => invoke<void>("delete_conversation", { id }),
  viewConversations: (ids: number[]) => invoke<void>("view_conversations", { ids }),
  adoptSession: (id: string) => invoke<number>("adopt_session", { id }),
  agentCommands: (cwd: string) => invoke<AgentCommand[]>("agent_commands", { cwd }),
  agentsInfo: () => invoke<AgentInfo[]>("agents_info"),
  refreshAgents: () => invoke<void>("refresh_agents"),
  listWorkspaces: (project: number) => invoke<Workspace[]>("list_workspaces", { project }),
  showWorkspace: (project: number, id: number) => invoke<void>("show_workspace", { project, id }),
  createWorkspace: (project: number, name: string, template: number | null) => invoke<number>("create_workspace", { project, name, template }),
  renameWorkspace: (id: number, name: string) => invoke<void>("rename_workspace", { id, name }),
  deleteWorkspace: (id: number) => invoke<void>("delete_workspace", { id }),
  addModule: (workspace: number, module: { kind: ModuleKind; near?: [number, number] } & ModulePatch) => invoke<number>("add_module", { workspace, module }),
  updateModule: (id: number, patch: ModulePatch) => invoke<void>("update_module", { id, patch }),
  deleteModule: (id: number) => invoke<void>("delete_module", { id }),
  sendAnswers: (module: number, answers: Replies) => invoke<void>("send_answers", { module, answers }),
  queryData: (project: number, query: Query) => invoke<Row[]>("query_data", { project, query }),
  listTemplates: () => invoke<Template[]>("list_templates"),
  saveTemplate: (workspace: number, name: string) => invoke<number>("save_template", { workspace, name }),
  defaultTemplate: (id: number | null) => invoke<void>("default_template", { id }),
  deleteTemplate: (id: number) => invoke<void>("delete_template", { id }),
  orchestrator: (project: number) => invoke<{ conversation_id: number | null; working: number; log: { id: number; detail: string; at: string }[] }>("orchestrator", { project }),
  startOrchestrator: (n: { project: number; agent: AgentId; model: string; effort: string; mcp: Record<string, boolean>; text: string; files: Upload[] }) => invoke<number>("start_orchestrator", n),
  stopOrchestrator: (project: number) => invoke<void>("stop_orchestrator", { project }),
  openTerminal: (module: number, cols: number, rows: number) => invoke<{ data: string; end: number }>("open_terminal", { module, cols, rows }),
  writeTerminal: (module: number, data: string) => invoke<void>("write_terminal", { module, data }),
  resizeTerminal: (module: number, cols: number, rows: number) => invoke<void>("resize_terminal", { module, cols, rows }),
  closeTerminal: (module: number) => invoke<void>("close_terminal", { module }),
  /** `convo`: also those of the copy of the project it works in. */
  listSkills: (convo?: number) => invoke<SkillList>("list_skills", { convo }),
  readSkill: (at: SkillAt) => invoke<{ text: string; files: string[]; path: string }>("read_skill", { at }),
  saveSkill: (at: SkillAt, before: string, text: string) => invoke<void>("save_skill", { at, before, text }),
  createSkill: (owner: string, name: string, description: string, body: string) => invoke<void>("create_skill", { owner, name, description, body }),
  copySkill: (from: SkillAt, to: SkillAt[], overwrite: boolean) => invoke<void>("copy_skill", { from, to, overwrite }),
  deleteSkill: (places: SkillAt[]) => invoke<void>("delete_skill", { places }),
  compareSkills: (a: SkillAt, b: SkillAt) => invoke<{ path: string; diff: string }[]>("compare_skills", { a, b }),
  listServers: () => invoke<ServerList>("list_servers"),
  /** Those that failed. */
  switchServer: (id: string, targets: Target[], on: boolean) => invoke<(Target & { error: string })[]>("switch_server", { id, targets, on }),
  addServer: (n: { name: string; target: string; values: string[]; agents: AgentId[] }) => invoke<void>("add_server", { new: n }),
  removeServer: (id: string) => invoke<void>("remove_server", { id }),
  loginServer: (side: string, agent: AgentId, name: string) => invoke<void>("login_server", { side, agent, name }),
  projectServers: (project: number | null) => invoke<ProjectServer[]>("project_servers", { project }),
  setProjectServer: (projects: number[], name: string, on: boolean) => invoke<void>("set_project_server", { projects, name, on }),
  quitApp: () => invoke<void>("quit_app"),
  widgetFit: (width: number, height: number) => invoke<void>("widget_fit", { width, height }),
  widgetOpen: (page: Page) => invoke<void>("widget_open", { page }),
  widgetAgents: () => invoke<void>("widget_agents"),
  taskbarLight: () => invoke<boolean>("taskbar_light"),
  sessionUsage: (id: string) => invoke<SessionUsage | null>("session_usage", { id }),
  deleteSession: (id: string) => invoke<void>("delete_session", { id }),
  summarizeSession: (id: string) => invoke<string>("summarize_session", { id }),
  triageInbox: (projectId: number | null) => invoke<number>("triage_inbox", { projectId }),
  assistantRuns: () => invoke<Run[]>("assistant_runs"),
  reviseItem: (id: number, prompt: string | null) => invoke<void>("revise_item", { id, prompt }), // no prompt = triage again
  undoRun: (id: number, force: boolean) => invoke<boolean>("undo_run", { id, force }), // false = the ticket changed since
  planItem: (id: number) => invoke<void>("plan_item", { id }),
  generateRecap: (period: string) => invoke<string>("generate_recap", { period }),
  listRecaps: () => invoke<Recap[]>("list_recaps"),
  refreshHealth: () => invoke<void>("refresh_health"),
  saveProjectIcon: (id: number, png: string) => invoke<void>("save_project_icon", { id, png }),
  projectLogo: (id: number) => invoke<string | null>("project_logo", { id }),
  setProjectLogo: (id: number, file: Upload | null) => invoke<void>("set_project_logo", { id, file }),
  integration: () => invoke<Integration>("integration_status"),
  importProjects: () => invoke<number>("import_projects"),
  redetectWsl: () => invoke<void>("redetect_wsl"),
};

/** Read files (pasted, dropped or picked) as base64 uploads. */
export async function toUploads(files: Iterable<File>): Promise<Upload[]> {
  const out: Upload[] = [];
  for (const f of files) {
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
      r.onerror = () => reject(r.error);
      r.readAsDataURL(f);
    });
    out.push({ name: f.name || `capture-${Date.now()}.png`, mime: f.type || "application/octet-stream", data });
  }
  return out;
}
