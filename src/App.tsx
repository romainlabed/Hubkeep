import { listen } from "@tauri-apps/api/event";
import { Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CaptureModal } from "./components/Capture";
import { QuickChat } from "./components/QuickChat";
import { Sidebar, TitleBar, type Page } from "./components/Shell";
import { UpdateBanner } from "./components/UpdateBanner";
import { api, type Settings, type Upload } from "./lib/api";
import { useLive } from "./lib/hooks";
import { quotaRefresh } from "./lib/agents";
import { nav } from "./lib/nav";
import { useProjectIcons } from "./lib/projectIcon";
import { LangContext, translate } from "./lib/i18n";
import { ChatBarContext, ChatPage } from "./pages/Chat";
import { AssistantPage } from "./pages/Assistant";
import { Dashboard } from "./pages/Dashboard";
import { InboxPage, RecapsPage } from "./pages/Misc";
import { Asker, Toaster } from "./components/controls";
import { Modal } from "./components/ui";
import { isCanvas, ProjectDetail } from "./pages/ProjectDetail";
import { Projects } from "./pages/Projects";
import { SettingsPage } from "./pages/Settings";
import { StatsPage } from "./pages/Stats";
import { ToolsPage } from "./pages/Tools";

function useSystemDark() {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const [dark, setDark] = useState(mq.matches);
  useEffect(() => {
    const f = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [mq]);
  return dark;
}

const CHAT_KEY = "hubkeep.chat"; // the conversation on screen when the app was in Chat mode, "" for a new one
const lastChat = (v: string | null): Page => ({ name: "chat", chatId: Number(v) || undefined });

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<Page>(() => (localStorage.getItem("hubkeep.mode") === "chat" ? lastChat(localStorage.getItem(CHAT_KEY)) : { name: "dashboard" }));
  const [settingsTab, setSettingsTab] = useState<string | null>(null); // the settings open over the page
  const [quitting, setQuitting] = useState(0); // agents at work while the user wants to quit
  const [quickChat, setQuickChat] = useState(false);
  const hub = useRef<Page>({ name: "dashboard" });
  const [capture, setCapture] = useState<{ id: number; files: Upload[] } | null>(null);
  const systemDark = useSystemDark();
  const dash = useLive(api.dashboard);

  const go = useCallback((p: Page) => {
    if (p.name === "settings") return setSettingsTab(p.tab ?? "appearance");
    if (p.name === "chat") localStorage.setItem(CHAT_KEY, String(p.chatId ?? ""));
    else hub.current = p;
    localStorage.setItem("hubkeep.mode", p.name === "chat" ? "chat" : "hub");
    setSettingsTab(null);
    setQuickChat(false);
    setPage(p);
  }, []);
  nav.go = go;
  nav.inApp = settings?.chat_in_app ?? true;
  quotaRefresh.min = settings?.quota_refresh_min ?? 5;

  useEffect(() => {
    const uns = [
      listen<number>("hub://open-chat", (e) => go({ name: "chat", chatId: e.payload })),
      listen<{ module: number; workspace: number; project: number }>("hub://open-module", ({ payload: m }) => go({ name: "project", projectId: m.project, workspaceId: m.workspace, moduleId: m.module })),
      listen<number>("hub://quit", (e) => setQuitting(e.payload)),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, [go]);

  useEffect(() => {
    api.getSettings().then(setSettings);
    // a new shortcut press while the window is open remounts it: the draft is restored, the new screenshot added
    const un = listen<{ files?: Upload[] } | null>("hub://capture", (e) => setCapture({ id: Date.now(), files: e.payload?.files ?? [] }));
    return () => {
      un.then((f) => f());
    };
  }, []);

  useProjectIcons();

  useEffect(() => {
    if (!settings) return;
    const root = document.documentElement;
    root.dataset.theme = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
    root.dataset.density = settings.density;
    root.style.setProperty("--accent", settings.accent);
    for (const [state, color] of Object.entries(settings.agent_colors)) root.style.setProperty(`--st-${state}`, color);
    root.style.fontSize = `${settings.font_size}px`;
    root.lang = settings.language;
  }, [settings, systemDark]);

  if (!settings) return null;
  const theme = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const tr = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate(settings.language, k, v);
  const toggleTheme = () => {
    const next = { ...settings, theme: theme === "dark" ? ("light" as const) : ("dark" as const) };
    setSettings(next);
    api.saveSettings(next);
  };
  // capture goes to the project the most recent agent works on
  const defaultProject = dash.data?.sessions[0]?.project_id ?? null;

  const openCapture = () => setCapture({ id: Date.now(), files: [] });

  const canvas = page.name === "project" && isCanvas(page.tab);

  return (
    <LangContext.Provider value={settings.language}>
    <ChatBarContext.Provider value={settings.chat_bar}>
      <div className={`app ${settings.capture_floating ? "has-fab" : ""}`}>
        <TitleBar dash={dash.data} bar={settings.top_bar} theme={theme} onTheme={toggleTheme} go={go} onCapture={settings.capture_in_bar ? openCapture : undefined} />
        <div className="body">
          <Sidebar page={page} mini={canvas} go={go} onMode={(chat) => go(chat ? lastChat(localStorage.getItem(CHAT_KEY)) : hub.current)} dash={dash.data} onNewChat={() => {
            if (page.name !== "chat") return setQuickChat(true);
            go({ name: "chat" });
            document.querySelector<HTMLTextAreaElement>(".chat-main textarea")?.focus(); // already on that screen: show it answered
          }} />
          <main className={`main ${page.name === "chat" ? "chat-main" : canvas ? "canvas-main" : ""}`}>
            <UpdateBanner enabled={settings.auto_update} />
            {page.name === "dashboard" && <Dashboard bar={settings.dashboard_linked ? settings.top_bar : settings.dashboard_bar} go={go} />}
            {page.name === "stats" && <StatsPage key={page.tab} go={go} day={page.tab} />}
            {page.name === "projects" && <Projects go={go} dormantDays={settings.dormant_days} />}
            {page.name === "project" && page.projectId && <ProjectDetail id={page.projectId} page={page} go={go} settings={settings} />}
            {page.name === "inbox" && <InboxPage go={go} />}
            {page.name === "assistant" && <AssistantPage settings={settings} onChange={setSettings} go={go} />}
            {page.name === "tools" && <ToolsPage settings={settings} />}
            {page.name === "recaps" && <RecapsPage />}
            {page.name === "chat" && <ChatPage page={page} go={go} settings={settings} />}
          </main>
        </div>
        {settings.capture_floating && <button className="capture-fab" onClick={openCapture} title={tr("capture")} aria-label={tr("capture")}><Zap size={20} /></button>}
        {quickChat && <QuickChat projectId={page.name === "project" ? page.projectId : undefined} settings={settings} go={go} onClose={() => setQuickChat(false)} />}
        <Toaster />
        <Asker />
        {settingsTab && (
          <Modal className="settings-modal" title={tr("settings")} onClose={() => setSettingsTab(null)}>
            <SettingsPage settings={settings} onChange={setSettings} tab={settingsTab} />
          </Modal>
        )}
        {quitting > 0 && (
          <Modal small title={tr("quitTitle")} onClose={() => setQuitting(0)} footer={
            <>
              <button className="btn" autoFocus onClick={() => setQuitting(0)}>{tr("quitStay")}</button>
              <button className="btn danger" onClick={api.quitApp}>{tr("quitNow")}</button>
            </>
          }>
            <p>{tr("quitText", { n: quitting })}</p>
          </Modal>
        )}
        {capture && <CaptureModal key={capture.id} onClose={() => setCapture(null)} defaultProject={defaultProject} initialFiles={capture.files} autoTriage={settings.auto_triage} />}
      </div>
    </ChatBarContext.Provider>
    </LangContext.Provider>
  );
}
