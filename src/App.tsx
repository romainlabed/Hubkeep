import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { CaptureModal } from "./components/Capture";
import { Sidebar, TitleBar, type Page } from "./components/Shell";
import { UpdateBanner } from "./components/UpdateBanner";
import { api, type Settings, type Upload } from "./lib/api";
import { useLive } from "./lib/hooks";
import { useProjectIcons } from "./lib/projectIcon";
import { LangContext } from "./lib/i18n";
import { AssistantPage } from "./pages/Assistant";
import { Dashboard } from "./pages/Dashboard";
import { InboxPage, RecapsPage } from "./pages/Misc";
import { AssistantDock } from "./components/Chat";
import { Toaster } from "./components/controls";
import { ProjectDetail } from "./pages/ProjectDetail";
import { Projects } from "./pages/Projects";
import { SettingsPage } from "./pages/Settings";
import { StatsPage } from "./pages/Stats";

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

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<Page>({ name: "dashboard" });
  const [capture, setCapture] = useState<{ id: number; files: Upload[] } | null>(null);
  const systemDark = useSystemDark();
  const dash = useLive(api.dashboard);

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
    root.style.fontSize = `${settings.font_size}px`;
    root.lang = settings.language;
  }, [settings, systemDark]);

  if (!settings) return null;
  const theme = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const toggleTheme = () => {
    const next = { ...settings, theme: theme === "dark" ? ("light" as const) : ("dark" as const) };
    setSettings(next);
    api.saveSettings(next);
  };
  // capture goes to the project the most recent agent works on
  const defaultProject = dash.data?.sessions[0]?.project_id ?? null;

  return (
    <LangContext.Provider value={settings.language}>
      <div className="app">
        <TitleBar dash={dash.data} theme={theme} onTheme={toggleTheme} go={setPage} />
        <div className="body">
          <Sidebar page={page} go={setPage} inboxCount={dash.data?.stats.inbox ?? 0} onCapture={() => setCapture({ id: Date.now(), files: [] })} />
          <main className="main">
            <UpdateBanner enabled={settings.auto_update} />
            {page.name === "dashboard" && <Dashboard go={setPage} />}
            {page.name === "stats" && <StatsPage key={page.tab} go={setPage} day={page.tab} />}
            {page.name === "projects" && <Projects go={setPage} dormantDays={settings.dormant_days} />}
            {page.name === "project" && page.projectId && <ProjectDetail id={page.projectId} tab={page.tab} go={setPage} dormantDays={settings.dormant_days} />}
            {page.name === "inbox" && <InboxPage go={setPage} />}
            {page.name === "assistant" && <AssistantPage settings={settings} onChange={setSettings} go={setPage} />}
            {page.name === "recaps" && <RecapsPage />}
            {page.name === "settings" && <SettingsPage settings={settings} onChange={setSettings} tab={page.tab} />}
          </main>
        </div>
        <Toaster />
        <AssistantDock currentProject={page.name === "project" ? page.projectId ?? null : null} />
        {capture && <CaptureModal key={capture.id} onClose={() => setCapture(null)} defaultProject={defaultProject} initialFiles={capture.files} autoTriage={settings.auto_triage} />}
      </div>
    </LangContext.Provider>
  );
}
