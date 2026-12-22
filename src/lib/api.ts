import { invoke } from "@tauri-apps/api/core";

export type Settings = {
  theme: "system" | "light" | "dark";
  accent: string;
  language: "fr" | "en";
  density: "comfortable" | "compact";
  font_size: number;
  close_to_tray: boolean;
  autostart: boolean;
  start_minimized: boolean;
  capture_shortcut: string;
  capture_screenshot_shortcut: string;
  capture_keys: string[];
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
  ai_keys: AiKey[];
  active_ai_key: string;
  model: string;
  summary_model: string;
  effort: string;
  auto_summarize: boolean;
  daily_token_cap: number;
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

export type AiKey = { id: string; name: string; provider: "anthropic" | "openai"; base_url: string; model: string };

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
  kind: "triage" | "revise" | "created";
  prompt: string | null;
  state: "queued" | "running" | "done" | "failed" | "undone";
  step: string | null; // tool being called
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
export type Chat = { id: number; project_id: number | null; title: string; created_at: string };
export type ChatMessage = { role: "user" | "assistant"; text: string; tools: string[]; images: number; at: string };
export type Upload = { name: string; mime: string; data: string };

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
  sessionUsage: (id: string) => invoke<SessionUsage | null>("session_usage", { id }),
  deleteSession: (id: string) => invoke<void>("delete_session", { id }),
  summarizeSession: (id: string) => invoke<string>("summarize_session", { id }),
  listChats: (projectId: number | null) => invoke<Chat[]>("list_chats", { projectId }),
  createChat: (projectId: number | null, title: string) => invoke<number>("create_chat", { projectId, title }),
  deleteChat: (id: number) => invoke<void>("delete_chat", { id }),
  getChat: (id: number) => invoke<ChatMessage[]>("get_chat", { id }),
  sendChat: (chatId: number, text: string, files: Upload[]) => invoke<string>("send_chat", { chatId, text, files }),
  triageInbox: (projectId: number | null) => invoke<number>("triage_inbox", { projectId }),
  assistantRuns: () => invoke<{ runs: Run[]; key: AiKey | null }>("assistant_runs"),
  reviseItem: (id: number, prompt: string | null) => invoke<void>("revise_item", { id, prompt }), // no prompt = triage again
  undoRun: (id: number, force: boolean) => invoke<boolean>("undo_run", { id, force }), // false = the ticket changed since
  planItem: (id: number) => invoke<string>("plan_item", { id }),
  generateRecap: (period: string) => invoke<string>("generate_recap", { period }),
  listRecaps: () => invoke<Recap[]>("list_recaps"),
  refreshHealth: () => invoke<void>("refresh_health"),
  setAiKeySecret: (id: string, secret: string) => invoke<void>("set_ai_key_secret", { id, secret }),
  deleteAiKeySecret: (id: string) => invoke<void>("delete_ai_key_secret", { id }),
  revealAiKey: (id: string) => invoke<string | null>("reveal_ai_key", { id }),
  hasApiKey: () => invoke<boolean>("has_api_key"),
  saveProjectIcon: (id: number, png: string) => invoke<void>("save_project_icon", { id, png }),
  projectLogo: (id: number) => invoke<string | null>("project_logo", { id }),
  setProjectLogo: (id: number, file: Upload | null) => invoke<void>("set_project_logo", { id, file }),
  integration: () => invoke<Integration>("integration_status"),
  importProjects: () => invoke<number>("import_projects"),
  usage: () => invoke<{ day: string; input_tokens: number; output_tokens: number }[]>("usage_stats"),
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
