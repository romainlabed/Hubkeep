import { GripVertical } from "lucide-react";
import { useEffect, useRef } from "react";
import { quotaRefresh } from "../lib/agents";
import { api } from "../lib/api";
import { useLive, useLook } from "../lib/hooks";
import { LangContext, translate } from "../lib/i18n";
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
        {bar.agents && <button className="tb-text" onClick={() => api.widgetOpen({ name: "dashboard" })} aria-label={label}><AgentDots sessions={dash.sessions} bar={bar} /></button>}
      </div>
    </LangContext.Provider>
  );
}
