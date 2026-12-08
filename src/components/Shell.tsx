import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bot, FolderKanban, Inbox, LayoutDashboard, Minus, NotebookText, Plus, Settings, Square, X } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../lib/i18n";

export type Page = { name: "dashboard" | "projects" | "project" | "inbox" | "assistant" | "recaps" | "settings"; projectId?: number; tab?: string };

export function TitleBar() {
  const w = getCurrentWindow();
  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src="/logo.svg" alt="" width={18} height={18} />
        <span data-tauri-drag-region>Hubkeep</span>
      </div>
      <div className="win-controls">
        <button onClick={() => w.minimize()} aria-label="Minimize"><Minus size={15} /></button>
        <button onClick={() => w.toggleMaximize()} aria-label="Maximize"><Square size={12} /></button>
        <button className="close" onClick={() => w.close()} aria-label="Close"><X size={16} /></button>
      </div>
    </div>
  );
}

export function Sidebar({ page, go, inboxCount, onCapture }: { page: Page; go: (p: Page) => void; inboxCount: number; onCapture: () => void }) {
  const t = useT();
  const nav: [Page["name"], ReactNode, string, number?][] = [
    ["dashboard", <LayoutDashboard size={18} />, t("dashboard")],
    ["projects", <FolderKanban size={18} />, t("projects")],
    ["inbox", <Inbox size={18} />, t("inbox"), inboxCount],
    ["assistant", <Bot size={18} />, t("assistant")],
    ["recaps", <NotebookText size={18} />, t("recaps")],
  ];
  const current = page.name === "project" ? "projects" : page.name;
  return (
    <nav className="sidebar">
      <button className="capture-btn" onClick={onCapture}>
        <Plus size={18} />
        <span>{t("capture")}</span>
      </button>
      {nav.map(([name, icon, label, count]) => (
        <button key={name} className={`nav ${current === name ? "active" : ""}`} onClick={() => go({ name })}>
          {icon}
          <span>{label}</span>
          {!!count && <span className="count">{count}</span>}
        </button>
      ))}
      <div className="grow" />
      <button className={`nav ${current === "settings" ? "active" : ""}`} onClick={() => go({ name: "settings" })}>
        <Settings size={18} />
        <span>{t("settings")}</span>
      </button>
    </nav>
  );
}
