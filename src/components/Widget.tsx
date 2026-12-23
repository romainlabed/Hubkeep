import { GripVertical } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { quotaRefresh } from "../lib/agents";
import { api, type Session } from "../lib/api";
import { useAppTheme, useLive, useLook } from "../lib/hooks";
import { LangContext, translate, type Key } from "../lib/i18n";
import { nav } from "../lib/nav";
import { AgentsList } from "./AgentsPanel";
import { Toaster } from "./controls";
import { SessionDetails } from "./SessionDetails";
import { openTerminal } from "./Sessions";
import { AgentDots, QuotaTicker } from "./TopBar";

/** The quotas and the agents of the title bar, in the small window over the Windows taskbar (src-tauri/src/widget.rs). */
export function Widget() {
  const box = useRef<HTMLDivElement>(null);
  const { data: s } = useLive(api.getSettings);
  const { data: dash } = useLive(api.dashboard);
  const { data: light } = useLive(api.taskbarLight);
  if (s) quotaRefresh.min = s.quota_refresh_min;
  useLook(s, light ? "light" : "dark"); // that of the taskbar, not of the app
  const ready = !!s && !!dash && light !== null;
  useEffect(() => {
    if (!ready) return;
    const o = new ResizeObserver(([e]) => { const b = e.borderBoxSize[0]; api.widgetFit(b.inlineSize, b.blockSize); });
    o.observe(box.current!);
    return () => o.disconnect();
  }, [ready]);
  if (!ready) return null;
  const bar = s.widget_linked ? s.top_bar : s.widget_bar;
  const label = translate(s.language, "activeAgents");
  return (
    <LangContext.Provider value={s.language}>
      <div ref={box} className="widget" data-tauri-drag-region>
        <span className="widget-grip" data-tauri-drag-region="deep" title={translate(s.language, "widgetMove")}><GripVertical size={14} /></span>
        {bar.quotas && <QuotaTicker bar={bar} go={api.widgetOpen} />}
        {bar.agents && <button className="tb-text" onClick={api.widgetAgents} aria-label={label}><AgentDots sessions={dash.sessions} bar={bar} /></button>}
      </div>
    </LangContext.Provider>
  );
}

/** The list of agents of the title bar, in a window of its own next to the widget. The window goes when it loses the focus. */
export function WidgetAgents({ above }: { above: boolean }) {
  const { data: s } = useLive(api.getSettings);
  const { data: dash } = useLive(api.dashboard);
  const [details, setDetails] = useState<Session | null>(null);
  useLook(s, useAppTheme(s));
  const close = () => getCurrentWindow().close();
  nav.go = (p) => { api.widgetOpen(p).then(close); };
  nav.inApp = s?.chat_in_app ?? true;
  useEffect(() => {
    if (details) return; // Escape closes them first
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [details]);
  if (!s || !dash) return null;
  const open = async (x: Session) => { setDetails(null); if (await openTerminal(x, (k: Key) => translate(s.language, k))) close(); };
  return (
    <LangContext.Provider value={s.language}>
      <div className={`widget-agents ${above ? "above" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        {!details && <div className="popover"><AgentsList dash={dash} onDetails={setDetails} onOpen={open} go={nav.go} /></div>}
      </div>
      {details && <SessionDetails s={details} onClose={() => setDetails(null)} onOpen={() => open(details)} />}
      <Toaster />
    </LangContext.Provider>
  );
}
