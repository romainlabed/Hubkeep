import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useTheme } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { ErrorLine } from "./ui";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
type Output = { id: number; data?: string; end?: number; over?: boolean };

/** The terminal of a module. Its program runs in the backend: leaving the page does not stop it. */
export default function TerminalView({ id, zoomed, onFocus }: { id: number; zoomed: boolean; onFocus: () => void }) {
  const t = useT();
  const theme = useTheme();
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [run, setRun] = useState(0);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const x = new Terminal({ fontFamily: css.getPropertyValue("--mono"), fontSize: 13, scrollback: 5000, cursorBlink: true });
    const size = new FitAddon();
    term.current = x;
    x.loadAddon(size);
    x.open(box.current!);
    size.fit();
    let live = true, ready = false;
    let early: Output[] | null = [];
    // one write at a time, in order
    let typed = "", sending = false;
    const send = async (d: string) => {
      typed += d;
      if (sending) return;
      sending = true;
      while (typed) {
        const now = typed;
        typed = "";
        await api.writeTerminal(id, now).catch((e) => live && setError(String(e)));
      }
      sending = false;
    };
    x.onData((d) => { if (ready) send(d); }); // not what xterm answers to the old output it is shown again
    x.attachCustomKeyEventHandler((e) => {
      const key = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey && key === "v") return false; // the browser pastes
      if (e.ctrlKey && !e.altKey && key === "c" && x.hasSelection()) {
        if (e.type === "keydown") { navigator.clipboard.writeText(x.getSelection()); x.clearSelection(); }
        return false;
      }
      if (e.key === "Enter" && e.shiftKey) { // a new line in Claude Code
        if (e.type === "keydown") send("\x1b\r");
        e.preventDefault();
        return false;
      }
      return true;
    });
    const show = (o: Output) => {
      if (o.over) setOver(true);
      else if (o.data) x.write(bytes(o.data));
    };
    const un = listen<Output>("hub://terminal", ({ payload: o }) => {
      if (o.id !== id || !live) return;
      if (early) early.push(o);
      else show(o);
    });
    un.then(() => api.openTerminal(id, x.cols, x.rows)).then(({ data, end }) => {
      if (!live) return;
      x.write(bytes(data), () => { ready = true; });
      early?.filter((o) => o.over || o.end! > end).forEach(show);
      early = null;
    }).catch((e) => live && setError(String(e)));
    let timer: number | undefined;
    const o = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!live) return;
        size.fit();
        api.resizeTerminal(id, x.cols, x.rows);
      }, 80);
    });
    o.observe(box.current!);
    return () => { live = false; clearTimeout(timer); o.disconnect(); un.then((f) => f()); x.dispose(); term.current = null; };
  }, [id, run]);

  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    const dark = theme === "dark";
    if (term.current) term.current.options.theme = {
      background: v("--surface"), foreground: v("--text"), cursor: v("--accent"), cursorAccent: v("--surface"), selectionBackground: dark ? "#ffffff33" : "#00000026",
      ...(dark ? {} : { white: "#5b5f6e", brightWhite: "#15161c", yellow: "#8a5a00", brightYellow: "#8a5a00", green: "#006c10", brightGreen: "#006c10", cyan: "#0e7490", brightCyan: "#0e7490", brightBlack: "#8a8e9c" }),
    };
  }, [theme, run]);

  return (
    <div className="terminal">
      <ErrorLine error={error} />
      <div className="terminal-box" ref={box} />
      {/* a zoomed terminal misplaces the pointer: click to come back to 100 % */}
      {zoomed && !over && <button className="terminal-cover" aria-label={t("wTerminalZoom")} title={t("wTerminalZoom")} onClick={() => { onFocus(); term.current?.focus(); }} />}
      {over && (
        <div className="terminal-over">
          <span className="muted">{t("wTerminalOver")}</span>
          <button className="btn small" onClick={() => { setOver(false); setError(null); setRun(run + 1); }}><RotateCcw size={13} /> {t("wRestart")}</button>
        </div>
      )}
    </div>
  );
}
